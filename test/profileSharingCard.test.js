/**
 * The parent's choice about a child's shared profile: nothing shows unless the club asks, nothing is chosen for the parent,
 * nothing is sent as another account, and nothing is said to be saved that the server did not say.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchProfileSharing, chooseProfileSharing, createProfileSharingSession, uidOfToken } from '../dist/profileSharingSession.js';
import { ProfileSharingCard, profileSharingText } from '../dist/ProfileSharingCard.js';

// The tab's own storage, as a browser has it.
const kept = new Map();
globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: (k) => { kept.delete(k); }, key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; } };
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const tokenFor = (uid) => [b64({ alg: 'none' }), b64({ user_id: uid, sub: uid }), 'x'].join('.');
const wording = { version: 'v1', textHash: 'h1', final: false, club: 'Club A', title: 'Share with Club A?', body: 'Club A {club}', agree: 'Share', decline: 'Do not share', withdraw: 'Stop' };
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const realFetch = globalThis.fetch;
const realNow = Date.now; // the server's clock, whatever the device's is set to
const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 2)); assert.ok(ok(), 'did not happen'); };

/** A server that holds the states, with a hook per method that may answer or break instead. */
function server(states, hooks = {}) {
  const s = { states: { ...states }, enabled: true, wording, calls: [], hooks };
  s.rev = {};
  s.read = () => json(200, { now: realNow(), enabled: s.enabled, wording: s.wording, children: Object.entries(s.states).map(([athleteId, state]) => ({ athleteId, firstName: 'Kid', lastName: athleteId, state, revision: s.rev[athleteId] || 0, sharedAt: null })) });
  s.set = (id, state) => { s.states[id] = state; s.rev[id] = (s.rev[id] || 0) + 1; };
  // As the API: the same again changes nothing, and a share made on an older choice is refused.
  s.apply = (id, method, sent = null) => {
    const want = method === 'POST' ? 'shared' : 'withdrawn';
    if (s.states[id] !== want) {
      if (sent !== null && sent !== (s.rev[id] || 0)) return json(409, { error: 'This choice has changed.', reason: 'choice_changed' });
      s.set(id, want);
    }
    return json(200, { state: want, revision: s.rev[id] });
  };
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const id = method === 'GET' ? null : decodeURIComponent(url.split('/').pop());
    s.calls.push({ method, id, url, init });
    const hook = s.hooks[method];
    if (hook) return hook(id, init);
    return method === 'GET' ? s.read() : s.apply(id, method, JSON.parse(init.body).revision);
  };
  s.sent = (method) => s.calls.filter((c) => c.method === method).length;
  return s;
}
let club = 0;
const opened = []; // every card is taken off the page with its test, as a page has one sign-in
function open(extra = {}) {
  const o = { view: { status: null, rows: {} }, changes: [], uid: 'mum' };
  if (!extra.orgId) club += 1; // what one card left unanswered is another club's
  o.session = createProfileSharingSession({
    apiUrl: 'https://api.test/', orgId: `club${club}`, uid: 'mum', getIdToken: async () => tokenFor(o.uid), settleMs: 0, timeoutMs: 60,
    onView: (v) => { o.view = v; }, onChange: (id, state) => o.changes.push([id, state]), ...extra,
  });
  opened.push(o);
  o.state = (id) => o.view.status.children.find((c) => c.athleteId === id).state;
  o.row = (id) => o.view.rows[id];
  o.shown = (id) => ({ ...o.view.status.wording, revision: o.view.status.children.find((c) => c.athleteId === id).revision });
  return o;
}
const live = (name, fn) => test(name, async () => { try { await fn(); } finally { globalThis.fetch = realFetch; opened.splice(0).forEach((o) => o.session.end()); } });

live('reads the choice for this club with the bearer token and no cache; shows the text as it came', async () => {
  const s = server({ a: 'not_shared' });
  const got = await fetchProfileSharing('https://api.test/', tokenFor('mum'), 'club1');
  assert.deepEqual(got.wording, wording);
  const { url, init } = s.calls[0];
  assert.deepEqual([url, init.headers['X-Organization-ID'], init.headers.Authorization, init.cache], ['https://api.test/api/profile-sharing', 'club1', `Bearer ${tokenFor('mum')}`, 'no-store']);
});

live('shows nothing when the club does not ask, on an older API, on an answer that makes no sense, or when it cannot be read', async () => {
  const child = { athleteId: 'a', state: 'not_shared', revision: 0 };
  for (const answer of [json(200, { enabled: false, wording, children: [] }), json(200, { enabled: true }), json(404, {}), json(500, {}),
    json(200, { enabled: true, wording: { ...wording, textHash: undefined }, children: [child] }), json(200, { enabled: true, wording, children: [{ ...child, state: 'maybe' }] }), json(200, { enabled: true, wording, children: [{ ...child, revision: undefined }] })]) {
    globalThis.fetch = async () => answer;
    assert.equal(await fetchProfileSharing('https://api.test', tokenFor('mum'), 'club1'), null);
  }
  globalThis.fetch = async () => { throw new Error('offline'); };
  assert.equal(await fetchProfileSharing('https://api.test', tokenFor('mum'), 'club1'), null);
});

live('a choice sends the version, hash and choice number on the screen and nothing about who the parent is', async () => {
  const s = server({ 'kid 1': 'not_shared' });
  assert.deepEqual(await chooseProfileSharing('https://api.test', tokenFor('mum'), 'club1', 'kid 1', 'share', { ...wording, revision: 0 }), { kind: 'saved', state: 'shared', revision: 1 });
  assert.deepEqual(await chooseProfileSharing('https://api.test', tokenFor('mum'), 'club1', 'kid 1', 'stop', { ...wording, revision: 1 }), { kind: 'saved', state: 'withdrawn', revision: 2 });
  assert.deepEqual(s.calls.map((c) => [c.method, c.url, JSON.parse(c.init.body)]), [['POST', 0], ['DELETE', 1]].map(([m, revision]) => [m, 'https://api.test/api/profile-sharing/kid%201', { wordingVersion: 'v1', textHash: 'h1', revision }]));
});

live('an answer that does not name the state asked for is not a yes', async () => {
  for (const [choice, body] of [['share', {}], ['share', { state: 'withdrawn' }], ['stop', { state: 'shared', revision: 1 }], ['stop', null], ['share', { state: 'shared' }]]) {
    globalThis.fetch = async () => json(200, body);
    assert.deepEqual(await chooseProfileSharing('https://api.test', tokenFor('mum'), 'club1', 'k', choice, { ...wording, revision: 0 }), { kind: 'unknown' });
  }
});

test('the card is nothing in the very render that signs out or starts a staff view, and another card for another account or club', () => {
  const props = { apiUrl: 'https://api.test', orgId: 'club1', userKey: 'mum', getIdToken: async () => null };
  assert.equal(ProfileSharingCard({ ...props, skip: true }), null);
  assert.equal(ProfileSharingCard({ ...props, userKey: null }), null);
  const keys = [props, { ...props, userKey: 'dad' }, { ...props, orgId: 'club2' }].map((p) => ProfileSharingCard(p).key);
  assert.equal(new Set(keys).size, 3);
});

live('nothing is sent when the site has signed in someone else since the card was drawn', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  o.uid = 'dad';
  await o.session.choose('a', 'share', o.shown('a'));
  assert.equal(s.sent('POST'), 0);
  assert.deepEqual(o.view, { status: null, rows: {}, cooling: false }); // nor does one family's card stay up for another
  o.uid = 'mum';
  await o.session.resumed();
  assert.equal(o.state('a'), 'not_shared');
  // A read on its way when that was seen is not shown either.
  let give;
  s.hooks.GET = () => new Promise((r) => { const now = s.read(); give = () => r(now); });
  const looking = o.session.resumed();
  await until(() => give);
  o.uid = 'dad';
  await o.session.choose('a', 'share', o.shown('a'));
  give(); await looking;
  assert.equal(o.view.status, null);
  delete s.hooks.GET;
  // Signed out, or no answer: nobody else is there, so the card stays and says so.
  const p = open({ getIdToken: async () => p.token });
  p.token = tokenFor('mum');
  await p.session.load();
  p.token = null;
  await p.session.choose('a', 'share', p.shown('a'));
  assert.match(p.row('a').message, /could not confirm that you are signed in/);
  assert.equal(uidOfToken('garbage'), null);
});

live('nothing that arrives after the card is gone is sent, shown or reported', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  let answer;
  s.hooks.POST = () => new Promise((r) => { answer = () => r(s.apply('a', 'POST')); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  o.session.end();
  const before = o.view;
  answer();
  await saving;
  assert.equal(o.view, before);
  assert.deepEqual(o.changes, []);

  let give;
  const p = open({ getIdToken: () => (p.held ? new Promise((r) => { give = () => r(tokenFor('mum')); }) : Promise.resolve(tokenFor('mum'))) });
  s.states.a = 'not_shared';
  await p.session.load();
  p.held = true;
  const sent = s.sent('POST');
  const late = p.session.choose('a', 'share', p.shown('a'));
  p.session.end();
  give();
  await late;
  assert.equal(s.sent('POST'), sent);
});

live('a lost answer is looked up: done is shown as done, not done is not known, and a check settles it', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.POST = (id) => { if (id === 'a') s.apply(id, 'POST'); throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  assert.deepEqual([o.state('a'), o.row('a').phase, o.changes], ['shared', 'idle', [['a', 'shared']]]);
  await o.session.choose('b', 'share', o.shown('b'));
  assert.equal(o.row('b').phase, 'unknown');
  assert.match(profileSharingText({ state: o.state('b') }, o.row('b'), 'Club A'), /could not confirm/);
  await o.session.choose('b', 'stop', o.shown('b')); // not from here: only the same again
  assert.equal(s.sent('DELETE'), 0);
  await o.session.check('b'); // unchanged, and the first request may still be under way
  assert.equal(o.row('b').phase, 'unknown');
  s.set('b', 'shared'); // the first one got there after all
  await o.session.check('b');
  assert.deepEqual([o.state('b'), o.row('b').phase], ['shared', 'idle']);
  assert.deepEqual(o.changes.at(-1), ['b', 'shared']);
});

live('a save that hangs is given up on, and another child can be answered for meanwhile', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.POST = (id) => (id === 'a' ? new Promise(() => {}) : s.apply(id, 'POST'));
  const stuck = o.session.choose('a', 'share', o.shown('a'));
  await o.session.choose('b', 'share', o.shown('b'));
  assert.deepEqual([o.state('b'), o.row('a').phase], ['shared', 'saving']);
  await stuck;
  assert.equal(o.row('a').phase, 'unknown');
});

live('after stopping, the next click never shares: that takes a step of its own, and its buttons are off while a double click could reach them', async () => {
  const s = server({ a: 'shared' });
  const o = open({ settleMs: 30 });
  await o.session.load();
  await o.session.choose('a', 'stop', o.shown('a'));
  assert.deepEqual([o.state('a'), o.view.cooling], ['withdrawn', true]);
  o.session.reopen('a');
  await o.session.choose('a', 'share', o.shown('a'));
  assert.deepEqual([s.sent('POST'), o.row('a').reopened], [0, false]);
  await until(() => !o.view.cooling);
  o.session.reopen('a');
  assert.deepEqual([o.row('a').reopened, o.view.cooling], [true, true]);
  assert.equal(profileSharingText({ state: 'withdrawn' }, o.row('a'), 'Club A'), 'Sharing with Club A was stopped.');
});

live('"Do not share" is confirmed with the server, and says so when the other parent has shared since', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared', c: 'not_shared' });
  const o = open();
  await o.session.load();
  await o.session.decline('a');
  assert.equal(o.row('a').declined, true);
  s.set('b', 'shared');
  await o.session.decline('b');
  assert.deepEqual([o.state('b'), o.row('b').declined], ['shared', false]);
  assert.match(o.row('b').message, /shared already/);
  s.hooks.GET = () => json(500, {});
  await o.session.decline('c');
  assert.deepEqual([o.row('c').declined, o.row('c').phase], [false, 'unknown']);
});

live('a refusal shows why and reads again: changed wording comes up, and a club that stopped asking takes the card away', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.wording = { ...wording, version: 'v2', textHash: 'h2' };
  s.hooks.POST = () => json(409, { error: 'This page is out of date.', reason: 'wording_changed' });
  await o.session.choose('a', 'share', o.shown('a'));
  assert.deepEqual([o.state('a'), o.row('a').message, o.view.status.wording.textHash], ['not_shared', 'This page is out of date.', 'h2']);
  s.enabled = false;
  s.hooks.POST = () => json(409, { error: 'No.', reason: 'not_required' });
  await o.session.choose('a', 'share', o.shown('a'));
  assert.equal(o.view.status, null);
  assert.deepEqual(o.changes, []);
});

live('a read begun before a choice does not undo it on the screen', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const old = s.read();
  let answer;
  s.hooks.GET = () => new Promise((r) => { answer = () => r(old); });
  const declining = o.session.decline('b');
  await until(() => answer);
  await o.session.choose('a', 'share', o.shown('a'));
  answer();
  await declining;
  assert.deepEqual([o.state('a'), o.row('b').declined], ['shared', true]);
});

live('a lost choice can be repeated, and one that can no longer be carried out settles as not done', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ lateMs: 40 });
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  await o.session.choose('b', 'share', o.shown('b'));
  assert.deepEqual([o.row('a').phase, o.row('a').pending], ['unknown', 'share']);
  s.hooks.POST = undefined;
  await o.session.choose('a', 'share', o.shown('a'));
  assert.deepEqual([o.state('a'), o.row('a').phase, o.row('a').pending], ['shared', 'idle', null]);
  await new Promise((r) => setTimeout(r, 120));
  await o.session.check('b');
  assert.deepEqual([o.state('b'), o.row('b').phase], ['not_shared', 'idle']);
});

live('a read taken during a save does not undo it', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let save; let read;
  s.hooks.POST = () => new Promise((r) => { save = () => r(s.apply('a', 'POST')); });
  const old = s.read();
  s.hooks.GET = () => new Promise((r) => { read = () => r(old); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => save);
  const declining = o.session.decline('b');
  await until(() => read);
  save(); await saving;
  read(); await declining;
  assert.deepEqual([o.state('a'), o.row('b').declined], ['shared', true]);
});

live('two confirmations that cross each update their own row', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  s.set('a', 'shared');
  const gives = [];
  s.hooks.GET = () => new Promise((r) => { gives.push(() => r(s.read())); });
  const first = o.session.decline('a');
  await until(() => gives.length === 1);
  const second = o.session.decline('b');
  await until(() => gives.length === 2);
  gives[1](); await second;
  gives[0](); await first;
  assert.deepEqual([o.state('a'), o.row('b').declined], ['shared', true]);
  assert.match(o.row('a').message, /shared already/);
  // The other parent stops sharing; the next read of anything clears what the row said.
  s.set('a', 'withdrawn');
  s.hooks.GET = undefined;
  await o.session.decline('b');
  assert.deepEqual([o.state('a'), o.row('a').message], ['withdrawn', null]);
});

live('what is sent is the wording the button was drawn with, whatever has been read since', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.wording = { ...wording, version: 'v2', textHash: 'h2' };
  await o.session.decline('a');
  await o.session.choose('a', 'share', { ...wording, revision: 0 });
  const { before, ...sent } = JSON.parse(s.calls.find((c) => c.method === 'POST').init.body);
  assert.deepEqual([sent, typeof before], [{ wordingVersion: 'v1', textHash: 'h1', revision: 0 }, 'number']);
});

live('a sign-in that never answers is given up on, and a token that comes late sends nothing', async () => {
  const s = server({ a: 'not_shared' });
  let give; let held = false;
  const o = open({ getIdToken: () => (held ? new Promise((r) => { give = () => r(tokenFor('mum')); }) : Promise.resolve(tokenFor('mum'))) });
  await o.session.load();
  held = true;
  await o.session.choose('a', 'share', o.shown('a'));
  assert.equal(o.row('a').phase, 'idle');
  assert.match(o.row('a').message, /could not confirm/);
  give();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(s.sent('POST'), 0);
});

live('a first request that arrives after the parent has shared again and stopped changes nothing', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  let first;
  s.hooks.POST = (id, init) => { first = () => s.apply(id, 'POST', JSON.parse(init.body).revision); throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  s.hooks.POST = undefined;
  await o.session.choose('a', 'share', o.shown('a'));
  await o.session.choose('a', 'stop', o.shown('a'));
  assert.equal(first().status, 409);
  assert.deepEqual([s.states.a, o.state('a'), o.row('a').phase], ['withdrawn', 'withdrawn', 'idle']);
});

live('a card taken away and put back still says that a choice is unconfirmed, for that account and club only', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  let answer;
  s.hooks.POST = () => new Promise((r) => { answer = () => r(s.apply('a', 'POST')); });
  const sending = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  o.session.end();
  const back = open({ orgId: `club${club}` });
  await back.session.load();
  assert.deepEqual([back.row('a').phase, back.row('a').pending], ['unknown', 'share']);
  const elsewhere = open();
  await elsewhere.session.load();
  assert.equal(elsewhere.row('a').phase, 'idle');
  answer(); await sending;
  await back.session.check('a');
  assert.deepEqual([back.state('a'), back.row('a').phase], ['shared', 'idle']);
  assert.deepEqual(o.changes, []);
});

live('a refused retry does not settle the choice before it, and what someone else did is not taken for it', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ lateMs: 20 });
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  await new Promise((r) => setTimeout(r, 30));
  s.hooks.POST = () => json(429, { error: 'Too many.' });
  s.hooks.GET = () => json(500, {});
  await o.session.choose('a', 'share', o.shown('a'));
  assert.deepEqual([o.row('a').phase, o.row('a').message], ['unknown', 'The last try did not go through. An earlier one may still.']);
  // The other parent shared and stopped: the lost choice can no longer be carried out, and is not reported as this parent's.
  s.hooks.GET = undefined;
  s.set('a', 'shared'); s.set('a', 'withdrawn');
  await o.session.check('a');
  assert.deepEqual([o.state('a'), o.row('a').phase, o.changes], ['withdrawn', 'idle', []]);
});

live('an older read that comes last neither hides newer news nor leaves a row saving', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  for (const old of [s.read(), json(404, {})]) {
    const gives = [];
    s.hooks.GET = () => new Promise((r) => { gives.push(r); });
    const first = o.session.decline('a');
    await until(() => gives.length === 1);
    s.set('a', 'shared');
    const second = o.session.decline('b');
    await until(() => gives.length === 2);
    gives[1](s.read()); await second;
    gives[0](old); await first;
    assert.equal(o.state('a'), 'shared');
    assert.notEqual(o.row('a').phase, 'saving');
    assert.equal(o.row('a').declined, false);
  }
});

live('a card put back does not believe a read from before the save that the first one confirmed', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  let answer;
  s.hooks.POST = () => new Promise((r) => { answer = () => r(s.apply('a', 'POST')); });
  const sending = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  o.session.end();
  const old = s.read();
  let give;
  s.hooks.GET = () => new Promise((r) => { give = () => r(old); });
  const back = open({ orgId: `club${club}`, timeoutMs: 1000 });
  const loading = back.session.load();
  await until(() => give);
  answer(); await sending;
  give(); await loading;
  assert.equal(back.row('a').phase, 'unknown');
  s.hooks.GET = undefined;
  await back.session.check('a');
  assert.deepEqual([back.state('a'), back.row('a').phase], ['shared', 'idle']);
});

live('an unanswered choice outlives a reload of the page, with no name in what is kept', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  const text = [...kept.values()].join();
  assert.ok(text.includes('"share"') && !text.includes('Kid'));
  const again = await import('../dist/profileSharingSession.js?reloaded');
  let view;
  const session = again.createProfileSharingSession({ apiUrl: 'https://api.test/', orgId: `club${club}`, uid: 'mum', getIdToken: async () => tokenFor('mum'), onView: (v) => { view = v; } });
  await session.load();
  assert.deepEqual([view.rows.a.phase, view.rows.a.pending], ['unknown', 'share']);
});

live('a first stop that arrives after a later share is refused', async () => {
  const s = server({ a: 'shared' });
  const o = open();
  await o.session.load();
  let first;
  s.hooks.DELETE = (id, init) => { first = () => s.apply(id, 'DELETE', JSON.parse(init.body).revision); throw new Error('cut off'); };
  await o.session.choose('a', 'stop', o.shown('a'));
  s.hooks.DELETE = undefined;
  await o.session.choose('a', 'stop', o.shown('a'));
  o.session.reopen('a');
  await o.session.choose('a', 'share', o.shown('a'));
  assert.equal(first().status, 409);
  assert.deepEqual([s.states.a, o.state('a')], ['shared', 'shared']);
});

live('a card the club has taken away is not brought back by an older read', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const old = s.read();
  const gives = [];
  s.hooks.GET = () => new Promise((r) => { gives.push(r); });
  const first = o.session.decline('a');
  await until(() => gives.length === 1);
  const second = o.session.decline('b');
  await until(() => gives.length === 2);
  gives[1](json(404, {})); await second;
  gives[0](old); await first;
  assert.equal(o.view.status, null);
});

live('a refusal that cannot be looked into leaves the state unknown, and an overtaken answer is not reported', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  s.hooks.POST = () => json(429, { error: 'Too many.' });
  s.hooks.GET = () => json(500, {});
  await o.session.choose('a', 'share', o.shown('a'));
  assert.deepEqual([o.row('a').phase, o.row('a').message], ['unknown', 'Too many.']);
  s.hooks.GET = undefined;
  await o.session.check('a');
  let answer;
  s.hooks.POST = () => { const res = s.apply('a', 'POST'); return new Promise((r) => { answer = () => r(res); }); };
  const sending = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  s.set('a', 'withdrawn');
  await o.session.decline('b');
  answer(); await sending;
  assert.deepEqual([o.state('a'), o.row('a').phase], ['withdrawn', 'idle']);
  assert.deepEqual(o.changes, []);
});

live('stop pressed on a screen that is out of date says so, shows where things stand, and undoes no later share by itself', async () => {
  const s = server({ a: 'shared' });
  const o = open();
  await o.session.load();
  s.set('a', 'withdrawn'); s.set('a', 'shared'); // the other parent
  await o.session.choose('a', 'stop', o.shown('a'));
  assert.deepEqual([s.sent('DELETE'), s.states.a, o.state('a'), o.row('a').phase, o.row('a').message], [1, 'shared', 'shared', 'idle', 'This choice has changed.']);
  await o.session.choose('a', 'stop', o.shown('a'));
  assert.deepEqual([s.states.a, o.state('a')], ['withdrawn', 'withdrawn']);
});

live('a second tab knows of a choice the first has sent, and does not confirm "Do not share" over it', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  const other = await import('../dist/profileSharingSession.js?tab2');
  let view;
  const tab = other.createProfileSharingSession({ apiUrl: 'https://api.test/', orgId: `club${club}`, uid: 'mum', settleMs: 0, getIdToken: async () => tokenFor('mum'), onView: (v) => { view = v; } });
  await tab.load();
  let answer;
  s.hooks.POST = () => new Promise((r) => { answer = () => r(s.apply('a', 'POST')); });
  const sending = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  await tab.decline('a');
  assert.deepEqual([view.rows.a.phase, view.rows.a.pending], ['unknown', 'share']);
  answer(); await sending;
  await tab.check('a');
  assert.deepEqual([view.status.children[0].state, view.rows.a.phase], ['shared', 'idle']);
});

live('a read begun before a failed look does not settle the row', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const gives = [];
  const old = s.read();
  s.hooks.GET = () => new Promise((r) => { gives.push(r); });
  const first = o.session.decline('b');
  await until(() => gives.length === 1);
  s.set('a', 'shared');
  const second = o.session.decline('a');
  await until(() => gives.length === 2);
  gives[1](json(500, {})); await second;
  gives[0](old); await first;
  assert.equal(o.row('a').phase, 'unknown');
  s.hooks.GET = undefined;
  await o.session.check('a');
  assert.deepEqual([o.state('a'), o.row('a').phase], ['shared', 'idle']);
});

live('a card drawn anew straight after a change keeps its buttons off as long', async () => {
  server({ a: 'not_shared' });
  const o = open({ settleMs: 60 });
  await o.session.load();
  await o.session.choose('a', 'share', o.shown('a'));
  o.session.end();
  const back = open({ orgId: `club${club}`, settleMs: 60 });
  await back.session.load();
  await back.session.choose('a', 'stop', back.shown('a'));
  assert.deepEqual([back.state('a'), back.view.cooling], ['shared', true]);
  await until(() => !back.view.cooling);
  await back.session.choose('a', 'stop', back.shown('a'));
  assert.equal(back.state('a'), 'withdrawn');
});

live('one pause for the whole card: a second click presses nothing for the next child either', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ settleMs: 40 });
  await o.session.load();
  await o.session.choose('a', 'share', o.shown('a'));
  await o.session.choose('b', 'share', o.shown('b'));
  assert.deepEqual([s.sent('POST'), o.state('b'), o.view.cooling], [1, 'not_shared', true]);
  await until(() => !o.view.cooling);
  await o.session.choose('b', 'share', o.shown('b'));
  assert.equal(o.state('b'), 'shared');
});

live('a save that outlives its card still holds the buttons of the one drawn in its place', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ settleMs: 40, timeoutMs: 1000 });
  await o.session.load();
  let answer;
  s.hooks.POST = () => new Promise((r) => { const res = s.apply('a', 'POST'); answer = () => r(res); });
  const sending = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  o.session.end();
  await new Promise((r) => setTimeout(r, 60));
  const back = open({ orgId: `club${club}`, settleMs: 40 });
  await back.session.load();
  answer(); await sending;
  await back.session.choose('a', 'stop', back.shown('a'));
  assert.deepEqual([s.sent('DELETE'), s.states.a], [0, 'shared']);
});

live('tabs: a read made before another tab saved a choice is not believed, and one tab\'s refusal leaves the other\'s request open', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const other = await import('../dist/profileSharingSession.js?tab3');
  let view;
  const tab = other.createProfileSharingSession({ apiUrl: 'https://api.test/', orgId: `club${club}`, uid: 'mum', settleMs: 0, timeoutMs: 1000, getIdToken: async () => tokenFor('mum'), onView: (v) => { view = v; } });
  await tab.load();
  let give;
  const old = s.read();
  s.hooks.GET = () => new Promise((r) => { give = () => r(old); });
  const declining = tab.decline('a');
  await until(() => give);
  await o.session.choose('a', 'share', o.shown('a'));
  give(); await declining;
  assert.equal(view.rows.a.phase, 'unknown');
  s.hooks.GET = undefined;
  await tab.check('a');
  assert.deepEqual([view.status.children[0].state, view.rows.a.phase], ['shared', 'idle']);

  // Both tabs send the same choice; the first is refused while the second is on its way.
  s.set('a', 'withdrawn');
  await o.session.check('a'); await tab.check('a');
  const answers = [];
  s.hooks.POST = () => new Promise((r) => { answers.push(r); });
  const first = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answers.length === 1);
  await tab.check('a');
  const second = tab.choose('a', 'share', { ...view.status.wording, revision: view.status.children[0].revision });
  await until(() => answers.length === 2);
  answers[0](json(403, { error: 'No' })); await first;
  assert.deepEqual([o.row('a').phase, o.row('a').pending], ['unknown', 'share']);
  answers[1](s.apply('a', 'POST')); await second;
  assert.equal(view.status.children[0].state, 'shared');
});

live('an old read that shows the state asked for does not settle a later request for it', async () => {
  const s = server({ a: 'not_shared' });
  s.set('a', 'shared');
  const old = s.read();
  s.set('a', 'withdrawn');
  const o = open();
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  s.hooks.GET = () => old;
  const back = open({ orgId: `club${club}` });
  await back.session.load();
  assert.deepEqual([back.row('a').phase, back.row('a').pending, back.changes], ['unknown', 'share', []]);
});

live('a child gone from the list while a look was on its way comes back with buttons that work', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open();
  await o.session.load();
  const all = { ...s.states };
  delete s.states.a;
  await o.session.decline('a');
  s.states = all;
  await o.session.decline('b');
  assert.equal(o.row('a').phase, 'idle');
  await o.session.decline('a');
  assert.equal(o.row('a').declined, true);
});

/** A second tab: its own page, the same browser. */
let tabs = 0;
async function anotherTab(extra = {}) {
  tabs += 1;
  const { createProfileSharingSession: create } = await import(`../dist/profileSharingSession.js?another${tabs}`);
  const o = { view: { status: null, rows: {} }, changes: [] };
  o.session = create({ apiUrl: 'https://api.test/', orgId: `club${club}`, uid: 'mum', settleMs: 0, timeoutMs: 1000, getIdToken: async () => tokenFor('mum'), onView: (v) => { o.view = v; }, onChange: (id, state) => o.changes.push([id, state]), ...extra });
  opened.push(o);
  o.state = (id) => o.view.status.children.find((c) => c.athleteId === id).state;
  o.row = (id) => o.view.rows[id];
  o.shown = (id) => ({ ...o.view.status.wording, revision: o.view.status.children.find((c) => c.athleteId === id).revision });
  return o;
}

live('an open card hears of another tab\'s choice: not known while it is on its way, then as the server has it', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const tab = await anotherTab();
  await tab.session.load();
  let answer;
  s.hooks.POST = () => new Promise((r) => { answer = () => r(s.apply('a', 'POST')); });
  const sending = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  await tab.session.heard();
  assert.deepEqual([tab.row('a').phase, tab.row('a').pending], ['unknown', 'share']);
  answer(); await sending;
  await tab.session.heard();
  assert.deepEqual([tab.state('a'), tab.row('a').phase], ['shared', 'idle']);
  const reads = s.sent('GET');
  await tab.session.heard(); await o.session.heard();
  assert.equal(s.sent('GET'), reads); // nothing new, nothing asked
});

live('tabs: a refused request stays answered, and neither tab\'s entry is lost to the other', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const tab = await anotherTab();
  const answers = [];
  s.hooks.POST = (id) => new Promise((r) => { answers.push([id, r]); });
  const first = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answers.length === 1);
  await tab.session.load();
  const second = tab.session.choose('a', 'share', tab.shown('a'));
  await until(() => answers.length === 2);
  const third = o.session.choose('b', 'share', o.shown('b'));
  await until(() => answers.length === 3);
  const late = await anotherTab();
  await late.session.load();
  assert.deepEqual([late.row('a').pending, late.row('b').pending], ['share', 'share']);
  answers[0][1](json(403, { error: 'No' })); await first;
  await tab.session.heard(); // as the browser tells it
  answers[1][1](json(403, { error: 'No' })); await second;
  assert.deepEqual([tab.row('a').phase, tab.state('a')], ['idle', 'not_shared']);
  answers[2][1](s.apply('b', 'POST')); await third;
});

live('a choice kept from before a reload stays not known past its time, until a read settles it', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ lateMs: 40 });
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  let signedIn = true;
  const tab = await anotherTab({ getIdToken: async () => (signedIn ? tokenFor('mum') : null) });
  await tab.session.load();
  await new Promise((r) => setTimeout(r, 120));
  signedIn = false;
  await tab.session.choose('a', 'share', tab.shown('a'));
  assert.equal(tab.row('a').phase, 'unknown');
  signedIn = true;
  await tab.session.check('a');
  assert.equal(tab.row('a').phase, 'idle');
});

live('a change is told once, and one already overtaken in another tab is not told', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  s.hooks.POST = undefined;
  await o.session.choose('a', 'share', o.shown('a'));
  assert.deepEqual(o.changes, [['a', 'shared']]);
  await o.session.choose('a', 'stop', o.shown('a'));

  let answer;
  s.hooks.POST = () => new Promise((r) => { const res = s.apply('a', 'POST'); answer = () => r(res); });
  o.session.reopen('a');
  const sending = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  const tab = await anotherTab();
  await tab.session.load();
  await tab.session.choose('a', 'stop', tab.shown('a'));
  answer(); await sending;
  assert.deepEqual([o.changes, o.state('a')], [[['a', 'shared'], ['a', 'withdrawn']], 'withdrawn']);
});

live('a share waiting for the sign-in is known to other tabs, and forgotten when it is never sent', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let give;
  const slow = open({ orgId: `club${club}`, timeoutMs: 1000, getIdToken: () => (give === undefined ? Promise.resolve(tokenFor('mum')) : new Promise((r) => { give = r; })) });
  await slow.session.load();
  give = null;
  const sending = slow.session.choose('a', 'share', slow.shown('a'));
  await until(() => give);
  const tab = await anotherTab();
  await tab.session.load();
  assert.deepEqual([tab.row('a').phase, tab.row('a').pending], ['unknown', 'share']);
  give(null); await sending;
  assert.deepEqual([s.sent('POST'), slow.row('a').phase], [0, 'idle']);
  await tab.session.heard();
  assert.equal(tab.row('a').phase, 'idle');
});

live('a state another tab disproved stays not known until it is read again, and many changes ask for few reads', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ lateMs: 30 });
  await o.session.load();
  const tab = await anotherTab({ lateMs: 30 });
  await tab.session.load();
  await o.session.choose('a', 'share', o.shown('a'));
  s.hooks.GET = () => json(500, {});
  await tab.session.heard();
  await new Promise((r) => setTimeout(r, 50)); // the number kept has run out
  await tab.session.heard();
  assert.equal(tab.row('a').phase, 'unknown');
  s.hooks.GET = undefined;
  await tab.session.check('a');
  assert.deepEqual([tab.state('a'), tab.row('a').phase], ['shared', 'idle']);

  await o.session.choose('a', 'stop', o.shown('a'));
  const gives = [];
  const before = s.sent('GET');
  s.hooks.GET = () => new Promise((r) => { gives.push(() => r(s.read())); });
  const all = [tab.session.heard(), tab.session.heard(), tab.session.heard(), tab.session.heard()];
  await until(() => gives.length === 1);
  gives[0]();
  await until(() => gives.length === 2);
  gives[1](); await Promise.all(all);
  assert.deepEqual([s.sent('GET') - before, tab.state('a')], [2, 'withdrawn']);
});

live('a share no other tab could know of is not sent, and says why; a stop is', async () => {
  const s = server({ a: 'not_shared', b: 'shared' });
  const o = open();
  await o.session.load();
  const real = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => { throw new Error('full'); };
  try {
    await o.session.choose('a', 'share', o.shown('a'));
    assert.deepEqual([s.sent('POST'), o.state('a'), o.row('a').phase], [0, 'not_shared', 'idle']);
    assert.match(o.row('a').message, /browser/);
    await o.session.choose('b', 'stop', o.shown('b'));
    assert.equal(s.states.b, 'withdrawn');
  } finally { globalThis.localStorage.setItem = real; }
});

live('the card that sent a share tells the site of it, though another tab settled the request first', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  s.hooks.POST = () => { s.apply('a', 'POST'); throw new Error('cut off'); };
  let give;
  s.hooks.GET = () => new Promise((r) => { give = () => r(s.read()); });
  const sending = o.session.choose('a', 'share', o.shown('a'));
  await until(() => give);
  const mine = give;
  s.hooks.GET = undefined;
  const tab = await anotherTab();
  await tab.session.load();
  mine(); await sending;
  await until(() => o.changes.length > 0); // once it has been read again, as the other tab was ahead of this read
  assert.deepEqual(o.changes, [['a', 'shared']]);
});

live('an unknown row stays so when its entry is gone, until the server has been read', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  kept.clear();
  s.hooks.GET = () => json(500, {});
  await o.session.heard();
  assert.equal(o.row('a').phase, 'unknown');
  s.apply('a', 'POST');
  s.hooks.GET = undefined;
  await o.session.heard();
  assert.deepEqual([o.state('a'), o.row('a').phase, o.changes], ['shared', 'idle', [['a', 'shared']]]);
});

live('a share whose time ran out while it waited for the sign-in is not sent', async () => {
  const s = server({ a: 'not_shared' });
  let slow = false;
  const o = open({ lateMs: 20, timeoutMs: 1000, getIdToken: () => new Promise((r) => { setTimeout(() => r(tokenFor('mum')), slow ? 50 : 0); }) });
  await o.session.load();
  slow = true;
  await o.session.choose('a', 'share', o.shown('a'));
  assert.deepEqual([s.sent('POST'), o.state('a'), o.row('a').phase], [0, 'not_shared', 'idle']);
  assert.match(o.row('a').message, /nothing was sent/);
});

live('the card that sent a share tells the site when it lands late and another tab sees it first', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  s.apply('a', 'POST');
  const tab = await anotherTab();
  await tab.session.load();
  await o.session.heard();
  assert.deepEqual([o.state('a'), o.changes], ['shared', [['a', 'shared']]]);
});

live('an unanswered share counts though the browser no longer keeps it, and by whichever way the address is written', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.POST = () => { kept.clear(); throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  assert.deepEqual([o.row('a').phase, o.row('a').pending], ['unknown', 'share']);
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  const tab = await anotherTab({ apiUrl: 'https://api.test' });
  await tab.session.load();
  assert.deepEqual([tab.row('a').phase, tab.row('a').pending], ['unknown', 'share']);
});

live('a page looked at again shows what has changed since, however long ago', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.set('a', 'shared');
  await o.session.resumed();
  assert.deepEqual([o.state('a'), o.row('a').phase], ['shared', 'idle']);
});

live('a refused repeat leaves the first request the card\'s to tell of', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  s.hooks.POST = () => json(429, { error: 'Too many.' });
  await o.session.choose('a', 'share', o.shown('a'));
  s.apply('a', 'POST');
  const tab = await anotherTab();
  await tab.session.load();
  await o.session.heard();
  assert.deepEqual(o.changes, [['a', 'shared']]);
});

live('a share another tab was seen to send counts though the browser no longer keeps it, and is over when that tab says so', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  const tab = await anotherTab();
  await tab.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  await tab.session.heard([...kept.keys()].find((k) => k.includes(':sent:') && k.includes(`"club${club}"`)));
  assert.equal(tab.row('a').phase, 'unknown');
  const was = new Map(kept);
  kept.clear();
  await tab.session.heard(null);
  await tab.session.check('a');
  assert.deepEqual([tab.row('a').phase, tab.row('a').pending], ['unknown', 'share']);
  for (const k of was.keys()) await tab.session.heard(k);
  assert.equal(tab.row('a').phase, 'idle');
});

live('setting the device clock forward does not settle a share', async () => {
  server({ a: 'not_shared' }).hooks.POST = () => { throw new Error('cut off'); };
  const o = open();
  await o.session.load();
  await o.session.choose('a', 'share', o.shown('a'));
  const now = Date.now;
  Date.now = () => now() + 60 * 60_000;
  try {
    await o.session.check('a');
    assert.deepEqual([o.row('a').phase, o.row('a').pending], ['unknown', 'share']);
    const reloaded = await anotherTab();
    await reloaded.session.load();
    assert.deepEqual([reloaded.row('a').phase, reloaded.row('a').pending], ['unknown', 'share']);
  } finally { Date.now = now; }
});

live('a page looked at again that cannot be read says nothing of any child until it can', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.GET = () => json(500, {});
  await o.session.resumed();
  assert.equal(o.row('a').phase, 'unknown');
  s.hooks.GET = undefined;
  await o.session.check('a');
  assert.equal(o.row('a').phase, 'idle');
});

live('a share another tab saw waiting for the sign-in is given its full time once it is sent', async () => {
  const s = server({ a: 'not_shared' });
  let give;
  const o = open({ lateMs: 100, timeoutMs: 1000, getIdToken: () => (give === undefined ? Promise.resolve(tokenFor('mum')) : new Promise((r) => { give = r; })) });
  await o.session.load();
  give = null;
  const sending = o.session.choose('a', 'share', o.shown('a'));
  await until(() => give);
  const tab = await anotherTab();
  await tab.session.load();
  await new Promise((r) => setTimeout(r, 60));
  let cut;
  s.hooks.POST = () => new Promise((_, no) => { cut = () => no(new Error('cut off')); });
  give(tokenFor('mum'));
  await until(() => cut);
  await new Promise((r) => setTimeout(r, 60)); // past the time it had while waiting
  await tab.session.check('a');
  assert.deepEqual([tab.row('a').phase, tab.row('a').pending], ['unknown', 'share']);
  o.session.end();
  cut(); await sending;
});

live('a card drawn anew on the page is told when the one before it never sent its share', async () => {
  server({ a: 'not_shared' });
  let give;
  const o = open({ timeoutMs: 1000, getIdToken: () => (give === undefined ? Promise.resolve(tokenFor('mum')) : new Promise((r) => { give = r; })) });
  await o.session.load();
  give = null;
  const sending = o.session.choose('a', 'share', o.shown('a'));
  await until(() => give);
  const next = open({ orgId: `club${club}` });
  await next.session.load();
  assert.deepEqual([next.row('a').phase, next.row('a').pending], ['unknown', 'share']);
  o.session.end();
  give(tokenFor('mum')); await sending;
  await until(() => next.row('a').phase === 'idle');
});

live('two readings asked for at once both hear that it failed', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.GET = () => json(500, {});
  await Promise.all([o.session.resumed(), o.session.resumed()]);
  assert.deepEqual([o.row('a').phase, o.row('b').phase], ['unknown', 'unknown']);
});

live('a card drawn anew counts an unanswered share though the browser no longer keeps it, and hears when another card settles it', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  const sent = JSON.parse(s.calls.find((c) => c.method === 'POST').init.body);
  assert.ok(sent.before > realNow() && sent.before < realNow() + 10 * 60_000); // the server begins none after it
  kept.clear();
  o.session.end();
  const next = open({ orgId: `club${club}` });
  const beside = open({ orgId: `club${club}` });
  await next.session.load();
  await beside.session.load();
  assert.deepEqual([next.row('a').phase, next.row('a').pending], ['unknown', 'share']);
  s.apply('a', 'POST');
  await next.session.check('a');
  await until(() => beside.state('a') === 'shared' && beside.row('a').phase === 'idle');
});

live('a device clock set forward does not lengthen the time a share is given', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  const now = Date.now;
  Date.now = () => now() + 60 * 60_000;
  try { await o.session.choose('a', 'share', o.shown('a')); } finally { Date.now = now; }
  assert.ok(JSON.parse(s.calls.find((c) => c.method === 'POST').init.body).before < realNow() + 10 * 60_000);
});

live('an old state with the same number does not settle another tab\'s share', async () => {
  const s = server({ a: 'shared' });
  const o = open();
  await o.session.load();
  s.states.a = 'not_shared'; // the club took the child off its list: no choice, so no new number
  const tab = await anotherTab();
  await tab.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await tab.session.choose('a', 'share', tab.shown('a'));
  await o.session.heard([...kept.keys()].find((k) => k.includes(':sent:')));
  assert.deepEqual([o.row('a').phase, [...kept.keys()].filter((k) => k.includes(':sent:')).length], ['unknown', 1]);
});

live('a card with nobody to tell leaves the telling to the one beside it', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const mute = open({ orgId: `club${club}`, onChange: () => false });
  await mute.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const sending = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  await mute.session.check('a');
  answer(); await sending;
  assert.deepEqual(o.changes, [['a', 'shared']]);
});

live('a read begun before another tab\'s share does not settle it', async () => {
  const s = server({ a: 'shared' });
  s.rev.a = 1;
  const o = open();
  let give;
  const old = s.read();
  s.hooks.GET = () => new Promise((r) => { give = () => r(old); });
  const loading = o.session.load();
  await until(() => give);
  delete s.hooks.GET;
  s.states.a = 'not_shared'; // the club took the child off its list
  const tab = await anotherTab();
  await tab.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await tab.session.choose('a', 'share', tab.shown('a'));
  give(); await loading;
  assert.deepEqual([o.row('a').phase, [...kept.keys()].filter((k) => k.includes(':sent:') && k.includes(`club${club}`)).length], ['unknown', 1]);
});

live('a device clock set far forward does not throw away a share still on its way', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  const now = Date.now;
  Date.now = () => now() + 200 * 24 * 60 * 60_000;
  try {
    const tab = await anotherTab();
    await tab.session.load();
    assert.deepEqual([tab.row('a').phase, tab.row('a').pending], ['unknown', 'share']);
  } finally { Date.now = now; }
});

live('a change learned of by a card with nobody to tell is told by the one beside it', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  const mute = open({ orgId: `club${club}`, onChange: undefined });
  await mute.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  s.set('a', 'shared'); // it lands after all
  await mute.session.check('a');
  assert.deepEqual(o.changes, [['a', 'shared']]);
});

live('a card drawn in place of one that was saving tells the site when it is saved', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { answer = () => r(s.apply(id, 'POST')); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  o.session.end();
  const next = open({ orgId: `club${club}` });
  await next.session.load();
  assert.equal(next.row('a').phase, 'unknown');
  answer(); await saving;
  await until(() => next.changes.length > 0);
  assert.deepEqual([o.changes, next.changes], [[], [['a', 'shared']]]);
  next.session.end();
});

live('a late answer does not say "shared" over a newer look that the club has taken the child off', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  s.states.a = 'not_shared'; // no new number
  await o.session.check('b');
  answer(); await saving;
  assert.deepEqual([o.state('a'), o.changes], ['not_shared', []]);
});

live('a device clock put back does not hold the buttons', async () => {
  server({ a: 'not_shared' });
  const o = open({ settleMs: 30 });
  await o.session.load();
  const now = Date.now;
  await o.session.check('a');
  Date.now = () => now() - 60 * 60_000;
  try { await until(() => o.view.cooling === false); } finally { Date.now = now; }
});

live('a late answer to a card that is gone does not have the next one say "shared" over its own newer look', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  o.session.end();
  s.states.a = 'not_shared';
  const next = open({ orgId: `club${club}` });
  await next.session.load();
  const reads = s.sent('GET');
  answer(); await saving;
  await until(() => s.sent('GET') > reads);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([next.changes, next.state('a')], [[], 'not_shared']);
  next.session.end();
});

live('a read that crossed the answer and says otherwise under the same number is asked about again', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let answer;
  let give;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  s.states.a = 'not_shared';
  s.hooks.GET = () => new Promise((r) => { const now = s.read(); give = () => r(now); });
  const looking = o.session.check('b');
  await until(() => give);
  delete s.hooks.GET;
  answer(); await saving;
  give(); await looking;
  await until(() => o.state('a') === 'not_shared' && o.row('a').phase === 'idle');
});

live('two tabs that learn of a choice at once keep the later number', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.set('a', 'shared'); s.set('a', 'withdrawn');
  const older = s.read();
  s.set('a', 'shared');
  const tab = await anotherTab();
  await tab.session.load();
  // The other tab's write lands after ours, though it is the older one.
  const name = [...kept.keys()].find((k) => k.includes(':number:') && k.includes(`club${club}`));
  kept.set(name.replace(/3$/, '2'), JSON.stringify({ revision: 2, until: realNow() + 1000 }));
  s.hooks.GET = () => older;
  await o.session.check('a');
  assert.equal(o.row('a').phase, 'unknown'); // out of date, and said so
});

live('a card whose first read failed reads again when the page is looked at', async () => {
  const s = server({ a: 'not_shared' });
  s.hooks.GET = () => { throw new Error('offline'); };
  const o = open();
  await o.session.load();
  assert.equal(o.view.status, null);
  delete s.hooks.GET;
  await o.session.resumed();
  assert.equal(o.state('a'), 'not_shared');
  s.enabled = false;
  const off = open();
  await off.session.load();
  const reads = s.sent('GET');
  await off.session.resumed();
  assert.equal(s.sent('GET'), reads); // a club that does not ask is not asked again
});

live('a saved choice\'s number is kept before the choice itself is taken away', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  const seen = [];
  const { removeItem } = globalThis.localStorage;
  globalThis.localStorage.removeItem = (k) => { if (k.includes(':sent:')) seen.push([...kept.keys()].some((n) => n.includes(`club${club}`) && n.endsWith(':1'))); removeItem(k); };
  try { await o.session.choose('a', 'share', o.shown('a')); } finally { globalThis.localStorage.removeItem = removeItem; }
  assert.deepEqual([seen.length > 0, seen.every(Boolean), s.sent('POST')], [true, true, 1]);
});

live('two reads that overlapped and disagree under one number are asked about again, whichever began first', async () => {
  const s = server({ a: 'shared', b: 'not_shared' });
  s.rev.a = 1;
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const gives = [];
  s.hooks.GET = () => new Promise((r) => { gives.push(r); });
  const first = o.session.check('a');
  await until(() => gives.length === 1);
  const second = o.session.check('b');
  await until(() => gives.length === 2);
  const stale = s.read();
  s.states.a = 'not_shared'; // the club took the child off
  delete s.hooks.GET;
  gives[0](s.read()); await first;
  gives[1](stale); await second;
  await until(() => o.state('a') === 'not_shared' && o.row('a').phase === 'idle');
});

live('a warning about an earlier try goes once that try is out of time', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ lateMs: 40, timeoutMs: 20 });
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  s.hooks.POST = () => json(409, { error: 'Not now.', reason: 'other' });
  await o.session.choose('a', 'share', o.shown('a'));
  await new Promise((r) => setTimeout(r, 120));
  await o.session.resumed();
  assert.deepEqual([o.row('a').phase, o.row('a').message], ['idle', null]);
});

live('with no room left, a saved choice\'s number takes the place of the choice, so another tab still knows', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  const { setItem } = globalThis.localStorage;
  let full = false;
  s.hooks.POST = (id) => { full = true; return s.apply(id, 'POST'); };
  const room = () => [...kept.keys()].filter((k) => k.includes(`club${club}`) && !k.includes('list:')).length;
  globalThis.localStorage.setItem = (k, v) => { if (full && !kept.has(k) && room() > 0) throw new Error('full'); setItem(k, v); };
  try { await o.session.choose('a', 'share', o.shown('a')); } finally { globalThis.localStorage.setItem = setItem; }
  assert.equal(o.state('a'), 'shared');
  assert.deepEqual([...kept.keys()].filter((k) => k.includes(`club${club}`) && !k.includes('list:')).map((k) => k.split(':').slice(-1)[0]), ['1']);
});

live('the site is not told of a change two reads disagree about until one has settled it', async () => {
  for (const ends of ['not_shared', 'shared']) {
    const s = server({ a: 'not_shared', b: 'not_shared' });
    const o = open({ timeoutMs: 1000 });
    await o.session.load();
    s.hooks.POST = (id) => { s.apply(id, 'POST'); throw new Error('cut off'); };
    const gives = [];
    s.hooks.GET = () => new Promise((r) => { gives.push(r); });
    const saving = o.session.choose('a', 'share', o.shown('a'));
    await until(() => gives.length === 1);
    const other = o.session.check('b');
    await until(() => gives.length === 2);
    const there = s.read();
    s.states.a = 'not_shared'; // the club took the child off, under the same number
    const gone = s.read();
    s.states.a = ends;
    let settle;
    s.hooks.GET = () => new Promise((r) => { const now = s.read(); settle = () => r(now); });
    gives[0](gone); gives[1](there);
    await until(() => settle);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(o.changes, []);
    delete s.hooks.GET;
    settle(); await saving; await other;
    await until(() => o.row('a').phase === 'idle');
    assert.deepEqual([o.state('a'), o.changes], [ends, ends === 'shared' ? [['a', 'shared']] : []]);
    o.session.end();
  }
});

live('once another account has been seen, nothing held up from before is sent or told', async () => {
  const s = server({ a: 'not_shared' });
  const waits = [];
  let hold = false;
  const o = open({ timeoutMs: 1000, getIdToken: () => (hold ? new Promise((r) => { waits.push(r); }) : Promise.resolve(tokenFor(o.uid))) });
  await o.session.load();
  hold = true;
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => waits.length === 1);
  hold = false;
  o.uid = 'dad';
  await o.session.resumed();
  waits[0](tokenFor('mum')); await saving;
  assert.deepEqual([s.sent('POST'), o.view.status], [0, null]);
  // A save of one card, answered when the card drawn after it has found somebody else signed in.
  const first = open({ timeoutMs: 1000 });
  await first.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const late = first.session.choose('a', 'share', first.shown('a'));
  await until(() => answer);
  first.session.end();
  const next = open({ orgId: `club${club}` });
  next.uid = 'dad';
  await next.session.load();
  answer(); await late;
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([next.changes, next.view.status], [[], null]);
  next.session.end();
});

live('with no room left, a number a read shows takes the place of the choice it settles', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  const { setItem } = globalThis.localStorage;
  let full = false;
  const mineNow = () => [...kept.keys()].filter((k) => k.includes(`club${club}`) && !k.includes('list:'));
  s.hooks.POST = (id) => { full = true; s.apply(id, 'POST'); throw new Error('cut off'); };
  globalThis.localStorage.setItem = (k, v) => { if (full && !kept.has(k) && mineNow().length > 0) throw new Error('full'); setItem(k, v); };
  try { await o.session.choose('a', 'share', o.shown('a')); } finally { globalThis.localStorage.setItem = setItem; }
  assert.deepEqual([o.state('a'), mineNow().map((k) => k.split(':').slice(-1)[0])], ['shared', ['1']]);
});

live('a late save does not settle what two reads disagreed about', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  const gives = [];
  s.hooks.GET = () => new Promise((r) => { gives.push(r); });
  const one = o.session.check('b');
  await until(() => gives.length === 1);
  const two = o.session.resumed();
  await until(() => gives.length === 2);
  const there = s.read();
  s.states.a = 'not_shared';
  const gone = s.read();
  s.hooks.GET = () => { throw new Error('offline'); };
  gives[0](gone); await one;
  gives[1](there); await two;
  answer(); await saving;
  assert.deepEqual([o.row('a').phase, o.changes], ['unknown', []]);
  delete s.hooks.GET;
  await o.session.check('a');
  assert.deepEqual([o.state('a'), o.row('a').phase, o.changes], ['not_shared', 'idle', []]);
});

live('one card that finds somebody else signed in takes down every other for the account that was there', async () => {
  const s = server({ a: 'not_shared' });
  let give;
  let hold = false;
  const o = open({ timeoutMs: 1000, getIdToken: () => (hold ? new Promise((r) => { give = () => r(tokenFor('mum')); }) : Promise.resolve(tokenFor('mum'))) });
  await o.session.load();
  const beside = open({ orgId: `club${club}` });
  await beside.session.load();
  hold = true;
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => give);
  beside.uid = 'dad';
  await beside.session.resumed();
  assert.deepEqual([o.view.status, beside.view.status], [null, null]);
  give(); await saving;
  assert.equal(s.sent('POST'), 0);
  o.session.end(); beside.session.end();
});

live('a warning about an earlier try goes when another tab has seen how it ended', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', o.shown('a'));
  s.hooks.POST = () => json(409, { error: 'Not now.', reason: 'other' });
  await o.session.choose('a', 'share', o.shown('a'));
  assert.match(o.row('a').message, /An earlier one may still/);
  const tab = await anotherTab();
  await tab.session.load();
  const entry = [...kept.keys()].find((k) => k.includes(':sent:') && k.includes(`club${club}`));
  await tab.session.choose('a', 'share', tab.shown('a'));
  kept.delete(entry);
  await tab.session.heard(entry);
  await tab.session.resumed();
  assert.deepEqual([tab.row('a').phase, tab.row('a').message], ['idle', null]);
});

live('a fault in what the site does with a change leaves the card working', async () => {
  const s = server({ a: 'not_shared' });
  const { error } = console;
  console.error = () => {};
  try {
    const o = open({ onChange: () => { throw new Error('site'); } });
    await o.session.load();
    s.hooks.POST = (id) => { s.apply(id, 'POST'); throw new Error('cut off'); };
    await o.session.choose('a', 'share', o.shown('a'));
    assert.deepEqual([o.state('a'), o.row('a').phase], ['shared', 'idle']);
    await o.session.choose('a', 'stop', o.shown('a'));
    assert.deepEqual([o.state('a'), o.row('a').phase], ['withdrawn', 'idle']);
  } finally { console.error = error; }
});

live('a card for the next account takes down one still there for the last, and what that one had held up', async () => {
  const s = server({ a: 'not_shared' });
  let give;
  let hold = false;
  let there = 'mum';
  const mum = open({ timeoutMs: 1000, getIdToken: () => (hold ? new Promise((r) => { give = () => { hold = false; r(tokenFor('mum')); }; }) : Promise.resolve(tokenFor(there))) });
  await mum.session.load();
  hold = true;
  const saving = mum.session.choose('a', 'share', mum.shown('a'));
  await until(() => give);
  there = 'dad';
  const dad = open({ orgId: `club${club}`, uid: 'dad', getIdToken: async () => tokenFor('dad') });
  await dad.session.load();
  assert.equal(mum.view.status, null);
  give(); await saving;
  await until(() => dad.view.status); // nor does the old answer keep the new card down
  assert.deepEqual([s.sent('POST'), dad.state('a'), mum.view.status], [0, 'not_shared', null]);
  mum.session.end(); dad.session.end();
});

live('a late answer is not told once another account was seen, even when the next look fails', async () => {
  const s = server({ a: 'not_shared' });
  const first = open({ timeoutMs: 1000 });
  await first.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const late = first.session.choose('a', 'share', first.shown('a'));
  await until(() => answer);
  first.session.end();
  let token = tokenFor('dad');
  const next = open({ orgId: `club${club}`, getIdToken: async () => token });
  await next.session.load();
  token = null;
  answer(); await late;
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(next.changes, []);
  next.session.end();
});

live('a late answer that another card has read past is looked at again', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const beside = open({ orgId: `club${club}` });
  await beside.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  s.states.a = 'not_shared';
  await beside.session.resumed();
  answer(); await saving;
  assert.deepEqual([o.state('a'), beside.state('a'), o.changes, beside.changes], ['not_shared', 'not_shared', [], []]);
  o.session.end(); beside.session.end();
});

test('a child the club took off after a choice is not said to have none', () => {
  const row = { phase: 'idle', pending: null, declined: false, reopened: false, message: null };
  assert.equal(profileSharingText({ state: 'not_shared', revision: 0 }, row, 'Club A'), 'Not shared. You have not chosen yet.');
  assert.equal(profileSharingText({ state: 'not_shared', revision: 1 }, row, 'Club A'), 'Not shared with Club A.');
});

live('two answers about who is signed in that cross are asked again, and nobody is shown until one stands', async () => {
  const s = server({ a: 'not_shared' });
  const gives = [];
  let answer;
  s.hooks.GET = () => new Promise((r) => { answer = () => r(s.read()); });
  let later = 'dad';
  const o = open({ timeoutMs: 1000, getIdToken: () => (gives.length < 2 ? new Promise((r) => { gives.push(r); }) : Promise.resolve(later && tokenFor(later))) });
  // Another account was here before, so that either of the two is a change.
  s.hooks.GET = null;
  const before = open({ uid: 'aunt', getIdToken: async () => tokenFor('aunt') });
  await before.session.load(); before.session.end();
  s.hooks.GET = () => new Promise((r) => { answer = () => r(s.read()); });
  const first = o.session.load();
  const second = o.session.load();
  gives[0](tokenFor('mum'));
  await until(() => answer);
  gives[1](tokenFor('dad'));
  await second;
  answer(); await first;
  assert.equal(o.view.status, null);
  o.session.end();
  later = null;
});

live('a late answer another tab has read past is looked at again', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const tab = await anotherTab();
  await tab.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  s.states.a = 'not_shared';
  await tab.session.resumed();
  answer(); await saving;
  assert.deepEqual([o.state('a'), o.changes], ['not_shared', []]);
  o.session.end(); tab.session.end();
});

live('a late answer for a card drawn anew is not told against what this page has read', async () => {
  const s = server({ a: 'not_shared' });
  const first = open({ timeoutMs: 1000 });
  await first.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const late = first.session.choose('a', 'share', first.shown('a'));
  await until(() => answer);
  s.states.a = 'not_shared';
  await first.session.resumed();
  first.session.end();
  s.hooks.GET = () => json(500, {});
  const next = open({ orgId: `club${club}` });
  await next.session.load();
  answer(); await late;
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([first.changes, next.changes], [[], []]);
  next.session.end();
});

live('while two answers about who is signed in disagree, nobody\'s children are shown', async () => {
  const s = server({ a: 'not_shared' });
  const aunt = open({ uid: 'aunt', getIdToken: async () => tokenFor('aunt') });
  await aunt.session.load(); aunt.session.end();
  const gives = [];
  const o = open({ timeoutMs: 1000, getIdToken: () => new Promise((r) => { gives.push(r); }) });
  const first = o.session.load();
  const second = o.session.load();
  gives[0](tokenFor('mum'));
  await first;
  assert.ok(o.view.status);
  gives[1](tokenFor('dad'));
  await until(() => gives.length === 3); // asked again, and no answer yet
  assert.equal(o.view.status, null);
  gives[2](tokenFor('mum')); // it was this one after all
  await until(() => gives.length === 4);
  gives[3](tokenFor('mum'));
  await second;
  await until(() => o.view.status);
});

live('an older read of one card does not stand against a newer one of another', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const beside = open({ orgId: `club${club}` });
  await beside.session.load();
  let answer; let old;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  s.hooks.GET = () => new Promise((r) => { const seen = s.read(); old = () => r(seen); });
  const reading = o.session.resumed();
  await until(() => old);
  s.hooks.GET = null;
  s.states.a = 'not_shared';
  await beside.session.resumed();
  old(); await reading;
  answer(); await saving;
  await until(() => o.row('a').phase === 'idle');
  assert.deepEqual([o.state('a'), o.changes, beside.changes], ['not_shared', [], []]);
});

live('a saved choice that could not be read again is still told once it can', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const tab = await anotherTab();
  await tab.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  await tab.session.resumed();
  s.hooks.GET = () => json(500, {});
  answer(); await saving;
  assert.deepEqual([o.row('a').phase, o.changes], ['unknown', []]);
  s.hooks.GET = null;
  await o.session.check('a');
  assert.deepEqual([o.state('a'), o.row('a').phase, o.changes], ['shared', 'idle', [['a', 'shared']]]);
});

live('two answers in one turn: a read for the account that was there is not begun', async () => {
  const s = server({ a: 'not_shared' });
  const aunt = open({ uid: 'aunt', getIdToken: async () => tokenFor('aunt') });
  await aunt.session.load(); aunt.session.end();
  const gives = [];
  const o = open({ timeoutMs: 1000, getIdToken: () => (gives.length < 2 ? new Promise((r) => { gives.push(r); }) : Promise.resolve(tokenFor('dad'))) });
  const reads = s.sent('GET');
  const both = [o.session.load(), o.session.load()];
  gives[0](tokenFor('mum')); gives[1](tokenFor('dad'));
  await Promise.all(both);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([o.view.status, s.sent('GET') - reads], [null, 0]);
});

live('a card no longer on the page does not say who is signed in', async () => {
  server({ a: 'not_shared' });
  let give;
  const mum = open({ timeoutMs: 1000, getIdToken: () => new Promise((r) => { give = () => r(tokenFor('mum')); }) });
  const loading = mum.session.load();
  mum.session.end();
  const dad = open({ uid: 'dad', getIdToken: async () => tokenFor('dad') });
  await dad.session.load();
  give(); await loading;
  assert.ok(dad.view.status);
});

live('a late answer whose number was seen before it came is looked at again', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  await o.session.resumed(); // shared, by this card
  s.states.a = 'not_shared'; // and another tab alone sees this
  answer(); await saving;
  assert.deepEqual([o.state('a'), o.changes.filter(([, state]) => state === 'shared').length], ['not_shared', 0]);
});

live('an old read is known for one when the browser has let go of what it kept', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let old;
  s.hooks.GET = () => new Promise((r) => { const seen = s.read(); old = () => r(seen); });
  const beside = open({ orgId: `club${club}`, timeoutMs: 1000 });
  const loading = beside.session.load();
  await until(() => old);
  s.hooks.GET = null;
  await o.session.choose('a', 'share', o.shown('a'));
  kept.clear();
  old(); await loading;
  assert.equal(beside.row('a').phase, 'unknown');
});

live('a choice waiting for the sign-in is not sent once another card has found nobody signed in', async () => {
  const s = server({ a: 'not_shared' });
  let give;
  let there = tokenFor('mum');
  let hold = false;
  const o = open({ timeoutMs: 1000, getIdToken: () => (hold ? new Promise((r) => { give = () => { hold = false; r(tokenFor('mum')); }; }) : Promise.resolve(there)) });
  await o.session.load();
  hold = true;
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => give);
  there = null;
  const beside = open({ orgId: `club${club}`, getIdToken: async () => there });
  await beside.session.load();
  give(); await saving;
  assert.equal(s.sent('POST'), 0);
});

live('a save another tab had read past is not told by the card drawn in its place until it can be read', async () => {
  const s = server({ a: 'not_shared' });
  const first = open({ timeoutMs: 1000 });
  await first.session.load();
  const tab = await anotherTab();
  await tab.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const late = first.session.choose('a', 'share', first.shown('a'));
  await until(() => answer);
  s.states.a = 'not_shared';
  await tab.session.resumed();
  first.session.end();
  s.hooks.GET = () => json(500, {});
  const next = open({ orgId: `club${club}` });
  await next.session.load();
  answer(); await late;
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(next.changes, []);
});

live('a save looked at again as its card is replaced is told by the next one', async () => {
  const s = server({ a: 'not_shared' });
  const first = open({ timeoutMs: 1000 });
  await first.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = first.session.choose('a', 'share', first.shown('a'));
  await until(() => answer);
  await first.session.resumed();
  let read;
  s.hooks.GET = () => new Promise((r) => { read = () => r(s.read()); });
  answer();
  await until(() => read);
  first.session.end();
  s.hooks.GET = null;
  const next = open({ orgId: `club${club}` });
  await next.session.load();
  read(); await saving;
  await until(() => next.changes.length === 1);
  assert.deepEqual([first.changes, next.changes], [[], [['a', 'shared']]]);
});

live('"Do not share" says nothing of a state another tab has ended meanwhile', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const tab = await anotherTab();
  s.set('a', 'shared');
  await tab.session.load();
  let old;
  s.hooks.GET = () => new Promise((r) => { const seen = s.read(); old = () => r(seen); });
  const declining = o.session.decline('a');
  await until(() => old);
  s.hooks.GET = null;
  await tab.session.choose('a', 'stop', tab.shown('a'));
  old(); await declining;
  assert.deepEqual([o.row('a').phase, o.row('a').message], ['unknown', null]);
});

live('a read on its way as another card finds nobody signed in is not shown', async () => {
  const s = server({ a: 'not_shared' });
  let there = tokenFor('mum');
  const o = open({ timeoutMs: 1000, getIdToken: async () => there });
  let give;
  s.hooks.GET = () => new Promise((r) => { give = () => r(s.read()); });
  const loading = o.session.load();
  await until(() => give);
  there = null;
  const beside = open({ orgId: `club${club}`, getIdToken: async () => there });
  await beside.session.load();
  give(); await loading;
  assert.equal(o.view.status, null);
});

live('a read another tab has overtaken does not settle a save whose answer was lost', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const tab = await anotherTab();
  await tab.session.load();
  s.hooks.POST = (id) => { s.apply(id, 'POST'); return json(500, {}); };
  let old;
  s.hooks.GET = () => new Promise((r) => { const seen = s.read(); old = () => r(seen); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => old);
  s.hooks.GET = null;
  s.states.a = 'not_shared';
  await tab.session.resumed();
  old(); await saving;
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([o.changes, o.state('a')], [[], 'not_shared']);
});

live('what a card still had to tell when it went is told by the next one', async () => {
  const s = server({ a: 'not_shared' });
  const first = open({ timeoutMs: 1000 });
  await first.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = first.session.choose('a', 'share', first.shown('a'));
  await until(() => answer);
  await first.session.resumed();
  s.hooks.GET = () => json(500, {});
  answer(); await saving;
  first.session.end();
  s.hooks.GET = null;
  const next = open({ orgId: `club${club}` });
  await next.session.load();
  assert.deepEqual([first.changes, next.changes], [[], [['a', 'shared']]]);
});

live('a save answered once nobody is signed in is not shown, and is told when the parent is back', async () => {
  const s = server({ a: 'not_shared' });
  let there = tokenFor('mum');
  const o = open({ timeoutMs: 1000, getIdToken: async () => there });
  await o.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  there = null;
  const beside = open({ orgId: `club${club}`, getIdToken: async () => there, onChange: undefined });
  await beside.session.load();
  answer(); await saving;
  assert.deepEqual([o.state('a'), o.row('a').phase, o.changes], ['not_shared', 'unknown', []]);
  there = tokenFor('mum');
  await o.session.resumed();
  assert.deepEqual([o.state('a'), o.changes], ['shared', [['a', 'shared']]]);
});

live('a first read another tab has overtaken is made again', async () => {
  const s = server({ a: 'not_shared' });
  s.set('a', 'shared');
  const o = open({ timeoutMs: 1000 });
  let old;
  s.hooks.GET = () => new Promise((r) => { const seen = s.read(); old = () => r(seen); });
  const loading = o.session.load();
  await until(() => old);
  s.hooks.GET = null;
  s.states.a = 'not_shared';
  await (await anotherTab()).session.load();
  old(); await loading;
  await until(() => o.state('a') === 'not_shared');
});

live('a save answered while no card is there is told by the next one', async () => {
  const s = server({ a: 'not_shared' });
  const first = open({ timeoutMs: 1000 });
  await first.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = first.session.choose('a', 'share', first.shown('a'));
  await until(() => answer);
  first.session.end();
  answer(); await saving;
  const next = open({ orgId: `club${club}` });
  await next.session.load();
  assert.deepEqual(next.changes, [['a', 'shared']]);
});

live('a save handed to a card that goes before it could read is told by the one after', async () => {
  const s = server({ a: 'not_shared' });
  const first = open({ timeoutMs: 1000 });
  await first.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = first.session.choose('a', 'share', first.shown('a'));
  await until(() => answer);
  first.session.end();
  const waiting = [];
  const give = () => waiting.forEach((g) => g());
  s.hooks.GET = () => new Promise((r) => { waiting.push(() => r(s.read())); });
  const second = open({ orgId: `club${club}`, timeoutMs: 1000 });
  void second.session.load();
  answer(); await saving;
  await until(() => waiting.length > 1);
  second.session.end();
  s.hooks.GET = null;
  const third = open({ orgId: `club${club}` });
  await third.session.load();
  give();
  await until(() => third.changes.length === 1);
  assert.deepEqual([first.changes, second.changes, third.changes], [[], [], [['a', 'shared']]]);
});

live('"shared already" is not left standing once it cannot be confirmed', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.set('a', 'shared');
  await o.session.decline('a');
  assert.match(o.row('a').message, /shared already/);
  s.hooks.GET = () => json(500, {});
  await o.session.resumed();
  assert.deepEqual([o.row('a').phase, o.row('a').message], ['unknown', null]);
});

live('a token asked for before the account there was seen again is asked for once more', async () => {
  const s = server({ a: 'not_shared' });
  const dad = open({ uid: 'dad', getIdToken: async () => tokenFor('dad') });
  await dad.session.load();
  let give;
  let asked = 0;
  const mum = open({ timeoutMs: 1000, getIdToken: () => { asked += 1; return asked === 1 ? new Promise((r) => { give = () => r(tokenFor('mum')); }) : Promise.resolve(tokenFor('dad')); } });
  const loading = mum.session.load();
  await dad.session.resumed();
  const reads = s.sent('GET');
  give(); await loading;
  assert.equal(mum.view.status, null);
  assert.ok(s.sent('GET') - reads <= 1); // dad's own card at most
});

live('a read that waited for the sign-in is as new as when it was sent', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  let hold = false;
  let give;
  const o = open({ timeoutMs: 1000, getIdToken: () => (hold ? new Promise((r) => { hold = false; give = () => r(tokenFor('mum')); }) : Promise.resolve(tokenFor('mum'))) });
  await o.session.load();
  hold = true;
  const declining = o.session.decline('a');
  await until(() => give);
  await o.session.resumed();
  delete s.states.a;
  give(); await declining;
  assert.deepEqual(o.view.status.children.map((c) => c.athleteId), ['b']);
});

live('what was still to be told is kept for the parent while somebody else is signed in', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const saving = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  await o.session.resumed();
  s.hooks.GET = () => json(500, {});
  answer(); await saving;
  o.uid = 'dad';
  await o.session.resumed();
  s.hooks.GET = null;
  o.uid = 'mum';
  await o.session.resumed();
  assert.deepEqual([o.state('a'), o.changes], ['shared', [['a', 'shared']]]);
});

live('of two answers that come after their cards are gone, the later choice is the one told', async () => {
  const s = server({ a: 'not_shared' });
  const hold = (method) => { const kept = {}; s.hooks[method] = (id) => new Promise((r) => { const done = s.apply(id, method); kept.answer = () => r(done); }); return kept; };
  const share = hold('POST');
  const first = open({ timeoutMs: 1000 });
  await first.session.load();
  const sharing = first.session.choose('a', 'share', first.shown('a'));
  await until(() => share.answer);
  first.session.end();
  const second = open({ orgId: `club${club}`, timeoutMs: 1000 });
  await second.session.load();
  await second.session.resumed();
  const stop = hold('DELETE');
  const stopping = second.session.choose('a', 'stop', second.shown('a'));
  await until(() => stop.answer);
  second.session.end();
  stop.answer(); await stopping;
  share.answer(); await sharing;
  const third = open({ orgId: `club${club}` });
  await third.session.load();
  assert.deepEqual([third.state('a'), third.changes], ['withdrawn', [['a', 'withdrawn']]]);
});

live('a share that waited too long and was made from another tab meanwhile is not asked for again', async () => {
  const s = server({ a: 'not_shared' });
  let hold = false;
  let give;
  const o = open({ lateMs: 20, timeoutMs: 1000, getIdToken: () => (hold ? new Promise((r) => { hold = false; give = () => r(tokenFor('mum')); }) : Promise.resolve(tokenFor('mum'))) });
  await o.session.load();
  hold = true;
  const sharing = o.session.choose('a', 'share', o.shown('a'));
  await until(() => give);
  s.set('a', 'shared');
  await new Promise((r) => setTimeout(r, 60));
  give(); await sharing;
  assert.deepEqual([s.sent('POST'), o.state('a'), o.row('a').message], [0, 'shared', null]);
});

live('with a card there that cannot read, the later of two late answers is still the one told', async () => {
  const s = server({ a: 'not_shared' });
  const hold = (method) => { const kept = {}; s.hooks[method] = (id) => new Promise((r) => { const done = s.apply(id, method); kept.answer = () => r(done); }); return kept; };
  const share = hold('POST');
  const first = open({ timeoutMs: 1000 });
  await first.session.load();
  const sharing = first.session.choose('a', 'share', first.shown('a'));
  await until(() => share.answer);
  await first.session.resumed(); // sees the share before its answer
  first.session.end();
  const second = open({ orgId: `club${club}`, timeoutMs: 1000 });
  await second.session.load();
  const stop = hold('DELETE');
  const stopping = second.session.choose('a', 'stop', second.shown('a'));
  await until(() => stop.answer);
  await second.session.resumed();
  second.session.end();
  const third = open({ orgId: `club${club}`, timeoutMs: 1000 });
  await third.session.load();
  s.hooks.GET = () => json(500, {});
  stop.answer(); await stopping;
  share.answer(); await sharing;
  await new Promise((r) => setTimeout(r, 20));
  s.hooks.GET = null;
  await third.session.resumed();
  assert.equal(third.state('a'), 'withdrawn');
  assert.deepEqual([...second.changes, ...third.changes].at(-1), ['a', 'withdrawn']);
});

live('a read from before a saved choice does not use up the news of it', async () => {
  const s = server({ a: 'not_shared' });
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const first = open({ timeoutMs: 1000 });
  await first.session.load();
  let old;
  s.hooks.GET = () => new Promise((r) => { const was = s.read(); old = () => r(was); });
  const second = open({ orgId: `club${club}`, timeoutMs: 1000 });
  const loading = second.session.load();
  await until(() => old);
  s.hooks.GET = null;
  const sharing = first.session.choose('a', 'share', first.shown('a'));
  await until(() => answer);
  await first.session.resumed(); // the new number is seen
  first.session.end();
  s.hooks.GET = () => json(500, {});
  answer(); await sharing;
  await new Promise((r) => setTimeout(r, 20));
  old(); await loading;
  s.hooks.GET = null;
  await second.session.resumed();
  assert.deepEqual([second.state('a'), [...first.changes, ...second.changes]], ['shared', [['a', 'shared']]]);
});

live('a child the club takes off under the same number is seen by every card on the page', async () => {
  const s = server({ a: 'shared' });
  const one = open();
  const two = open({ orgId: `club${club}` });
  await one.session.load();
  await two.session.load();
  s.states.a = 'not_shared';
  await one.session.resumed();
  await until(() => two.state('a') === 'not_shared');
});

live('a parent who no longer has the child on their list is not told of a late answer', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const first = open({ timeoutMs: 1000 });
  await first.session.load();
  const sharing = first.session.choose('a', 'share', first.shown('a'));
  await until(() => answer);
  first.session.end();
  delete s.states.a;
  const second = open({ orgId: `club${club}` });
  await second.session.load();
  answer(); await sharing;
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([first.changes, second.changes], [[], []]);
});

live('a saved choice is told to the first card that has someone to tell', async () => {
  const s = server({ a: 'not_shared' });
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const first = open({ timeoutMs: 1000 });
  await first.session.load();
  const sharing = first.session.choose('a', 'share', first.shown('a'));
  await until(() => answer);
  first.session.end();
  answer(); await sharing;
  const quiet = open({ orgId: `club${club}`, onChange: undefined });
  await quiet.session.load();
  quiet.session.end();
  const third = open({ orgId: `club${club}` });
  await third.session.load();
  assert.deepEqual(third.changes, [['a', 'shared']]);
});

live('two reads that crossed and name different children are settled by one more', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let late;
  s.hooks.GET = () => new Promise((r) => { late = () => r(s.read()); });
  const first = o.session.load();
  await until(() => late);
  s.hooks.GET = null;
  await o.session.load();
  delete s.states.a; // before the first read reaches the server
  late(); await first;
  await until(() => o.view.status.children.length === 1);
  assert.deepEqual(o.view.status.children.map((c) => c.athleteId), ['b']);
});

live('a card told that a child was taken off says nothing of the child until it can read', async () => {
  const s = server({ a: 'shared' });
  const one = open();
  const two = open({ orgId: `club${club}`, timeoutMs: 1000 });
  await one.session.load();
  await two.session.load();
  s.states.a = 'not_shared';
  let reads = 0;
  s.hooks.GET = () => { reads += 1; return reads === 1 ? s.read() : json(500, {}); };
  await one.session.resumed();
  await until(() => two.row('a').phase === 'unknown');
  s.hooks.GET = null;
  await two.session.resumed();
  assert.deepEqual([two.state('a'), two.row('a').phase], ['not_shared', 'idle']);
});

live('another card on the page tells of a save the first could not confirm', async () => {
  const s = server({ a: 'not_shared' });
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const first = open({ timeoutMs: 1000, onChange: undefined });
  await first.session.load();
  const sharing = first.session.choose('a', 'share', first.shown('a'));
  await until(() => answer);
  await first.session.resumed();
  s.hooks.GET = () => json(500, {});
  answer(); await sharing;
  s.hooks.GET = null;
  const second = open({ orgId: `club${club}` });
  await second.session.load();
  assert.deepEqual(second.changes, [['a', 'shared']]);
});

live('a child who is no longer theirs is taken off every card, and off one in another tab', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const one = open();
  const two = open({ orgId: `club${club}`, timeoutMs: 1000 });
  await one.session.load();
  await two.session.load();
  delete s.states.a;
  let reads = 0;
  s.hooks.GET = () => { reads += 1; return reads === 1 ? s.read() : json(500, {}); };
  await one.session.resumed();
  await until(() => reads > 1);
  assert.deepEqual(two.view.status.children.map((c) => c.athleteId), ['b']);
});

live('a tab opened later that reads otherwise tells the one already open', async () => {
  const s = server({ a: 'shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  s.states.a = 'not_shared';
  const heard = [];
  const set = globalThis.localStorage.setItem.bind(globalThis.localStorage);
  const real = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = (name, text) => { heard.push(name); return set(name, text); };
  try {
    const tab = await anotherTab();
    await tab.session.load();
  } finally { globalThis.localStorage.setItem = real; }
  assert.equal(heard.filter((n) => n.includes('look:')).length, 1);
  await o.session.heard(heard.find((n) => n.includes('look:')));
  assert.deepEqual([o.state('a'), o.row('a').phase], ['not_shared', 'idle']);
});

live('a first read that another tab has overtaken does not bring back a child who is gone', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open();
  await o.session.load();
  let give;
  s.hooks.GET = () => new Promise((r) => { const was = s.read(); give = () => r(was); });
  const tab = await anotherTab();
  const loading = tab.session.load();
  await until(() => give);
  s.hooks.GET = null;
  delete s.states.a;
  await o.session.resumed();
  give(); await loading;
  assert.deepEqual(tab.view.status.children.map((c) => c.athleteId), ['b']);
  await until(() => s.sent('GET') === 4);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(tab.view.status.children.map((c) => c.athleteId), ['b']);
});

live('after a save here, a child found gone in another tab is taken off here too, with nothing left half done', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  await o.session.choose('a', 'share', o.shown('a'));
  delete s.states.a;
  const names = [];
  const real = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = (name, text) => { names.push(name); return real.call(globalThis.localStorage, name, text); };
  try { const tab = await anotherTab(); await tab.session.load(); } finally { globalThis.localStorage.setItem = real; }
  let answer;
  s.hooks.DELETE = () => new Promise((r) => { answer = () => r(json(500, {})); });
  const stopping = o.session.choose('a', 'stop', o.shown('a'));
  await until(() => answer);
  s.hooks.GET = () => json(500, {});
  await o.session.heard(names.find((n) => n.includes('list:')));
  assert.deepEqual([o.view.status.children.map((c) => c.athleteId), o.row('a')], [['b'], undefined]);
  answer(); await stopping;
  s.hooks.GET = null;
  assert.equal(o.row('a'), undefined);
});

live('two late first reads in other tabs, under a later number: neither brings back a child who is gone', async () => {
  const s = server({ a: 'shared', b: 'not_shared' });
  const o = open();
  await o.session.load();
  s.set('a', 'withdrawn');
  const gives = [];
  s.hooks.GET = () => new Promise((r) => { const was = s.read(); gives.push(() => r(was)); });
  const tabs2 = [await anotherTab(), await anotherTab()];
  const loading = tabs2.map((t) => t.session.load());
  await until(() => gives.length === 2);
  s.hooks.GET = null;
  delete s.states.a;
  await o.session.resumed();
  for (const [i, give] of gives.entries()) { give(); await loading[i]; await new Promise((r) => setTimeout(r, 15)); }
  assert.deepEqual(tabs2.map((t) => t.view.status.children.map((c) => c.athleteId)), [['b'], ['b']]);
});

live('two tabs opened together: the later list stands, though neither knew of the child before', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  let give;
  s.hooks.GET = () => new Promise((r) => { const was = s.read(); give = () => r(was); });
  const o = open();
  const loading = o.session.load();
  await until(() => give);
  s.hooks.GET = null;
  delete s.states.a;
  const tab = await anotherTab();
  await tab.session.load();
  give(); await loading;
  assert.deepEqual(o.view.status.children.map((c) => c.athleteId), ['b']);
});

live('a save answered after another tab saw the child gone is not shown or told', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const sharing = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  delete s.states.a;
  const tab = await anotherTab();
  await tab.session.load();
  answer(); await sharing;
  assert.deepEqual([o.view.status.children.map((c) => c.athleteId), o.changes], [['b'], []]);
});

live('a club that asks no more, and names no child, takes the child off the other cards too', async () => {
  const s = server({ a: 'shared' });
  const o = open(); const other = open({ orgId: `club${club}` });
  await o.session.load(); await other.session.load();
  s.hooks.GET = () => json(200, { enabled: false, children: [] });
  await o.session.resumed();
  await until(() => !other.view.status);
  assert.equal(other.view.status, null);
});

live('a list kept by this page alone gives way to what another tab writes later', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open();
  const real = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => { throw new Error('full'); };
  try { await o.session.load(); } finally { globalThis.localStorage.setItem = real; }
  delete s.states.a;
  const names = [];
  globalThis.localStorage.setItem = (name, text) => { names.push(name); return real.call(globalThis.localStorage, name, text); };
  try { const tab = await anotherTab(); await tab.session.load(); } finally { globalThis.localStorage.setItem = real; }
  s.hooks.GET = () => json(500, {});
  await o.session.heard(names.find((n) => n.includes('list:')), true);
  assert.deepEqual(o.view.status.children.map((c) => c.athleteId), ['b']);
});

live('a save answered to a card that is gone is not told by the next, once another tab saw the child gone', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let answer;
  s.hooks.POST = (id) => new Promise((r) => { const done = s.apply(id, 'POST'); answer = () => r(done); });
  const sharing = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  o.session.end();
  delete s.states.a;
  const tab = await anotherTab();
  await tab.session.load();
  s.hooks.GET = () => json(500, {});
  const next = open({ orgId: `club${club}` });
  await next.session.load();
  answer(); await sharing;
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual([o.changes, next.changes], [[], []]);
});

live('an account whose id is not plain letters is known by its own id', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ uid: 'José' });
  o.uid = 'José';
  await o.session.load();
  assert.equal(o.state('a'), 'not_shared');
  assert.equal(s.sent('GET'), 1);
});

live('a child the server says is not theirs is taken off, though the list cannot be read', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.POST = () => json(404, { error: 'Not found', reason: 'not_found' });
  s.hooks.GET = () => json(500, {});
  await o.session.choose('a', 'share', o.shown('a'));
  assert.deepEqual([o.view.status.children.map((c) => c.athleteId), o.row('a')], [['b'], undefined]);
});

live('one said not to be theirs goes from the other cards too, and an older answer does not bring them back', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open(); const other = open({ orgId: `club${club}` });
  await o.session.load(); await other.session.load();
  s.hooks.POST = () => json(404, { error: 'Not found', reason: 'not_found' });
  let give;
  s.hooks.GET = () => new Promise((r) => { const was = s.read(); give = () => r(was); });
  const looking = o.session.resumed();
  await until(() => give);
  delete s.states.a;
  s.hooks.GET = () => json(500, {});
  await o.session.choose('a', 'share', o.shown('a'));
  give(); await looking;
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual([o, other].map((c) => c.view.status.children.map((x) => x.athleteId)), [['b'], ['b']]);
});

live('one said not to be theirs, to a card that is gone, is taken off the card in its place', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let answer;
  s.hooks.POST = () => new Promise((r) => { answer = () => r(json(404, { error: 'Not found', reason: 'not_found' })); });
  const sharing = o.session.choose('a', 'share', o.shown('a'));
  await until(() => answer);
  o.session.end();
  const next = open({ orgId: `club${club}` });
  await next.session.load();
  s.hooks.GET = () => json(500, {});
  answer(); await sharing;
  assert.deepEqual(next.view.status.children.map((c) => c.athleteId), ['b']);
});

live('what a tab writes of another club asks nothing of this one', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.POST = () => json(500, {}); s.hooks.GET = () => json(500, {});
  await o.session.choose('a', 'share', o.shown('a'));
  s.hooks.GET = null;
  for (const name of [...kept.keys()]) kept.delete(name);
  const names = [];
  const real = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = (name, text) => { names.push(name); return real.call(globalThis.localStorage, name, text); };
  const mine = `club${club}`;
  try { const elsewhere = open(); await elsewhere.session.load(); } finally { globalThis.localStorage.setItem = real; }
  const before = s.sent('GET');
  assert.ok(names.length && names.every((n) => !n.includes(`"${mine}"`)));
  for (const n of names) await o.session.heard(n, true);
  assert.equal(s.sent('GET'), before);
});

live('with no room in the browser, sharing one child does not let an older answer bring back another who is gone', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  let give;
  s.hooks.GET = () => new Promise((r) => { const was = s.read(); give = () => r(was); });
  const late = open({ timeoutMs: 1000 });
  const loading = late.session.load();
  await until(() => give);
  s.hooks.GET = null;
  delete s.states.a;
  const o = open({ orgId: `club${club}` });
  await o.session.load();
  const real = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => { throw new Error('full'); };
  try {
    await o.session.choose('b', 'share', o.shown('b'));
    s.hooks.GET = () => json(500, {});
    give(); await loading;
  } finally { globalThis.localStorage.setItem = real; }
  assert.deepEqual(late.view.status.children.map((c) => c.athleteId), ['b']);
});

live('an answer lost to a card that is gone is looked into by the card in its place', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let cut;
  s.hooks.POST = (id) => new Promise((_, no) => { cut = () => { s.apply(id, 'POST'); no(new Error('cut off')); }; });
  const sharing = o.session.choose('a', 'share', o.shown('a'));
  await until(() => cut);
  o.session.end();
  const next = open({ orgId: `club${club}` });
  await next.session.load();
  cut(); await sharing;
  await until(() => next.view.status.children[0].state === 'shared');
  assert.deepEqual(next.changes, [['a', 'shared']]);
});

live('an answer that the club does not ask, overtaken by one that it does, is asked about again', async () => {
  const s = server({ a: 'not_shared' });
  let give;
  s.hooks.GET = () => new Promise((r) => { give = r; });
  const o = open({ timeoutMs: 1000 });
  const first = o.session.load();
  await until(() => give);
  s.hooks.GET = null;
  const other = open({ orgId: `club${club}` });
  await other.session.load();
  await other.session.resumed();
  assert.ok(other.view.status);
  s.hooks.GET = () => json(200, { enabled: false, children: [] });
  give(json(200, { enabled: false, children: [] })); await first;
  await until(() => !o.view.status && !other.view.status);
});

live('a child two answers differed about stays off through every answer already on its way', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const gives = [];
  const both = s.read();
  s.hooks.GET = () => new Promise((r) => { gives.push(r); });
  const looking = [];
  for (let i = 0; i < 4; i += 1) { looking.push(o.session.load()); await until(() => gives.length > i); }
  s.hooks.GET = () => json(500, {});
  delete s.states.a;
  const one = s.read();
  for (let i = 0; i < 4; i += 1) { gives[i](i === 1 ? one : both); await new Promise((r) => setTimeout(r, 3)); }
  await Promise.all(looking);
  assert.deepEqual(o.view.status.children.map((c) => c.athleteId), ['b']);
});

live('an answer lost to a card that goes while it looks into it is looked into by the next', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  let give;
  s.hooks.GET = () => new Promise((r) => { give = r; });
  const sharing = o.session.choose('a', 'share', o.shown('a'));
  await until(() => give);
  o.session.end();
  s.hooks.GET = null;
  const next = open({ orgId: `club${club}` });
  await next.session.load();
  s.set('a', 'shared');
  give(s.read()); await sharing;
  await until(() => next.changes.length === 1);
  assert.deepEqual(next.changes, [['a', 'shared']]);
});

live('a read begun before the page was left does not settle a stop once a look at coming back has failed', async () => {
  const s = server({ a: 'shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let give;
  s.hooks.GET = () => new Promise((r) => { give = r; });
  s.hooks.POST = () => { throw new Error('cut off'); };
  s.hooks.DELETE = () => { throw new Error('cut off'); };
  const stopping = o.session.choose('a', 'stop', o.shown('a'));
  await until(() => give);
  const old = give;
  s.set('a', 'withdrawn');
  const before = s.read();
  s.hooks.GET = () => json(500, {});
  const back = o.session.resumed();
  await new Promise((r) => setTimeout(r, 5));
  old(before); await stopping; await back;
  assert.equal(o.view.rows.a.phase, 'unknown');
});

live('a first read from before the page was left shows nothing once a look at coming back has failed', async () => {
  const s = server({ a: 'shared', b: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  let give;
  s.hooks.GET = () => new Promise((r) => { give = r; });
  const first = o.session.load();
  await until(() => give);
  const before = s.read();
  s.hooks.GET = () => json(500, {});
  await o.session.resumed();
  delete s.states.a;
  s.hooks.GET = null;
  give(before); await first;
  await until(() => o.view.status);
  assert.deepEqual(o.view.status.children.map((c) => c.athleteId), ['b']);
});

live('a save answered after a look at coming back has failed is not said before a new read', async () => {
  const s = server({ a: 'shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let give;
  s.hooks.DELETE = (id) => { const answer = s.apply(id, 'DELETE'); return new Promise((r) => { give = () => r(answer); }); };
  const stopping = o.session.choose('a', 'stop', o.shown('a'));
  await until(() => give);
  s.set('a', 'shared');
  s.hooks.GET = () => json(500, {});
  await o.session.resumed();
  give(); await stopping;
  assert.equal(o.view.rows.a.phase, 'unknown');
  assert.deepEqual(o.changes, []);
});

live('a first read that comes in just before a look at coming back fails is not taken as known', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  const gives = [];
  s.hooks.GET = () => new Promise((r) => { gives.push(r); });
  const first = o.session.load();
  await until(() => gives.length === 1);
  const before = s.read();
  const back = o.session.resumed();
  await until(() => gives.length === 2);
  gives[0](before); await first;
  gives[1](json(500, {})); await back;
  assert.equal(o.view.rows.a.phase, 'unknown');
});

live('a child first named by a read from before the page was left waits for a new one', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  let give;
  s.hooks.GET = () => new Promise((r) => { give = r; });
  const looking = o.session.load();
  await until(() => give);
  s.set('b', 'not_shared');
  const before = s.read();
  s.hooks.GET = () => json(500, {});
  await o.session.resumed();
  give(before); await looking;
  assert.deepEqual(o.view.status.children.map((c) => c.athleteId), ['a']);
});

live('a child two answers differ about is still told of, so that one with the same name is not shared for them', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const gives = [];
  const old = s.read();
  s.hooks.GET = () => new Promise((r) => { gives.push(r); });
  const one = o.session.load();
  const two = o.session.load();
  await until(() => gives.length === 2);
  s.set('b', 'not_shared');
  const both = s.read();
  s.hooks.GET = () => json(500, {});
  gives[0](both); await one;
  gives[1](old); await two;
  assert.deepEqual([o.view.status.children.map((c) => c.athleteId), o.view.doubted.map((c) => c.athleteId)], [['a'], ['b']]);
  s.hooks.GET = null;
  await o.session.load();
  assert.deepEqual([o.view.status.children.map((c) => c.athleteId), o.view.doubted], [['a', 'b'], []]);
});

live('a request another tab wrote again is not taken for one it saw the end of, though the browser has been cleared since', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  const tab = open({ orgId: `club${club}` });
  await tab.session.load();
  let give;
  s.hooks.POST = () => new Promise((r) => { give = r; });
  const sharing = o.session.choose('a', 'share', o.shown('a'));
  await until(() => give);
  await tab.session.heard();
  const entry = [...kept.keys()].find((k) => k.includes('sent:') && k.includes(`club${club}`));
  assert.ok(entry);
  const { heard } = tab.session;
  kept.delete(entry);
  await heard(entry, true, true);
  await tab.session.load();
  assert.equal(tab.view.rows.a.phase, 'unknown');
  give(s.apply('a', 'POST')); await sharing;
});

test('two with one name cannot be told apart where a birthday is missing from either', async () => {
  const { cannotTell } = await import('../dist/ProfileSharingCard.js');
  const child = (born) => ({ athleteId: 'x', firstName: 'Sam', lastName: 'Lee', state: 'not_shared', revision: 0, ...(born === undefined ? {} : { born }) });
  assert.deepEqual([[undefined, '2015'], ['2015', '2015'], [null, undefined], ['2014', '2015'], [null, '2015']].map(([a, b]) => cannotTell(child(a), child(b))), [true, true, true, false, false]);
  assert.equal(cannotTell(child(), { ...child(), firstName: 'Ann' }), false);
});

live('nobody is shared from a card that has not read a child another card names, until it has', async () => {
  const s = server({ a: 'not_shared' });
  const o = open({ timeoutMs: 1000 });
  await o.session.load();
  const tab = open({ orgId: `club${club}` });
  s.set('b', 'not_shared');
  s.hooks.GET = null;
  const reads = [];
  await tab.session.load();
  s.hooks.GET = () => { reads.push(1); return json(500, {}); };
  await o.session.heard();
  await o.session.heard([...kept.keys()].find((k) => k.includes('list:') && k.includes(`club${club}`)), true, true);
  if (o.view.status.children.length === 1) {
    assert.equal(o.view.rows.a.phase, 'unknown');
    await o.session.choose('a', 'share', o.shown('a'));
    assert.equal(s.sent('POST'), 0);
  }
  s.hooks.GET = null;
  await o.session.resumed();
  assert.deepEqual([o.view.status.children.map((c) => c.athleteId), o.view.rows.a.phase], [['a', 'b'], 'idle']);
});

live('a child named to another card while this one first reads keeps everybody from being shared, until this one has read them', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  let give;
  s.hooks.GET = () => new Promise((r) => { const now = s.read(); give = () => r(now); });
  const loading = o.session.load();
  await until(() => give);
  s.hooks.GET = null;
  s.set('b', 'not_shared');
  const tab = open({ orgId: `club${club}` });
  await tab.session.load();
  s.hooks.GET = () => json(500, {});
  give();
  await loading;
  await until(() => o.view.status);
  assert.deepEqual([o.view.unread, o.view.rows.a.phase], [true, 'unknown']);
  await o.session.choose('a', 'share', o.shown('a'));
  await o.session.check('a'); // which cannot be read either
  await o.session.choose('a', 'share', o.shown('a'));
  assert.deepEqual([s.sent('POST'), o.view.rows.a.phase], [0, 'unknown']);
  s.hooks.GET = null;
  await o.session.check('a');
  assert.deepEqual([o.view.unread, o.view.status.children.length, o.view.rows.a.phase], [false, 2, 'idle']);
});

live('a share still waiting for its token is not sent once another card has named somebody new, read here or not', async () => {
  for (const readable of [true, false]) {
    const s = server({ a: 'not_shared' });
    let go = null;
    let slow = false;
    const o = open({ getIdToken: () => (slow ? new Promise((r) => { go = () => r(tokenFor('mum')); }) : Promise.resolve(tokenFor('mum'))) });
    await o.session.load();
    slow = true;
    const sharing = o.session.choose('a', 'share', o.shown('a'));
    await until(() => go);
    slow = false;
    s.set('b', 'not_shared');
    const tab = open({ orgId: `club${club}` });
    await tab.session.load();
    if (readable) await until(() => o.view.status.children.length === 2); else s.hooks.GET = () => json(500, {});
    go();
    await sharing;
    assert.equal(s.sent('POST'), 0);
    s.hooks.GET = null;
    await o.session.resumed();
    assert.deepEqual([o.view.unread, o.view.rows.a.phase], [false, 'idle']);
    await o.session.choose('a', 'share', o.shown('a'));
    assert.equal(s.sent('POST'), 1);
  }
});

live('a share another tab sent counts by what the browser told of it, though its storage was cleared before this one heard', async () => {
  for (const loaded of [true, false]) {
    const s = server({ a: 'not_shared' });
    const o = open();
    if (loaded) await o.session.load();
    const key = JSON.stringify(['https://api.test', `club${club}`, 'mum', 'a']);
    const p = { id: 'other-tab', choice: 'share', revision: 0, until: Date.now() + 600000 };
    const entry = [...kept.keys()].find((k) => k.includes('list:') && k.includes(`club${club}`))?.replace(/list:.*$/, '') ?? 'proslot.profileSharing.v1:';
    await o.session.heard(`${entry}sent:${key}:other-tab`, true, JSON.stringify(p));
    await o.session.load();
    assert.deepEqual([o.view.rows.a.phase, o.view.rows.a.pending], ['unknown', 'share']);
    await o.session.heard(`${entry}sent:${key}:other-tab`, true, null); // and its end
    await o.session.load();
    assert.equal(o.view.rows.a.phase, 'idle');
    assert.equal(s.sent('POST'), 0);
  }
});

live('a share waiting for its token is not sent once the child has another name on the card', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  let go = null;
  let slow = false;
  const o = open({ getIdToken: () => (slow ? new Promise((r) => { go = () => r(tokenFor('mum')); }) : Promise.resolve(tokenFor('mum'))) });
  await o.session.load();
  slow = true;
  const sharing = o.session.choose('a', 'share', o.shown('a'));
  await until(() => go);
  slow = false;
  const read = s.read;
  s.read = () => ({ ok: true, status: 200, json: async () => { const body = await read().json(); body.children.forEach((c) => { c.lastName = 'Same'; }); return body; } });
  await o.session.load();
  go();
  await sharing;
  assert.equal(s.sent('POST'), 0);
});

live('one taken off by what another card read, and named again, is read again and shown', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  const list = [...kept.keys()].find((k) => k.includes('list:') && k.includes(`club${club}`));
  const was = JSON.parse(kept.get(list));
  s.hooks.GET = () => json(500, {});
  kept.set(list, JSON.stringify({ ...was, ids: [], n: 1 }));
  await o.session.heard(list, true, kept.get(list));
  assert.equal(o.view.status.children.length, 0);
  s.hooks.GET = null;
  kept.set(list, JSON.stringify({ ...was, n: 2 }));
  await o.session.heard(list, true, kept.get(list));
  assert.deepEqual(o.view.status.children.map((c) => c.athleteId), ['a']);
});

live('a share says how the child was named on the card, and a stop does not need to', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  await o.session.choose('a', 'share', { ...o.shown('a'), shownAs: 'named-so' });
  await o.session.choose('a', 'stop', { ...o.shown('a'), shownAs: 'named-so' });
  assert.deepEqual(s.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, JSON.parse(c.init.body).shownAs]), [['POST', 'named-so'], ['DELETE', undefined]]);
});

live('a number another tab was heard to keep still counts once the browser has let go of it', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  let give;
  s.hooks.GET = () => new Promise((r) => { const now = s.read(); give = () => r(now); });
  const loading = o.session.load();
  await until(() => give);
  const key = JSON.stringify(['https://api.test', `club${club}`, 'mum', 'a']);
  await o.session.heard(`proslot.profileSharing.v1:number:${key}:1`, true, JSON.stringify({ revision: 1, until: Date.now() }));
  s.hooks.GET = () => json(500, {});
  give();
  await loading;
  assert.notEqual(o.view.rows?.a?.phase, 'idle');
  s.hooks.GET = null;
  s.set('a', 'shared');
  await o.session.load();
  assert.deepEqual([o.state('a'), o.view.rows.a.phase], ['shared', 'idle']);
});
