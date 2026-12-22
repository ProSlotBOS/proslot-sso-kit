// The page after the profile gate must not keep the profile the site read before the save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openFresh, signInSurvivesReload } from '../dist/openFresh.js';
import { isCallbackPath, resolveDestination } from '../dist/client.js';

const onCallback = (href) => isCallbackPath({}, href);

const fakeWindow = () => {
  const timers = [];
  const win = {
    reloads: [],
    location: { href: 'https://site.test/auth/callback?code=used', reload() { win.reloads.push(win.location.href); } },
    setTimeout: (fn) => timers.push(fn),
  };
  return { win, tick: () => timers.splice(0).forEach((fn) => fn()), pending: () => timers.length };
};

test('an in-app navigate is followed by one reload, at the new address', () => {
  const { win, pending } = fakeWindow();
  openFresh(() => { win.location.href = 'https://site.test/#/dashboard'; }, onCallback, win);
  assert.deepEqual(win.reloads, ['https://site.test/#/dashboard']);
  assert.equal(pending(), 0);
});

test('a router that moves a moment later is waited for', () => {
  const { win, tick } = fakeWindow();
  openFresh(() => {}, onCallback, win);
  tick();
  assert.deepEqual(win.reloads, []);
  win.location.href = 'https://site.test/dashboard';
  tick(); tick();
  assert.deepEqual(win.reloads, ['https://site.test/dashboard']);
});

test('a router that only tidies the callback address first is not reloaded there', () => {
  const { win, tick } = fakeWindow();
  openFresh(() => { win.location.href = 'https://site.test/auth/callback'; }, onCallback, win);
  tick();
  assert.deepEqual(win.reloads, []);
  win.location.href = 'https://site.test/dashboard';
  tick();
  assert.deepEqual(win.reloads, ['https://site.test/dashboard']);
});

test('a navigate that is itself a page load never reloads the callback with its used code', () => {
  const { win, tick, pending } = fakeWindow();
  openFresh(() => {}, onCallback, win);
  for (let i = 0; i < 100; i += 1) tick();
  assert.deepEqual(win.reloads, []);
  assert.equal(pending(), 0, 'it stops looking');
});

test('the gate uses it only for a site that does not refresh its own profile', () => {
  const src = readFileSync(new URL('../src/SSOCallback.tsx', import.meta.url), 'utf8');
  assert.match(src, /if \(onProfileSaved \|\| !navigate \|\| !signInSurvivesReload\(\)\) go\(profileGate\.destination\);\s+else openFresh\(/);
});

test('a browser that cannot store the sign-in is never reloaded', () => {
  const kept = new Map();
  const works = { setItem: (k, v) => kept.set(k, v), getItem: (k) => kept.get(k) ?? null, removeItem: (k) => kept.delete(k) };
  assert.equal(signInSurvivesReload(() => works), true);
  assert.equal(kept.size, 0, 'the probe leaves nothing behind');
  assert.equal(signInSurvivesReload(() => { throw new Error('SecurityError'); }), false);
  assert.equal(signInSurvivesReload(() => ({ ...works, setItem() { throw new Error('QuotaExceededError'); } })), false);
  assert.equal(signInSurvivesReload(() => null), false);
});

test('the callback page is never the destination, so a used code is not exchanged again', () => {
  const config = { postLoginRoutes: { default: '/dashboard' } };
  const to = (returnTo, c = config) => resolveDestination(c, { role: 'PARENT', isAdmin: false, returnTo });
  for (const back of ['/auth/callback?code=used', '/auth/callback/', '/#/auth/callback?code=used', '/?a=1#/auth/callback', '/auth%2Fcallback?code=used', '/account/../auth/callback?code=used', '/#/x/../auth/callback?code=used']) {
    assert.equal(to(back), '/dashboard', back);
  }
  for (const fine of ['/auth/callback-help', '/register?from=/auth/callback', '/#/teams', '/', '/register?from=%2F%23%2Fauth%2Fcallback', '/register#auth/callback']) assert.equal(to(fine), fine);
  assert.equal(to('/signed-in?code=used', { ...config, callbackPath: '/signed-in' }), '/dashboard');
  const own = { postLoginRoutes: (ctx) => ctx.returnTo ?? '/home' };
  assert.equal(to('/auth/callback?code=used', own), '/home', 'a routes function does not see it either');
  assert.equal(isCallbackPath({}, '/dashboard'), false);
});
