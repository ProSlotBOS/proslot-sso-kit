/**
 * Finishing sign-in with the custom token survives a brief Firebase Auth outage.
 *
 * The hub has already accepted the code when the callback calls
 * signInWithCustomToken, and the token stays valid for an hour. A single 503
 * from the sign-in service used to end the flow on a raw service error and a
 * spent code. These tests pin which failures are retried, that the retry stops,
 * and that a real failure is never retried.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTransientSignInError, withSignInRetry, SIGN_IN_RETRY_DELAYS_MS } from '../dist/SSOCallback.js';

// Shaped the way Firebase Auth builds them: an unmapped server message becomes
// the code, lower-cased and dashed (a 503 reads "The service is currently unavailable.").
const fbErr = (code) => Object.assign(new Error(`Firebase: Error (${code}).`), { code });
const UNAVAILABLE = fbErr('auth/the-service-is-currently-unavailable.');

test('temporary sign-in service failures are retried', () => {
  for (const e of [
    UNAVAILABLE,
    fbErr('auth/network-request-failed'),
    fbErr('auth/internal-error'),
    fbErr('auth/timeout'),
    fbErr('auth/internal-error-encountered.'),
    fbErr('auth/backend-error'),
  ]) assert.equal(isTransientSignInError(e), true, e.code);
});

test('a bad token, a disabled account or rate limiting is never retried', () => {
  for (const e of [
    fbErr('auth/invalid-custom-token'),
    fbErr('auth/custom-token-mismatch'),
    fbErr('auth/user-disabled'),
    fbErr('auth/too-many-requests'),
    fbErr('auth/operation-not-allowed'),
    new Error('Invalid or expired auth code'),
    null,
    undefined,
  ]) assert.equal(isTransientSignInError(e), false, String(e && e.code || e));
});

test('a blip that clears is signed in, after waiting the configured delays', async () => {
  const waited = [];
  let calls = 0;
  const result = await withSignInRetry(async () => {
    calls += 1;
    if (calls < 3) throw UNAVAILABLE;
    return 'signed-in';
  }, SIGN_IN_RETRY_DELAYS_MS, async (ms) => { waited.push(ms); });
  assert.equal(result, 'signed-in');
  assert.equal(calls, 3);
  assert.deepEqual(waited, SIGN_IN_RETRY_DELAYS_MS.slice(0, 2));
});

test('an outage that does not clear stops after the last retry and rethrows', async () => {
  let calls = 0;
  await assert.rejects(
    withSignInRetry(async () => { calls += 1; throw UNAVAILABLE; }, [1, 1, 1], async () => {}),
    (e) => e === UNAVAILABLE,
  );
  assert.equal(calls, 4);
});

test('a real failure is thrown at once, with no retry', async () => {
  let calls = 0;
  const bad = fbErr('auth/invalid-custom-token');
  await assert.rejects(
    withSignInRetry(async () => { calls += 1; throw bad; }, [1, 1, 1], async () => {}),
    (e) => e === bad,
  );
  assert.equal(calls, 1);
});

test('the callback finishes sign-in through the retry', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../src/SSOCallback.tsx', import.meta.url), 'utf8');
  assert.match(src, /await withSignInRetry\(\(\) => signInWithCustomToken\(auth, token\.customToken\)\)/);
  assert.doesNotMatch(src, /^\s*await signInWithCustomToken\(/m);
});
