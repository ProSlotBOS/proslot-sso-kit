/**
 * What <ProfileSharingCard /> knows and does, without the screen: one signed-in parent, one club, from the moment the card
 * appears until the account, the club or the view changes. The card throws a session away and starts another then, so nothing
 * read or saved for one account can reach another.
 *
 * What it says is saved is only ever what the server said. A request that was cut off may still have been carried out, so its
 * row says that it is not known, and offers to look again, rather than guess either way.
 */

export type ProfileSharingState = 'shared' | 'not_shared' | 'withdrawn' | 'already_at_club';

/** The server's text for this club, shown exactly as it came: `textHash` goes back with the choice and stands for these words. */
export interface ProfileSharingWording {
  version: string;
  textHash: string;
  /** False while the text is a placeholder; the card then says so, and the server shares nothing on it. */
  final: boolean;
  /** The club as the text names it. */
  club: string;
  title: string;
  body: string;
  agree: string;
  decline: string;
  withdraw: string;
}

export interface ProfileSharingChild {
  athleteId: string;
  firstName: string;
  lastName: string;
  state: ProfileSharingState;
  /** How many choices have been made for this child here. It goes back with a choice: the server carries out none made on an older one. */
  revision: number;
  sharedAt: string | null;
}

export interface ProfileSharingStatus {
  enabled: boolean;
  wording: ProfileSharingWording;
  children: ProfileSharingChild[];
}

const STATES: readonly string[] = ['shared', 'not_shared', 'withdrawn', 'already_at_club'];
const TEXTS = ['version', 'textHash', 'club', 'title', 'body', 'agree', 'decline', 'withdraw'] as const;
const TIMEOUT_MS = 20_000;
/** A second click of a double click lands on whatever button took the first one's place, which is off for this long. */
const SETTLE_MS = 700;
/** How long a request that was cut off may still be carried out: the longest the API works on one. */
const LATE_MS = 10 * 60_000;

const urlOf = (apiUrl: string, athleteId?: string) =>
  `${apiUrl.replace(/\/$/, '')}/api/profile-sharing${athleteId ? `/${encodeURIComponent(athleteId)}` : ''}`;
const headersOf = (idToken: string, orgId: string) => ({ Authorization: `Bearer ${idToken}`, 'X-Organization-ID': orgId });

/** fetch and its body, given up on after `timeoutMs`. Rejects when it is, and when the connection fails. */
async function ask(url: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; ok: boolean; body: any }> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { stop.abort(); reject(new Error('timed out')); }, timeoutMs); });
  try {
    return await Promise.race([late, (async () => {
      const res = await fetch(url, { ...init, cache: 'no-store', signal: stop.signal });
      return { status: res.status, ok: res.ok, body: await res.json().catch(() => null) };
    })()]);
  } finally {
    clearTimeout(timer);
  }
}

export type ProfileSharingRead = { kind: 'ok'; status: ProfileSharingStatus } | { kind: 'off' } | { kind: 'failed' };

/** What the server says now. `off`: this club does not ask (or an API that has no such page). `failed`: it could not be read. */
export async function readProfileSharing(apiUrl: string, idToken: string, orgId: string, timeoutMs = TIMEOUT_MS): Promise<ProfileSharingRead> {
  try {
    const res = await ask(urlOf(apiUrl), { headers: headersOf(idToken, orgId) }, timeoutMs);
    if (res.status === 404) return { kind: 'off' };
    if (!res.ok || !res.body) return { kind: 'failed' };
    const { enabled, wording, children } = res.body;
    if (enabled === false) return { kind: 'off' };
    if (enabled !== true || !wording || !TEXTS.every((k) => typeof wording[k] === 'string' && wording[k]) || !Array.isArray(children)) return { kind: 'failed' };
    if (!children.every((c: any) => c && typeof c.athleteId === 'string' && c.athleteId && STATES.includes(c.state) && Number.isInteger(c.revision))) return { kind: 'failed' };
    return { kind: 'ok', status: { enabled: true, wording, children } };
  } catch {
    return { kind: 'failed' };
  }
}

/** The caller's children and what they chose here. Null when the club does not ask or it cannot be read. */
export async function fetchProfileSharing(apiUrl: string, idToken: string, orgId: string): Promise<ProfileSharingStatus | null> {
  const read = await readProfileSharing(apiUrl, idToken, orgId);
  return read.kind === 'ok' ? read.status : null;
}

export type ProfileSharingChoice = 'share' | 'stop';
export type ProfileSharingAnswer =
  | { kind: 'saved'; state: ProfileSharingState; revision: number }
  /** The server looked at it and did not do it. `reason` is its own word for why (`wording_changed`, `not_required`, ...). */
  | { kind: 'refused'; reason: string | null; message: string }
  /** Cut off, or an answer that says nothing: it may or may not have been done. */
  | { kind: 'unknown' };

const DONE: Record<ProfileSharingChoice, readonly string[]> = { share: ['shared', 'already_at_club'], stop: ['withdrawn'] };

/** What was on the screen as they pressed: the wording, and which choice for the child came last. */
export type ProfileSharingShown = Pick<ProfileSharingWording, 'version' | 'textHash'> & Pick<ProfileSharingChild, 'revision'>;

/** Share one child's profile, or stop sharing it, on what is on the screen. Never throws. */
export async function chooseProfileSharing(
  apiUrl: string, idToken: string, orgId: string, athleteId: string, choice: ProfileSharingChoice,
  shown: ProfileSharingShown, timeoutMs = TIMEOUT_MS,
): Promise<ProfileSharingAnswer> {
  try {
    const res = await ask(urlOf(apiUrl, athleteId), {
      method: choice === 'share' ? 'POST' : 'DELETE',
      headers: { ...headersOf(idToken, orgId), 'Content-Type': 'application/json' },
      body: JSON.stringify({ wordingVersion: shown.version, textHash: shown.textHash, revision: shown.revision }),
    }, timeoutMs);
    if (res.ok) return res.body && DONE[choice].includes(res.body.state) && Number.isInteger(res.body.revision)
      ? { kind: 'saved', state: res.body.state, revision: res.body.revision } : { kind: 'unknown' };
    if (res.status < 400 || res.status >= 500 || res.status === 408) return { kind: 'unknown' };
    return {
      kind: 'refused',
      reason: typeof res.body?.reason === 'string' ? res.body.reason : null,
      message: typeof res.body?.error === 'string' && res.body.error ? res.body.error : 'Your choice was not saved. Please try again.',
    };
  } catch {
    return { kind: 'unknown' };
  }
}

/** The account a Firebase ID token is for, or null. Read, not verified: the server does that. */
export function uidOfToken(idToken: string): string | null {
  try {
    const part = idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { user_id: userId, sub } = JSON.parse(atob(part + '='.repeat((4 - (part.length % 4)) % 4)));
    return userId || sub || null;
  } catch {
    return null;
  }
}

export interface ProfileSharingRow {
  /** `unknown`: the last choice may or may not have been saved. */
  phase: 'idle' | 'saving' | 'unknown';
  /** With `unknown`: what was asked for. Asking for the same again is safe, and settles it. */
  pending: ProfileSharingChoice | null;
  /** They pressed "Do not share", and the server confirmed it is not shared. */
  declined: boolean;
  /** After stopping, sharing again is a separate step: they asked to change their choice. */
  reopened: boolean;
  message: string | null;
}

export interface ProfileSharingView {
  /** Null: show nothing. */
  status: ProfileSharingStatus | null;
  rows: Record<string, ProfileSharingRow>;
  /** Just pressed or settled: no button works yet. What a row says moves the ones below it, and a second click must press none. */
  cooling: boolean;
}

const ROW: ProfileSharingRow = { phase: 'idle', pending: null, declined: false, reopened: false, message: null };
const NOTHING: ProfileSharingView = { status: null, rows: {}, cooling: false };
const SIGNED_OUT = 'We could not confirm that you are signed in to this account. Sign in again to continue.';

/**
 * What every card in this browser has to know of a child, by account, club and child: the choices sent and not answered yet, each
 * its own entry, and the number of the last choice the server has shown. A card taken off the screen and put back, a page reloaded
 * or a second tab must not say that nothing was chosen while a choice may still be carried out, nor go by a read made before one.
 * Ids and numbers only, for as long as a request can still be on its way; this page's own are kept until settled.
 */
interface Pending { id: string; choice: ProfileSharingChoice; revision: number; until: number }
interface Known { sent: Pending[]; revision: number; until: number }
const STORE = 'proslot.profileSharing.v1';
const inPage = new Map<string, Known>();
const store = (): Storage | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };
function kept(): Map<string, Known> {
  const all = new Map<string, Known>();
  try {
    const rows = JSON.parse(store()?.getItem(STORE) || '[]');
    for (const [key, k] of Array.isArray(rows) ? rows : []) {
      if (typeof key !== 'string' || !Number.isInteger(k?.revision) || !Array.isArray(k.sent) || !(k.until > Date.now())) continue;
      const sent = k.sent.filter((p: Pending) => p && typeof p.id === 'string' && (p.choice === 'share' || p.choice === 'stop')
        && Number.isInteger(p.revision) && p.until > Date.now());
      all.set(key, { sent, revision: k.revision, until: k.until });
    }
  } catch { /* nothing kept that can be read */ }
  return all;
}
function knownOf(key: string): Known {
  const here = inPage.get(key);
  const there = kept().get(key);
  const sent = new Map([...(there?.sent ?? []), ...(here?.sent ?? [])].map((p) => [p.id, p]));
  return {
    sent: [...sent.values()].sort((a, b) => a.until - b.until),
    revision: Math.max(here?.revision ?? 0, there?.revision ?? 0), until: Math.max(here?.until ?? 0, there?.until ?? 0),
  };
}
function keep(key: string, known: Known) {
  inPage.set(key, known);
  const all = kept();
  all.set(key, known);
  try { store()?.setItem(STORE, JSON.stringify([...all])); } catch { /* no storage: kept for the page */ }
}
/** When a card's buttons work again after one was pressed or settled, kept for the page so that a card drawn anew keeps to it. */
const coolUntil = new Map<string, number>();

export interface ProfileSharingSessionOptions {
  apiUrl: string;
  orgId: string;
  /** The uid of the account on the screen. */
  uid: string;
  getIdToken: () => Promise<string | null | undefined>;
  onView: (view: ProfileSharingView) => void;
  onChange?: (athleteId: string, state: ProfileSharingState) => void;
  timeoutMs?: number;
  settleMs?: number;
  lateMs?: number;
}

export function createProfileSharingSession(options: ProfileSharingSessionOptions) {
  const { apiUrl, orgId, uid, timeoutMs = TIMEOUT_MS, settleMs = SETTLE_MS, lateMs = LATE_MS } = options;
  let over = false;
  let view = NOTHING;
  // Reads are numbered as they begin. What is known of a child is replaced by a later choice, or by a later look at the same one.
  let reads = 0;
  let lastRead = 0;
  const knownAt = new Map<string, number>();
  // Rows that could not be looked into, and the last read begun by then: only one begun later settles them.
  const unsureSince = new Map<string, number>();

  const show = (next: ProfileSharingView) => { if (over) return; view = next; options.onView(view); };
  const rowOf = (id: string) => view.rows[id] || ROW;
  const setRow = (id: string, change: Partial<ProfileSharingRow>) => show({ ...view, rows: { ...view.rows, [id]: { ...rowOf(id), ...change } } });
  const childOf = (id: string) => view.status?.children.find((c) => c.athleteId === id);
  const keyOf = (id: string) => JSON.stringify([apiUrl, orgId, uid, id]);
  const cardKey = JSON.stringify([apiUrl, orgId, uid]);

  /** A token for the account on the screen and no other: the site may have signed in someone else since it was drawn. */
  const token = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const idToken = await Promise.race([
        options.getIdToken(), new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
      ]);
      return idToken && uidOfToken(idToken) === uid ? idToken : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  /** The server has shown this number for the child: a read with an older one is out of date, in every tab. */
  const noted = (id: string, revision: number) => {
    const known = knownOf(keyOf(id));
    if (revision > known.revision) keep(keyOf(id), { ...known, revision, until: Date.now() + lateMs });
  };

  /**
   * The last choice for this child still unanswered. One is settled once there has been a choice after it was made (its own, or a
   * later one: the server then refuses it), and once a read that began after its time was up does not show it (`readAt`; null: no
   * such read). `already_at_club` is reached with no new number.
   */
  const stillPending = (child: ProfileSharingChild, readAt: number | null): Pending | null => {
    const key = keyOf(child.athleteId);
    const known = knownOf(key);
    const open = known.sent.filter((p) => !(child.revision > p.revision || (child.revision === p.revision && DONE[p.choice].includes(child.state))
      || (readAt !== null && readAt > p.until)));
    if (open.length === known.sent.length) return open[open.length - 1] ?? null;
    keep(key, { ...known, sent: open });
    if (!over && known.sent.some((p) => !open.includes(p) && DONE[p.choice].includes(child.state))) options.onChange?.(child.athleteId, child.state);
    return open[open.length - 1] ?? null;
  };

  const outOfDate = (child: ProfileSharingChild) => child.revision < knownOf(keyOf(child.athleteId)).revision || unsureSince.has(child.athleteId);

  const isCooling = () => (coolUntil.get(cardKey) ?? 0) > Date.now();
  const warm = () => {
    setTimeout(() => {
      if (over) return;
      if (isCooling()) warm(); else if (view.cooling) show({ ...view, cooling: false });
    }, Math.max(1, (coolUntil.get(cardKey) ?? 0) - Date.now()));
  };
  /** From now, for this card and any drawn in its place. */
  const cool = () => {
    if (settleMs <= 0) return;
    coolUntil.set(cardKey, Date.now() + settleMs);
    if (!over) { view = { ...view, cooling: true }; warm(); }
  };

  /** Read everything again. True when it could be read and there is still a card to show. */
  const refresh = async (): Promise<boolean> => {
    const mine = ++reads;
    const idToken = await token();
    if (over || !idToken) return false;
    const begun = Date.now();
    const read = await readProfileSharing(apiUrl, idToken, orgId, timeoutMs);
    if (over || read.kind === 'failed') return false;
    const newest = mine > lastRead;
    if (read.kind === 'off') {
      if (newest) { lastRead = mine; show(NOTHING); }
      return false;
    }
    if (!newest && !view.status) return false; // the card went away since
    const merged = read.status.children.map((c) => {
      const old = childOf(c.athleteId);
      const later = !old || c.revision > old.revision || (c.revision === old.revision && mine > (knownAt.get(c.athleteId) ?? 0));
      if (later) knownAt.set(c.athleteId, mine);
      return later ? c : old;
    });
    // A read that a later one has overtaken still counts for what it says of each child, not for the list or the wording.
    const byId = new Map(merged.map((c) => [c.athleteId, c]));
    const status = newest ? { ...read.status, children: merged }
      : { ...view.status!, children: view.status!.children.map((c) => byId.get(c.athleteId) || c) };
    if (newest) lastRead = mine;
    // Only of the children there now: one who is gone and comes back starts again, whatever was being saved for them.
    const rows: Record<string, ProfileSharingRow> = {};
    for (const c of status.children) {
      const row = rowOf(c.athleteId);
      if (byId.has(c.athleteId)) noted(c.athleteId, c.revision);
      if (byId.has(c.athleteId) && mine > (unsureSince.get(c.athleteId) ?? Infinity)) unsureSince.delete(c.athleteId);
      if (row.phase === 'saving') { rows[c.athleteId] = row; continue; } // its own request settles it
      const old = childOf(c.athleteId);
      const sent = stillPending(c, byId.has(c.athleteId) ? begun : null);
      // Changed from elsewhere: what the row said about the state it had is over.
      rows[c.athleteId] = { ...(old && old.state !== c.state ? ROW : row), phase: sent || outOfDate(c) ? 'unknown' : 'idle', pending: sent?.choice ?? null };
    }
    if (isCooling() && !view.cooling) warm();
    show({ status, rows, cooling: isCooling() });
    return Boolean(view.status);
  };

  const begin = (id: string) => {
    const row = rowOf(id);
    if (over || !childOf(id) || row.phase === 'saving' || isCooling()) return false;
    cool();
    setRow(id, { phase: 'saving', message: null });
    return true;
  };
  /** The end of what `begin` began. `readAt`: when the last good read of the child began, or null when there was none. */
  const settle = (id: string, readAt: number | null, change: Partial<ProfileSharingRow> = {}) => {
    const child = childOf(id);
    if (over || !child) return;
    if (change.phase === 'unknown') unsureSince.set(id, reads);
    const sent = stillPending(child, readAt);
    cool();
    setRow(id, { ...change, phase: sent || outOfDate(child) ? 'unknown' : 'idle', pending: sent?.choice ?? null, ...(change.phase && !sent ? { phase: change.phase } : {}) });
  };

  return {
    /** The first read. Nothing is shown when it fails. */
    async load() { await refresh(); },

    /** `shown`: what the button they pressed was drawn with. It may have changed since, and the server then says so. */
    async choose(id: string, choice: ProfileSharingChoice, shown: ProfileSharingShown): Promise<void> {
      const { phase, pending } = rowOf(id);
      if ((phase === 'unknown' && pending !== choice) || !begin(id)) return;
      const idToken = await token();
      if (over) return;
      if (!idToken) { settle(id, null, { message: SIGNED_OUT }); return; }
      const key = keyOf(id);
      const mine: Pending = { id: `${Date.now()}-${Math.random()}`, choice, revision: shown.revision, until: Date.now() + lateMs };
      const before = knownOf(key);
      keep(key, { ...before, sent: [...before.sent, mine], until: mine.until });
      const answer = await chooseProfileSharing(apiUrl, idToken, orgId, id, choice, shown, timeoutMs);
      // Answered, whether or not there is still a card to say so. An answer is to this request only, not to another before or since.
      if (answer.kind !== 'unknown') {
        const after = knownOf(key);
        keep(key, { ...after, sent: after.sent.filter((p) => p.id !== mine.id) });
      }
      if (answer.kind === 'saved') noted(id, answer.revision);
      cool();
      if (over) return;
      const old = childOf(id);
      if (answer.kind === 'saved' && old) {
        const latest = answer.revision >= old.revision; // else somebody has chosen again since, and that is on the screen
        if (latest) {
          unsureSince.delete(id);
          knownAt.set(id, ++reads); // over any read that began before this
          show({ ...view, status: { ...view.status!, children: view.status!.children.map((c) => (c.athleteId === id ? { ...c, state: answer.state, revision: answer.revision } : c)) } });
        }
        settle(id, null, { declined: false, reopened: false, message: null });
        if (latest) options.onChange?.(id, answer.state);
        return;
      }
      const readAt = Date.now();
      const ok = await refresh();
      const now = childOf(id)?.state;
      if (ok && now && DONE[choice].includes(now)) { settle(id, readAt, { declined: false, reopened: false, message: null }); return; }
      settle(id, ok ? readAt : null, { message: answer.kind === 'refused' ? answer.message : null, ...(ok ? {} : { phase: 'unknown' as const }) });
    },

    /** "Do not share" saves nothing, so it is only said once the server confirms that nothing is shared. */
    async decline(id: string) {
      if (rowOf(id).phase === 'unknown' || !begin(id)) return;
      const readAt = Date.now();
      if (!(await refresh())) { settle(id, null, { phase: 'unknown' }); return; }
      const now = childOf(id)?.state;
      if (now === 'shared') settle(id, readAt, { declined: false, reopened: false, message: 'This profile is shared already. Stop sharing to end that.' });
      else settle(id, readAt, { declined: now !== 'already_at_club', reopened: false });
    },

    /** Look again at a row that is not known. */
    async check(id: string) {
      if (!begin(id)) return;
      const readAt = Date.now();
      if (await refresh()) settle(id, readAt); else settle(id, null, { phase: 'unknown' });
    },

    /** The step between "Stopped" and sharing again. */
    reopen(id: string) {
      const row = rowOf(id);
      if (over || row.phase !== 'idle' || isCooling()) return;
      cool();
      setRow(id, { reopened: true, message: null });
    },

    /** The account, club or view on the screen is another now: nothing that arrives later is shown or reported. */
    end() { over = true; },
  };
}
