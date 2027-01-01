/**
 * The parent's choice about a child's shared profile: nothing shows unless the club asks, nothing is chosen for the parent,
 * nothing is sent as another account, and nothing is said to be saved that the server did not say.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchProfileSharing, chooseProfileSharing, createProfileSharingSession, uidOfToken, ROW } from '../dist/profileSharingSession.js';
import { ProfileSharingCard, profileSharingText } from '../dist/ProfileSharingCard.js';

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const tokenFor = (uid) => [b64({ alg: 'none' }), b64({ user_id: uid, sub: uid }), 'x'].join('.');
const wording = { version: 'v1', textHash: 'h1', final: false, club: 'Club A', title: 'Share with Club A?', body: 'Club A {club}', agree: 'Share', decline: 'Do not share', withdraw: 'Stop' };
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const realFetch = globalThis.fetch;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const API = 'https://api.test';

/** A server that holds the states as the API does, with a hook per method that may answer or break instead. */
function server(states, hooks = {}) {
  const s = { states: { ...states }, rev: {}, enabled: true, wording, calls: [], hooks };
  s.read = () => json(200, { now: Date.now(), enabled: s.enabled, wording: s.wording, children: Object.entries(s.states).map(([athleteId, state]) => ({ athleteId, firstName: 'Kid', lastName: athleteId, state, revision: s.rev[athleteId] || 0, shownAs: `as-${athleteId}`, sharedAt: null })) });
  s.set = (id, state) => { s.states[id] = state; s.rev[id] = (s.rev[id] || 0) + 1; };
  s.apply = (id, method, body) => {
    if (body.revision !== (s.rev[id] || 0)) return json(409, { error: 'This choice has changed.', reason: 'choice_changed' });
    s.set(id, method === 'POST' ? 'shared' : 'withdrawn');
    return json(200, { state: s.states[id], revision: s.rev[id] });
  };
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const id = method === 'GET' ? null : decodeURIComponent(url.split('/').pop());
    const body = init.body ? JSON.parse(init.body) : null;
    s.calls.push({ method, id, url, init, body });
    if (s.hooks[method]) return s.hooks[method](id, body, init);
    return method === 'GET' ? s.read() : s.apply(id, method, body);
  };
  s.sent = (method) => s.calls.filter((c) => c.method === method).length;
  return s;
}
async function open(extra = {}) {
  const o = { view: null, changes: [], uid: 'mum' };
  o.session = createProfileSharingSession({
    apiUrl: `${API}/`, orgId: 'club1', uid: 'mum', getIdToken: async () => tokenFor(o.uid), settleMs: 0, timeoutMs: 60, graceMs: 40,
    onView: (v) => { o.view = v; }, onChange: (id, state) => o.changes.push([id, state]), ...extra,
  });
  o.child = (id) => o.view.status.children.find((c) => c.athleteId === id);
  o.row = (id) => o.view.rows[id] || ROW;
  o.press = (id, choice) => o.session.choose(id, choice, { ...o.view.status.wording, revision: o.child(id).revision, shownAs: o.child(id).shownAs });
  await o.session.load();
  return o;
}
const live = (name, fn) => test(name, async () => { try { await fn(); } finally { globalThis.fetch = realFetch; } });

live('reads the choice for this club with the bearer token and no cache; shows the text as it came', async () => {
  const s = server({ a: 'not_shared' });
  const got = await fetchProfileSharing(`${API}/`, tokenFor('mum'), 'club1');
  assert.deepEqual(got.wording, wording);
  const { url, init } = s.calls[0];
  assert.deepEqual([url, init.headers['X-Organization-ID'], init.headers.Authorization, init.cache], [`${API}/api/profile-sharing`, 'club1', `Bearer ${tokenFor('mum')}`, 'no-store']);
});

live('shows nothing when the club does not ask, on an older API, on an answer that makes no sense, or when it cannot be read', async () => {
  const child = { athleteId: 'a', state: 'not_shared', revision: 0 };
  for (const answer of [json(200, { enabled: false, wording, children: [] }), json(200, { enabled: true }), json(404, {}), json(500, {}),
    json(200, { enabled: true, wording: { ...wording, textHash: undefined }, children: [child] }), json(200, { enabled: true, wording, children: [{ ...child, state: 'maybe' }] }), json(200, { enabled: true, wording, children: [{ ...child, revision: undefined }] })]) {
    globalThis.fetch = async () => answer;
    assert.equal(await fetchProfileSharing(API, tokenFor('mum'), 'club1'), null);
  }
  globalThis.fetch = async () => { throw new Error('offline'); };
  assert.equal(await fetchProfileSharing(API, tokenFor('mum'), 'club1'), null);
});

live('an answer that does not name the state asked for is not a yes', async () => {
  for (const [choice, body] of [['share', {}], ['share', { state: 'withdrawn' }], ['stop', { state: 'shared', revision: 1 }], ['stop', null], ['share', { state: 'shared' }]]) {
    globalThis.fetch = async () => json(200, body);
    assert.deepEqual(await chooseProfileSharing(API, tokenFor('mum'), 'club1', 'k', choice, { ...wording, revision: 0 }), { kind: 'unknown' });
  }
});

test('the card is nothing in the very render that signs out or starts a staff view, and another card for another account or club', () => {
  const props = { apiUrl: API, orgId: 'club1', userKey: 'mum', getIdToken: async () => null };
  assert.equal(ProfileSharingCard({ ...props, skip: true }), null);
  assert.equal(ProfileSharingCard({ ...props, userKey: null }), null);
  const keys = [props, { ...props, userKey: 'dad' }, { ...props, orgId: 'club2' }].map((p) => ProfileSharingCard(p).key);
  assert.equal(new Set(keys).size, 3);
});

live('opening the card sends no choice, and neither does "Do not share"', async () => {
  const s = server({ a: 'not_shared' });
  const o = await open();
  await o.session.decline('a');
  assert.equal(o.row('a').declined, true);
  assert.equal(profileSharingText(o.child('a'), o.row('a'), 'Club A'), 'Not shared with Club A.');
  await o.session.reopen('a');
  assert.deepEqual([o.row('a').declined, o.row('a').reopened], [false, true]);
  assert.deepEqual(s.calls.map((c) => c.method), ['GET']);
});

live('share, then stop: each goes with what was on the screen and a time it must be done by, and is read back', async () => {
  const s = server({ 'kid 1': 'not_shared', b: 'not_shared' });
  const o = await open();
  await o.press('kid 1', 'share');
  assert.equal(o.child('kid 1').state, 'shared');
  await o.press('kid 1', 'stop');
  assert.equal(o.child('kid 1').state, 'withdrawn');
  assert.equal(o.child('b').state, 'not_shared');
  assert.deepEqual(s.calls.map((c) => c.method), ['GET', 'POST', 'GET', 'DELETE', 'GET']);
  const [post, del] = [s.calls[1], s.calls[3]];
  const { before, ...rest } = post.body;
  assert.ok(Math.abs(before - Date.now()) < 1000);
  assert.deepEqual([post.url, rest], [`${API}/api/profile-sharing/kid%201`, { wordingVersion: 'v1', textHash: 'h1', revision: 0, shownAs: 'as-kid 1' }]);
  assert.deepEqual(del.body, { wordingVersion: 'v1', textHash: 'h1', revision: 1 });
  assert.deepEqual(o.changes, [['kid 1', 'shared'], ['kid 1', 'withdrawn']]);
});

live('one thing at a time: a second press while the first is under way, for any child, sends nothing', async () => {
  const s = server({ a: 'not_shared', b: 'not_shared' });
  const o = await open({ settleMs: 30 });
  const first = o.press('a', 'share');
  assert.deepEqual([o.view.busy, o.view.saving], [true, 'a']);
  await o.press('a', 'share');
  await o.press('b', 'share');
  await first;
  assert.deepEqual([s.sent('POST'), s.sent('DELETE'), o.view.busy], [1, 0, false]);
});

live('the second click of a double click presses nothing, whatever button is there by then', async () => {
  const s = server({ a: 'not_shared' });
  const o = await open({ settleMs: 60 });
  const first = o.press('a', 'share');
  while (o.child('a').state !== 'shared') await wait(1);
  await o.press('a', 'stop');
  await first;
  assert.deepEqual([s.sent('DELETE'), o.child('a').state], [0, 'shared']);
});

live('nothing is read or sent when the site has signed in someone else, or nobody, since the card was drawn', async () => {
  const s = server({ a: 'not_shared' });
  const o = await open();
  for (const uid of ['dad', null]) {
    o.uid = uid;
    await o.press('a', 'share');
    assert.match(o.row('a').message, /could not confirm that you are signed in/);
    await o.session.load();
  }
  assert.deepEqual(s.calls.map((c) => c.method), ['GET']);
});

live('nothing of an ended card is sent or shown', async () => {
  const s = server({ a: 'not_shared' });
  const o = await open();
  const was = o.view;
  o.session.end();
  await o.session.choose('a', 'share', { ...wording, revision: 0 });
  await o.session.load();
  assert.deepEqual([s.calls.length, o.view], [1, was]);
  let give;
  const late = await open({ getIdToken: () => new Promise((r) => { give = () => r(tokenFor('mum')); setTimeout(give, 1); }) });
  const pressed = late.press('a', 'share');
  late.session.end();
  await pressed;
  assert.equal(s.sent('POST'), 0);
});

live('a refusal is shown in the server\'s words, over what the server says now', async () => {
  const s = server({ a: 'not_shared' });
  const o = await open();
  s.set('a', 'shared'); s.set('a', 'withdrawn'); // the other parent, meanwhile
  await o.press('a', 'share');
  assert.deepEqual([o.child('a').state, o.child('a').revision, o.row('a').message, o.row('a').unsure], ['withdrawn', 2, 'This choice has changed.', null]);
  s.wording = { ...wording, version: 'v2', textHash: 'h2' };
  s.hooks.POST = () => json(409, { error: 'This page is out of date.', reason: 'wording_changed' });
  await o.press('a', 'share');
  assert.equal(o.view.status.wording.version, 'v2');
  assert.equal(o.row('a').message, 'This page is out of date.');
});

live('cut off but carried out: the read after it says so', async () => {
  const s = server({ a: 'not_shared' });
  s.hooks.POST = (id, body) => { s.apply(id, 'POST', body); throw new Error('connection lost'); };
  const o = await open();
  await o.press('a', 'share');
  assert.deepEqual([o.child('a').state, o.row('a').unsure], ['shared', null]);
  assert.deepEqual(o.changes, [['a', 'shared']]);
});

live('cut off with nothing to show for it: not said to be saved or refused until it can no longer happen', async () => {
  const s = server({ a: 'not_shared' }, { POST: () => { throw new Error('connection lost'); } });
  const o = await open();
  await o.press('a', 'share');
  assert.equal(o.row('a').unsure, 'share');
  assert.match(profileSharingText(o.child('a'), o.row('a'), 'Club A'), /could not confirm/);
  await o.session.check('a');
  assert.equal(o.row('a').unsure, 'share');
  await wait(110);
  await o.session.check('a');
  assert.deepEqual([o.row('a').unsure, o.row('a').message], [null, 'Your last choice was not saved.']);
  // And one carried out late is what the next look shows.
  s.hooks.POST = (id, body) => { setTimeout(() => s.apply(id, 'POST', body), 10); return new Promise(() => {}); };
  await o.press('a', 'share');
  assert.deepEqual([o.child('a').state, o.row('a').unsure], ['shared', null]);
});

live('a stop that was cut off is not said to have failed, and a site that never gives a token does not lock the card', async () => {
  const s = server({ a: 'not_shared' });
  let give = async () => tokenFor('mum');
  const o = await open({ getIdToken: () => give() });
  await o.press('a', 'share');
  s.hooks.DELETE = () => { throw new Error('connection lost'); };
  await o.press('a', 'stop');
  assert.match(o.row('a').message, /could not confirm that sharing was stopped/);
  delete s.hooks.DELETE;
  give = () => new Promise(() => {});
  await o.press('a', 'stop');
  assert.deepEqual([o.view.busy, s.sent('DELETE')], [false, 1]);
  give = async () => tokenFor('mum');
  await o.press('a', 'stop');
  assert.equal(o.child('a').state, 'withdrawn');
});

live('a check that fails leaves what was known, and says so', async () => {
  const s = server({ a: 'not_shared' }, { POST: () => json(503, {}) });
  const o = await open();
  s.hooks.GET = () => json(500, {});
  await o.press('a', 'share');
  await o.session.check('a');
  assert.deepEqual([o.row('a').unsure, o.child('a').state], ['share', 'not_shared']);
  assert.match(o.row('a').message, /could not check/);
});

live('saved, and the read after it fails: the server\'s own answer stands', async () => {
  const s = server({ a: 'not_shared' });
  const o = await open();
  s.hooks.GET = () => json(500, {});
  await o.press('a', 'share');
  assert.deepEqual([o.child('a').state, o.child('a').revision, o.changes], ['shared', 1, [['a', 'shared']]]);
});

live('a read begun before a choice does not put the old state back', async () => {
  const s = server({ a: 'not_shared' });
  const o = await open();
  const old = s.read();
  let answer;
  s.hooks.GET = () => new Promise((r) => { answer = () => r(old); });
  const looking = o.session.load();
  while (!answer) await wait(1);
  delete s.hooks.GET;
  await o.press('a', 'share');
  answer();
  await looking;
  assert.equal(o.child('a').state, 'shared');
});

live('looking again shows what the other parent did since, and that the club stopped asking', async () => {
  const s = server({ a: 'not_shared' });
  const o = await open();
  await o.session.decline('a');
  s.set('a', 'shared');
  await o.session.load();
  assert.deepEqual([o.child('a').state, o.row('a').declined, o.changes], ['shared', false, [['a', 'shared']]]);
  s.enabled = false;
  await o.session.load();
  assert.equal(o.view.status, null);
});

test('what a row says, and never that something is shared which is not', () => {
  const say = (state, revision = 0, row = {}) => profileSharingText({ state, revision }, { ...ROW, ...row }, 'Club A');
  assert.equal(say('not_shared'), 'Not shared. You have not chosen yet.');
  assert.equal(say('not_shared', 2), 'Not shared with Club A.');
  assert.equal(say('shared', 1), 'Shared with Club A.');
  assert.equal(say('withdrawn', 2), 'Sharing with Club A was stopped.');
  assert.match(say('already_at_club'), /already has this profile/);
  for (const unsure of ['share', 'stop']) assert.doesNotMatch(say('shared', 1, { unsure }), /^Shared/);
});

test('reads whose a token is', () => {
  assert.equal(uidOfToken(tokenFor('mum')), 'mum');
  for (const bad of ['', 'x', 'a.b.c']) assert.equal(uidOfToken(bad), null);
});
