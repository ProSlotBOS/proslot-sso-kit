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
/** A second click of a double click lands on whatever button took the first one's place: it does nothing. */
const SETTLE_MS = 700;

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
    if (!children.every((c: any) => c && typeof c.athleteId === 'string' && c.athleteId && STATES.includes(c.state))) return { kind: 'failed' };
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
  | { kind: 'saved'; state: ProfileSharingState }
  /** The server looked at it and did not do it. `reason` is its own word for why (`wording_changed`, `not_required`, ...). */
  | { kind: 'refused'; reason: string | null; message: string }
  /** Cut off, or an answer that says nothing: it may or may not have been done. */
  | { kind: 'unknown' };

const DONE: Record<ProfileSharingChoice, readonly string[]> = { share: ['shared', 'already_at_club'], stop: ['withdrawn'] };

/** Share one child's profile, or stop sharing it, on the wording that is on the screen. Never throws. */
export async function chooseProfileSharing(
  apiUrl: string, idToken: string, orgId: string, athleteId: string, choice: ProfileSharingChoice,
  wording: Pick<ProfileSharingWording, 'version' | 'textHash'>, timeoutMs = TIMEOUT_MS,
): Promise<ProfileSharingAnswer> {
  try {
    const res = await ask(urlOf(apiUrl, athleteId), {
      method: choice === 'share' ? 'POST' : 'DELETE',
      headers: { ...headersOf(idToken, orgId), 'Content-Type': 'application/json' },
      body: JSON.stringify({ wordingVersion: wording.version, textHash: wording.textHash }),
    }, timeoutMs);
    if (res.ok) return res.body && DONE[choice].includes(res.body.state) ? { kind: 'saved', state: res.body.state } : { kind: 'unknown' };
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
}

const ROW: ProfileSharingRow = { phase: 'idle', declined: false, reopened: false, message: null };
const NOTHING: ProfileSharingView = { status: null, rows: {} };
const SIGNED_OUT = 'You are signed out, or signed in as someone else. Sign in again to continue.';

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
}

export function createProfileSharingSession(options: ProfileSharingSessionOptions) {
  const { apiUrl, orgId, uid, timeoutMs = TIMEOUT_MS, settleMs = SETTLE_MS } = options;
  let over = false;
  let view = NOTHING;
  // Counts what happened to each row, so that a read begun before a choice never overwrites what the choice brought.
  const turns = new Map<string, number>();
  const settledAt = new Map<string, number>();
  let reads = 0;
  let lastRead = 0;

  const show = (next: ProfileSharingView) => { if (over) return; view = next; options.onView(view); };
  const rowOf = (id: string) => view.rows[id] || ROW;
  const setRow = (id: string, change: Partial<ProfileSharingRow>) => show({ ...view, rows: { ...view.rows, [id]: { ...rowOf(id), ...change } } });
  const childOf = (id: string) => view.status?.children.find((c) => c.athleteId === id);
  const setState = (id: string, state: ProfileSharingState) => show({
    ...view, status: view.status && { ...view.status, children: view.status.children.map((c) => (c.athleteId === id ? { ...c, state } : c)) },
  });

  /** A token for the account on the screen and no other: the site may have signed in someone else since it was drawn. */
  const token = async () => {
    try {
      const idToken = await options.getIdToken();
      return idToken && uidOfToken(idToken) === uid ? idToken : null;
    } catch {
      return null;
    }
  };

  /** Read everything again. Rows in the middle of something keep what they have. */
  const refresh = async (owner: string | null = null): Promise<ProfileSharingRead> => {
    const mine = ++reads;
    const before = new Map(turns);
    const idToken = await token();
    if (over || !idToken) return { kind: 'failed' };
    const read = await readProfileSharing(apiUrl, idToken, orgId, timeoutMs);
    if (over || read.kind === 'failed') return read;
    if (mine < lastRead) return read; // a later read has been shown already
    lastRead = mine;
    if (read.kind === 'off') { show(NOTHING); return read; }
    const children = read.status.children.map((c) => {
      const old = childOf(c.athleteId);
      const busy = c.athleteId !== owner && (rowOf(c.athleteId).phase !== 'idle' || before.get(c.athleteId) !== turns.get(c.athleteId));
      return busy && old ? { ...c, state: old.state } : c;
    });
    show({ ...view, status: { ...read.status, children } });
    return read;
  };
  const stateIn = (read: ProfileSharingRead, id: string) => (read.kind === 'ok' ? read.status.children.find((c) => c.athleteId === id)?.state ?? null : null);

  const begin = (id: string) => {
    if (over || !childOf(id) || rowOf(id).phase === 'saving' || Date.now() - (settledAt.get(id) ?? -Infinity) < settleMs) return false;
    turns.set(id, (turns.get(id) || 0) + 1);
    setRow(id, { phase: 'saving', message: null });
    return true;
  };
  const settle = (id: string, change: Partial<ProfileSharingRow>) => {
    if (over) return;
    settledAt.set(id, Date.now());
    setRow(id, { phase: 'idle', ...change });
  };
  const saved = (id: string, state: ProfileSharingState) => {
    if (over) return;
    setState(id, state);
    settle(id, { declined: false, reopened: false, message: null });
    options.onChange?.(id, state);
  };

  return {
    /** The first read. Nothing is shown when it fails. */
    async load() { await refresh(); },

    async choose(id: string, choice: ProfileSharingChoice) {
      const wording = view.status?.wording; // the words on the screen as they pressed
      if (!wording || rowOf(id).phase === 'unknown' || !begin(id)) return;
      const idToken = await token();
      if (over) return;
      if (!idToken) { settle(id, { message: SIGNED_OUT }); return; }
      const answer = await chooseProfileSharing(apiUrl, idToken, orgId, id, choice, wording, timeoutMs);
      if (over) return;
      if (answer.kind === 'saved') { saved(id, answer.state); return; }
      const read = await refresh(id);
      if (over || read.kind === 'off') return;
      const now = stateIn(read, id);
      if (answer.kind === 'refused') { settle(id, { message: answer.message }); return; }
      if (now && DONE[choice].includes(now)) { saved(id, now); return; }
      // Not there yet is not proof that it will not be: the first request may still be under way.
      settle(id, { phase: 'unknown' });
    },

    /** "Do not share" saves nothing, so it is only said once the server confirms that nothing is shared. */
    async decline(id: string) {
      if (rowOf(id).phase === 'unknown' || !begin(id)) return;
      const read = await refresh(id);
      if (over || read.kind === 'off') return;
      const now = stateIn(read, id);
      if (!now) { settle(id, { phase: 'unknown' }); return; }
      settle(id, now === 'shared' ? { declined: false, message: 'This profile is shared already. Stop sharing to end that.' } : { declined: true, reopened: false });
    },

    /** Look again at a row that is not known. */
    async check(id: string) {
      if (!begin(id)) return;
      const was = childOf(id)?.state;
      const read = await refresh(id);
      if (over || read.kind === 'off') return;
      const now = stateIn(read, id);
      if (!now) { settle(id, { phase: 'unknown' }); return; }
      if (now !== was) saved(id, now); else settle(id, {});
    },

    /** The step between "Stopped" and sharing again. */
    reopen(id: string) {
      if (over || rowOf(id).phase !== 'idle' || Date.now() - (settledAt.get(id) ?? -Infinity) < settleMs) return;
      settledAt.set(id, Date.now());
      setRow(id, { reopened: true, message: null });
    },

    /** The account, club or view on the screen is another now: nothing that arrives later is shown or reported. */
    end() { over = true; },
  };
}
