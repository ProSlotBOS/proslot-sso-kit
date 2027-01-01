/**
 * What <ProfileSharingCard /> knows and does, without the screen: one signed-in parent, one club. Another account or club is
 * another session.
 *
 * It is kept simple because the server guards the choice itself: every choice goes back with the wording shown, the number of the
 * last choice (`revision`) and how the child was named, and one that no longer matches is refused. So one thing happens at a
 * time, every choice is followed by a fresh read, and what the card says is only ever what the server said. A request that was
 * cut off may still have been carried out: its row says that it is not known and offers to look again.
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
  /** Only where two of their children have the same name: YYYY-MM-DD, or null where the record has no birthday. */
  born?: string | null;
  state: ProfileSharingState;
  /** How many choices have been made for this child here. It goes back with a choice: the server carries out none made on an older one. */
  revision: number;
  /** Stands for how the child is named here. Goes back with a share: named otherwise since, nothing is shared. */
  shownAs?: string;
  sharedAt: string | null;
}

export interface ProfileSharingStatus {
  enabled: boolean;
  wording: ProfileSharingWording;
  children: ProfileSharingChild[];
  /** The server's own time as it began to look, in ms: this answer is at least that new. */
  now?: number;
}

const STATES: readonly string[] = ['shared', 'not_shared', 'withdrawn', 'already_at_club'];
const TEXTS = ['version', 'textHash', 'club', 'title', 'body', 'agree', 'decline', 'withdraw'] as const;
const TIMEOUT_MS = 20_000;
/** A second click of a double click lands on whatever button took the first one's place, so none works for this long. */
const SETTLE_MS = 700;
/** After a share's time is up (`before`), how long one that had just begun on the server may still take. */
const GRACE_MS = 10_000;

const urlOf = (apiUrl: string, athleteId?: string) =>
  `${apiUrl.replace(/\/+$/, '')}/api/profile-sharing${athleteId ? `/${encodeURIComponent(athleteId)}` : ''}`;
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
    return { kind: 'ok', status: { enabled: true, wording, children, ...(Number.isFinite(res.body.now) ? { now: res.body.now } : {}) } };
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

/** What was on the screen as they pressed: the wording, which choice for the child came last, and how the child was named. */
export type ProfileSharingShown = Pick<ProfileSharingWording, 'version' | 'textHash'> & Pick<ProfileSharingChild, 'revision' | 'shownAs'>;

/** Share one child's profile, or stop sharing it, on what is on the screen. Never throws. */
export async function chooseProfileSharing(
  apiUrl: string, idToken: string, orgId: string, athleteId: string, choice: ProfileSharingChoice,
  shown: ProfileSharingShown, timeoutMs = TIMEOUT_MS, before: number | null = null,
): Promise<ProfileSharingAnswer> {
  try {
    const res = await ask(urlOf(apiUrl, athleteId), {
      method: choice === 'share' ? 'POST' : 'DELETE',
      headers: { ...headersOf(idToken, orgId), 'Content-Type': 'application/json' },
      body: JSON.stringify({ wordingVersion: shown.version, textHash: shown.textHash, revision: shown.revision, ...(before === null ? {} : { before }), ...(choice === 'share' && shown.shownAs ? { shownAs: shown.shownAs } : {}) }),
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
    const { user_id: userId, sub } = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part + '='.repeat((4 - (part.length % 4)) % 4)), (c) => c.charCodeAt(0))));
    return userId || sub || null;
  } catch {
    return null;
  }
}

export interface ProfileSharingRow {
  /** The last choice got no clear answer: it may or may not have been saved. */
  unsure: ProfileSharingChoice | null;
  /** They pressed "Do not share". Nothing is sent: it is not shared already. */
  declined: boolean;
  /** They asked to change a choice they had made. */
  reopened: boolean;
  message: string | null;
}

export interface ProfileSharingView {
  /** Null: show nothing. */
  status: ProfileSharingStatus | null;
  rows: Record<string, ProfileSharingRow>;
  /** A choice or a check is under way, or has only just ended: no button works. */
  busy: boolean;
  /** The child it is for. */
  saving: string | null;
}

export const ROW: ProfileSharingRow = { unsure: null, declined: false, reopened: false, message: null };
export const NOTHING: ProfileSharingView = { status: null, rows: {}, busy: false, saving: null };
const SIGNED_OUT = 'We could not confirm that you are signed in to this account. Sign in again to continue.';

export interface ProfileSharingSessionOptions {
  apiUrl: string;
  orgId: string;
  /** The account on the screen: nothing is read or sent as any other. */
  uid: string;
  getIdToken: () => Promise<string | null | undefined>;
  onView: (view: ProfileSharingView) => void;
  /** A child stands differently from what the card last showed. */
  onChange?: (athleteId: string, state: ProfileSharingState) => void;
  timeoutMs?: number;
  settleMs?: number;
  graceMs?: number;
}

export function createProfileSharingSession({
  apiUrl, orgId, uid, getIdToken, onView, onChange, timeoutMs = TIMEOUT_MS, settleMs = SETTLE_MS, graceMs = GRACE_MS,
}: ProfileSharingSessionOptions) {
  let view = NOTHING;
  let ended = false;
  let reads = 0;
  /** When the last answer came, by a clock that setting the device's time does not move. */
  let readAt = 0;
  /** Until when a share with no answer may still be carried out, by the same clock. */
  const lateUntil = new Map<string, number>();

  const show = (next: Partial<ProfileSharingView>) => { if (!ended) { view = { ...view, ...next }; onView(view); } };
  const row = (id: string, next: Partial<ProfileSharingRow>) => show({ rows: { ...view.rows, [id]: { ...(view.rows[id] || ROW), ...next } } });
  const childOf = (id: string) => view.status?.children.find((c) => c.athleteId === id);

  /** A token for this account, or null. */
  const token = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }); // else no button would work again
    const t = await Promise.race([late, Promise.resolve().then(getIdToken).catch(() => null)]);
    clearTimeout(timer);
    return t && !ended && uidOfToken(t) === uid ? t : null;
  };

  /** Reads where things stand and shows it. False when it could not be read: what was shown then stays. */
  async function read(): Promise<boolean> {
    const mine = (reads += 1);
    const idToken = await token();
    const began = performance.now(); // what it says is at least this new
    const got = idToken ? await readProfileSharing(apiUrl, idToken, orgId, timeoutMs) : { kind: 'failed' as const };
    if (ended || mine !== reads) return false; // a later read answers instead
    if (got.kind === 'failed') return false;
    if (got.kind === 'off') { show({ status: null, rows: {} }); return true; }
    const was = new Map(view.status?.children.map((c) => [c.athleteId, c]));
    readAt = performance.now();
    const rows = { ...view.rows };
    for (const c of got.status.children) {
      const before = was.get(c.athleteId);
      // Another choice has been made since: what was on the row was about the one before.
      if (before && (before.revision !== c.revision || before.state !== c.state)) delete rows[c.athleteId];
      // Nothing came of it, and nothing can any more.
      else if (rows[c.athleteId]?.unsure && began >= (lateUntil.get(c.athleteId) ?? 0)) rows[c.athleteId] = {
        ...ROW, message: rows[c.athleteId].unsure === 'stop' ? 'We could not confirm that sharing was stopped. Press again if it still says shared.' : 'Your last choice was not saved.',
      };
    }
    show({ status: got.status, rows });
    for (const c of got.status.children) {
      const before = was.get(c.athleteId);
      if (before && before.state !== c.state) try { onChange?.(c.athleteId, c.state); } catch { /* the site's own */ }
    }
    return true;
  }

  /** One thing at a time, and no button works until just after it has ended. */
  async function alone(id: string, run: () => Promise<void>) {
    if (ended || view.busy) return;
    show({ busy: true, saving: id });
    await run();
    show({ saving: null });
    await new Promise((r) => setTimeout(r, settleMs));
    show({ busy: false });
  }

  return {
    /** When the card appears, and when the page is looked at again. */
    async load() { if (!ended && !view.busy) await read(); },

    /** Share, or stop sharing, on what was on the screen as they pressed. */
    choose: (id: string, choice: ProfileSharingChoice, shown: ProfileSharingShown) => alone(id, async () => {
      const idToken = await token();
      if (!idToken) { row(id, { message: SIGNED_OUT }); return; }
      // Told to the server by its own clock: a share held up on its way is not carried out after the card has stopped waiting.
      const before = choice === 'share' && view.status?.now !== undefined ? Math.round(view.status.now + (performance.now() - readAt) + timeoutMs) : null;
      const until = choice === 'share' ? performance.now() + timeoutMs + graceMs : 0;
      reads += 1; // a read begun before this choice says nothing about it
      const answer = await chooseProfileSharing(apiUrl, idToken, orgId, id, choice, shown, timeoutMs, before);
      if (ended) return;
      if (answer.kind === 'unknown') {
        lateUntil.set(id, until);
        row(id, { ...ROW, unsure: choice });
      } else row(id, { ...ROW, message: answer.kind === 'refused' ? answer.message : null });
      const readBack = await read();
      if (answer.kind === 'refused' && readBack && childOf(id)) row(id, { message: answer.message });
      // Saved, and not read back: the server's own answer stands.
      if (answer.kind === 'saved' && !readBack && view.status) {
        show({ status: { ...view.status, children: view.status.children.map((c) => (c.athleteId === id ? { ...c, state: answer.state, revision: answer.revision } : c)) } });
        if (!ended) try { onChange?.(id, answer.state); } catch { /* the site's own */ }
      }
    }),

    check: (id: string) => alone(id, async () => { if (!(await read())) row(id, { message: 'We could not check just now. Please try again.' }); }),

    decline: (id: string) => alone(id, async () => { row(id, { ...ROW, declined: true }); }),

    reopen: (id: string) => alone(id, async () => { row(id, { ...ROW, reopened: true }); }),

    end() { ended = true; },
  };
}
