/**
 * A tab left open overnight: the ID token and the App Check token have both expired, and reCAPTCHA fails.
 *
 * Firebase keeps one App Check request at a time and everyone waits on it. Inside that request the signed-in
 * fallback asked Auth for an ID token; Auth had to refresh it, and a refresh first asks App Check for a token, so it
 * waited on the very request that was waiting on it. Neither ever ended, and neither did anything else that needed
 * the person's token, a checkout included.
 *
 * This runs the real Firebase Auth and App Check together; only the network and Google's reCAPTCHA are stand-ins.
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const requests = [];
let signIns = 0;
const segment = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const idToken = (name, lifetimeSec) => {
  const now = Math.floor(Date.now() / 1000);
  return [segment({ alg: 'none' }), segment({ sub: 'parent', name, iat: now, exp: now + lifetimeSec }), 'x'].join('.');
};
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

// Firebase Auth's Node build keeps the fetch it finds when it loads, so the stand-in goes in before the imports.
globalThis.fetch = async (input) => {
  const url = String(input?.url ?? input);
  requests.push(url);
  if (url.includes(':signInWithCustomToken')) {
    signIns += 1;
    return json({ idToken: idToken('last night', 3600), refreshToken: `refresh-${signIns}`, expiresIn: '3600' });
  }
  if (url.includes('accounts:lookup')) return json({ users: [{ localId: 'parent' }] });
  if (url.includes('securetoken')) {
    const fresh = idToken('fresh', 3600);
    return json({ access_token: fresh, id_token: fresh, refresh_token: 'refresh-next', expires_in: '3600' });
  }
  if (url.endsWith('/api/app-check/token')) {
    return json({ token: 'fallback-token', issuedAtTimeMillis: Date.now(), expireTimeMillis: Date.now() + 1_800_000 });
  }
  throw new TypeError(`unexpected request: ${url}`);
};

const { initializeApp, deleteApp } = await import('firebase/app');
const { getAuth, signInWithCustomToken } = await import('firebase/auth');
const { initializeAppCheck, getToken, ReCaptchaEnterpriseProvider } = await import('firebase/app-check');
const { RecoveringReCaptchaProvider } = await import('../dist/appCheck.js');

const within = (promise, ms, what) => {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} never finished`)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
};

/** Last night's sign-in, twelve hours on, on a page whose reCAPTCHA does what `check` does. */
async function overnight(t, name, check) {
  const google = ReCaptchaEnterpriseProvider.prototype;
  const real = { getToken: google.getToken, initialize: google.initialize };
  google.initialize = function initialize(app) { this._app = app; }; // the real one draws reCAPTCHA into the page
  google.getToken = check;
  const app = initializeApp({ apiKey: ['not', 'a', 'key'].join('-'), projectId: 'demo-kit', appId: '1:1:web:1' }, name);
  t.after(async () => { Object.assign(google, real); await deleteApp(app); });

  const auth = getAuth(app);
  const { user } = await signInWithCustomToken(auth, 'custom');
  const appCheck = initializeAppCheck(app, {
    provider: new RecoveringReCaptchaProvider('site-key', {
      fallback: { getIdToken: async () => (auth.currentUser ? auth.currentUser.getIdToken() : null), apiBase: 'https://api.example' },
    }),
    isTokenAutoRefreshEnabled: false,
  });

  // Overnight. Only the clock moves; the timers stay real.
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 12 * 3_600_000 });
  t.after(() => mock.timers.reset());

  requests.length = 0;
  return { user, appCheck };
}

async function bothTokensArrive({ user, appCheck }, ms) {
  const token = await within(user.getIdToken(), ms, 'the ID token refresh');
  assert.equal(JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).name, 'fresh');
  assert.ok(requests.some((url) => url.includes('securetoken')), 'the refresh reached Google');
  // With a fresh ID token in hand the fallback works, so Firestore gets its App Check token.
  const { token: appCheckToken } = await within(getToken(appCheck), ms, 'the App Check token');
  assert.equal(appCheckToken, 'fallback-token');
}

test('an expired sign-in and a failing reCAPTCHA do not wait on each other for ever', async (t) => {
  const page = await overnight(t, 'failing', async () => {
    throw Object.assign(new Error('reCAPTCHA'), { code: 'appCheck/recaptcha-error' });
  });
  await bothTokensArrive(page, 4_000);
});

test('a reCAPTCHA that never answers does not hold the sign-in up either', async (t) => {
  const page = await overnight(t, 'silent', () => new Promise(() => {}));
  await bothTokensArrive(page, 10_000); // facility-core gives a token refresh 10 seconds
});

test('a reCAPTCHA that answers late still supplies the token when the fallback cannot', async (t) => {
  const page = await overnight(t, 'late', () => new Promise((resolve) => {
    setTimeout(() => resolve({ token: 'late-token', expireTimeMillis: Date.now() + 3_600_000, issuedAtTimeMillis: Date.now() }), 7_000);
  }));
  // Seven seconds in the ID token is still stale, so the fallback has nothing: the slow answer is what is used.
  assert.equal((await within(getToken(page.appCheck), 8_500, 'the App Check token')).token, 'late-token');
});
