/**
 * Open the next page with nothing carried over in memory.
 *
 * The profile gate saves a name or phone number after the site has already loaded its own copy of the profile. An
 * in-app navigate keeps that copy, so the next screen can ask for the number just given, or open a form with it blank.
 * A site that passes `onProfileSaved` refreshes its copy itself; for every other site the page is loaded again, at the
 * address the site's own router chose (path or hash).
 *
 * The reload waits until the address is no longer the callback page. A site whose `navigate` is itself a page load has
 * not moved yet when it returns, and reloading then would run the callback again with a sign-in code already used.
 */
const CHECK_MS = 50;
const GIVE_UP_MS = 3000;

export function openFresh(
  navigate: () => void,
  onCallbackPage: (href: string) => boolean,
  win: Pick<Window, 'location' | 'setTimeout'> = window,
): void {
  navigate();
  const reloadOnceMoved = (waited: number) => {
    if (!onCallbackPage(win.location.href)) { win.location.reload(); return; }
    if (waited < GIVE_UP_MS) win.setTimeout(() => reloadOnceMoved(waited + CHECK_MS), CHECK_MS);
  };
  reloadOnceMoved(0);
}

/**
 * Whether Firebase could have stored the sign-in. Where the browser refuses localStorage, Firebase keeps the session in
 * memory only and a reload would sign the person out, so the page must be navigated to in-app instead.
 */
export function signInSurvivesReload(storage: () => Storage | null = () => window.localStorage): boolean {
  const key = 'proslot_sso_storage_check';
  try {
    const store = storage();
    if (!store) return false;
    store.setItem(key, '1');
    const kept = store.getItem(key) === '1';
    store.removeItem(key);
    return kept;
  } catch {
    return false;
  }
}
