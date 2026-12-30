/**
 * The parent's choice about a child's shared profile: nothing shows unless the club asks, the version on the screen is what
 * is sent, nothing is chosen for the parent, and a refusal is shown rather than taken as a yes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchProfileSharing, chooseProfileSharing, fillClubName } from '../dist/ProfileSharingCard.js';

const realFetch = globalThis.fetch;
const withFetch = async (impl, fn) => {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => { calls.push({ url, init }); return impl(url, init); };
  try { return await fn(calls); } finally { globalThis.fetch = realFetch; }
};
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const token = ['test', 'id', 'token'].join('-');
const wording = { version: 'v1', final: false, title: 'Share with {club}?', body: '{club} and {club}', agree: 'Share', decline: 'No', withdraw: 'Stop' };

test('reads the choice for this club with the bearer token and no cache', async () => {
  await withFetch(() => json(200, { enabled: true, wording, children: [{ athleteId: 'a', state: 'not_shared' }] }), async (calls) => {
    const s = await fetchProfileSharing('https://api.test/', token, 'club1');
    assert.equal(s.children.length, 1);
    assert.equal(calls[0].url, 'https://api.test/api/profile-sharing');
    assert.equal(calls[0].init.headers['X-Organization-ID'], 'club1');
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${token}`);
    assert.equal(calls[0].init.cache, 'no-store');
  });
});

test('shows nothing when the club does not ask, on an older API, or when it cannot be read', async () => {
  for (const answer of [() => json(200, { enabled: false, wording, children: [] }), () => json(200, { enabled: true }), () => json(404, {}), () => { throw new Error('offline'); }]) {
    await withFetch(answer, async () => assert.equal(await fetchProfileSharing('https://api.test', token, 'club1'), null));
  }
});

test('sharing sends the version on the screen and nothing about who the parent is; stopping sends no body', async () => {
  await withFetch((url, init) => json(200, { state: init.method === 'POST' ? 'shared' : 'withdrawn' }), async (calls) => {
    assert.equal(await chooseProfileSharing('https://api.test', token, 'club1', 'kid 1', 'v1'), 'shared');
    assert.equal(calls[0].url, 'https://api.test/api/profile-sharing/kid%201');
    assert.deepEqual(JSON.parse(calls[0].init.body), { wordingVersion: 'v1' });
    assert.equal(await chooseProfileSharing('https://api.test', token, 'club1', 'kid 1', null), 'withdrawn');
    assert.equal(calls[1].init.method, 'DELETE');
    assert.equal(calls[1].init.body, undefined);
  });
});

test('a refusal throws the API message, so it is never shown as shared', async () => {
  await withFetch(() => json(409, { error: 'This page is out of date.' }), async () => {
    await assert.rejects(chooseProfileSharing('https://api.test', token, 'club1', 'k', 'old'), /out of date/);
  });
});

test('puts the club name everywhere the text asks for it', () => {
  assert.equal(fillClubName(wording.body, 'A $& B'), 'A $& B and A $& B');
});
