/**
 * The parent's choice about a child's shared profile: nothing shows unless the club asks, nothing is chosen for the parent,
 * nothing is sent as another account, and nothing is said to be saved that the server did not say.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchProfileSharing, chooseProfileSharing, createProfileSharingSession, uidOfToken } from '../dist/profileSharingSession.js';
import { ProfileSharingCard, profileSharingText } from '../dist/ProfileSharingCard.js';

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const tokenFor = (uid) => [b64({ alg: 'none' }), b64({ user_id: uid, sub: uid }), 'x'].join('.');
const wording = { version: 'v1', textHash: 'h1', final: false, club: 'Club A', title: 'Share with Club A?', body: 'Club A {club}', agree: 'Share', decline: 'Do not share', withdraw: 'Stop' };
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const realFetch = globalThis.fetch;
const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 2)); assert.ok(ok(), 'did not happen'); };

/** A server that holds the states, with a hook per method that may answer or break instead. */
function server(states, hooks = {}) {
  const s = { states: { ...states }, enabled: true, wording, calls: [], hooks };
  s.read = () => json(200, { enabled: s.enabled, wording: s.wording, children: Object.entries(s.states).map(([athleteId, state]) => ({ athleteId, firstName: 'Kid', lastName: athleteId, state, sharedAt: null })) });
  s.apply = (id, method) => { s.states[id] = method === 'POST' ? 'shared' : 'withdrawn'; return json(200, { state: s.states[id] }); };
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const id = method === 'GET' ? null : decodeURIComponent(url.split('/').pop());
    s.calls.push({ method, id, url, init });
    const hook = s.hooks[method];
    if (hook) return hook(id, init);
    return method === 'GET' ? s.read() : s.apply(id, method);
  };
  s.sent = (method) => s.calls.filter((c) => c.method === method).length;
  return s;
}
function open(extra = {}) {
  const o = { view: { status: null, rows: {} }, changes: [], uid: 'mum' };
  o.session = createProfileSharingSession({
    apiUrl: 'https://api.test/', orgId: 'club1', uid: 'mum', getIdToken: async () => tokenFor(o.uid), settleMs: 0, timeoutMs: 60,
    onView: (v) => { o.view = v; }, onChange: (id, state) => o.changes.push([id, state]), ...extra,
  });
  o.state = (id) => o.view.status.children.find((c) => c.athleteId === id).state;
  o.row = (id) => o.view.rows[id];
  return o;
}
const live = (name, fn) => test(name, async () => { try { await fn(); } finally { globalThis.fetch = realFetch; } });

live('reads the choice for this club with the bearer token and no cache; shows the text as it came', async () => {
  const s = server({ a: 'not_shared' });
  const got = await fetchProfileSharing('https://api.test/', tokenFor('mum'), 'club1');
  assert.deepEqual(got.wording, wording);
  const { url, init } = s.calls[0];
  assert.deepEqual([url, init.headers['X-Organization-ID'], init.headers.Authorization, init.cache], ['https://api.test/api/profile-sharing', 'club1', `Bearer ${tokenFor('mum')}`, 'no-store']);
});

live('shows nothing when the club does not ask, on an older API, on an answer that makes no sense, or when it cannot be read', async () => {
  const child = { athleteId: 'a', state: 'not_shared' };
  for (const answer of [json(200, { enabled: false, wording, children: [] }), json(200, { enabled: true }), json(404, {}), json(500, {}),
    json(200, { enabled: true, wording: { ...wording, textHash: undefined }, children: [child] }), json(200, { enabled: true, wording, children: [{ ...child, state: 'maybe' }] })]) {
    globalThis.fetch = async () => answer;
    assert.equal(await fetchProfileSharing('https://api.test', tokenFor('mum'), 'club1'), null);
  }
  globalThis.fetch = async () => { throw new Error('offline'); };
  assert.equal(await fetchProfileSharing('https://api.test', tokenFor('mum'), 'club1'), null);
});

live('a choice sends the version and hash on the screen and nothing about who the parent is', async () => {
  const s = server({ 'kid 1': 'not_shared' });
  assert.deepEqual(await chooseProfileSharing('https://api.test', tokenFor('mum'), 'club1', 'kid 1', 'share', wording), { kind: 'saved', state: 'shared' });
  assert.deepEqual(await chooseProfileSharing('https://api.test', tokenFor('mum'), 'club1', 'kid 1', 'stop', wording), { kind: 'saved', state: 'withdrawn' });
  assert.deepEqual(s.calls.map((c) => [c.method, c.url, JSON.parse(c.init.body)]), ['POST', 'DELETE'].map((m) => [m, 'https://api.test/api/profile-sharing/kid%201', { wordingVersion: 'v1', textHash: 'h1' }]));
});

live('an answer that does not name the state asked for is not a yes', async () => {
  for (const [choice, body] of [['share', {}], ['share', { state: 'withdrawn' }], ['stop', { state: 'shared' }], ['stop', null]]) {
    globalThis.fetch = async () => json(200, body);
    assert.deepEqual(await chooseProfileSharing('https://api.test', tokenFor('mum'), 'club1', 'k', choice, wording), { kind: 'unknown' });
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
  await o.session.choose('a', 'share', wording);
  assert.equal(s.sent('POST'), 0);
  assert.match(o.row('a').message, /could not confirm that you are signed in/);
  assert.equal(o.state('a'), 'not_shared');
  assert.equal(uidOfToken('garbage'), null);
});

live('nothing that arrives after the card is gone is sent, shown or reported', async () => {
  const s = server({ a: 'not_shared' });
  const o = open();
  await o.session.load();
  let answer;
  s.hooks.POST = () => new Promise((r) => { answer = () => r(s.apply('a', 'POST')); });
  const saving = o.session.choose('a', 'share', wording);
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
  const late = p.session.choose('a', 'share', wording);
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
  await o.session.choose('a', 'share', wording);
  assert.deepEqual([o.state('a'), o.row('a').phase, o.changes], ['shared', 'idle', [['a', 'shared']]]);
  await o.session.choose('b', 'share', wording);
  assert.equal(o.row('b').phase, 'unknown');
  assert.match(profileSharingText({ state: o.state('b') }, o.row('b'), 'Club A'), /could not confirm/);
  await o.session.choose('b', 'stop', wording); // not from here: only the same again
  assert.equal(s.sent('DELETE'), 0);
  await o.session.check('b'); // unchanged, and the first request may still be under way
  assert.equal(o.row('b').phase, 'unknown');
  s.states.b = 'shared'; // the first one got there after all
  await o.session.check('b');
  assert.deepEqual([o.state('b'), o.row('b').phase], ['shared', 'idle']);
  assert.deepEqual(o.changes.at(-1), ['b', 'shared']);
});

live('a save that hangs is given up on, and another child can be answered for meanwhile', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open();
  await o.session.load();
  s.hooks.POST = (id) => (id === 'a' ? new Promise(() => {}) : s.apply(id, 'POST'));
  const stuck = o.session.choose('a', 'share', wording);
  await o.session.choose('b', 'share', wording);
  assert.deepEqual([o.state('b'), o.row('a').phase], ['shared', 'saving']);
  await stuck;
  assert.equal(o.row('a').phase, 'unknown');
});

live('after stopping, the next click never shares: that takes a step of its own', async () => {
  const s = server({ a: 'shared' });
  const o = open({ settleMs: 30 });
  await o.session.load();
  await o.session.choose('a', 'stop', wording);
  assert.equal(o.state('a'), 'withdrawn');
  o.session.reopen('a');
  await o.session.choose('a', 'share', wording);
  assert.deepEqual([s.sent('POST'), o.row('a').reopened], [0, false]);
  await new Promise((r) => setTimeout(r, 40));
  o.session.reopen('a');
  assert.equal(o.row('a').reopened, true);
  assert.equal(profileSharingText({ state: 'withdrawn' }, o.row('a'), 'Club A'), 'Sharing with Club A was stopped.');
});

live('"Do not share" is confirmed with the server, and says so when the other parent has shared since', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared', c: 'not_shared' });
  const o = open();
  await o.session.load();
  await o.session.decline('a');
  assert.equal(o.row('a').declined, true);
  s.states.b = 'shared';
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
  await o.session.choose('a', 'share', wording);
  assert.deepEqual([o.state('a'), o.row('a').message, o.view.status.wording.textHash], ['not_shared', 'This page is out of date.', 'h2']);
  s.enabled = false;
  s.hooks.POST = () => json(409, { error: 'No.', reason: 'not_required' });
  await o.session.choose('a', 'share', wording);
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
  await o.session.choose('a', 'share', wording);
  answer();
  await declining;
  assert.deepEqual([o.state('a'), o.row('b').declined], ['shared', true]);
});

live('a lost choice can be repeated, and one that can no longer be carried out settles as not done', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = open({ lateMs: 40 });
  await o.session.load();
  s.hooks.POST = () => { throw new Error('cut off'); };
  await o.session.choose('a', 'share', wording);
  await o.session.choose('b', 'share', wording);
  assert.deepEqual([o.row('a').phase, o.row('a').pending], ['unknown', 'share']);
  s.hooks.POST = undefined;
  await o.session.choose('a', 'share', wording);
  assert.deepEqual([o.state('a'), o.row('a').phase, o.row('a').pending], ['shared', 'idle', null]);
  await new Promise((r) => setTimeout(r, 50));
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
  const saving = o.session.choose('a', 'share', wording);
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
  s.states.a = 'shared';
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
  s.states.a = 'withdrawn';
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
  await o.session.choose('a', 'share', wording);
  assert.deepEqual(JSON.parse(s.calls.find((c) => c.method === 'POST').init.body), { wordingVersion: 'v1', textHash: 'h1' });
});

live('a sign-in that never answers is given up on, and a token that comes late sends nothing', async () => {
  const s = server({ a: 'not_shared' });
  let give; let held = false;
  const o = open({ getIdToken: () => (held ? new Promise((r) => { give = () => r(tokenFor('mum')); }) : Promise.resolve(tokenFor('mum'))) });
  await o.session.load();
  held = true;
  await o.session.choose('a', 'share', wording);
  assert.equal(o.row('a').phase, 'idle');
  assert.match(o.row('a').message, /could not confirm/);
  give();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(s.sent('POST'), 0);
});
