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
/** A second click of a double click lands on whatever button took the first one's place, which is off for this long. */
const SETTLE_MS = 700;
/** How long until a share with no answer is over. The server is told to begin none after half of it (`before`). */
const LATE_MS = 10 * 60_000;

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
  /** Children two answers differ about, who are not shown: another with the same name cannot be told from them until that is settled. */
  doubted?: ProfileSharingChild[];
  /** Another card has named a child this one has read nothing of, who may have the same name as one here: nobody is shared until it has. */
  unread?: boolean;
}

const ROW: ProfileSharingRow = { phase: 'idle', pending: null, declined: false, reopened: false, message: null };
const NOTHING: ProfileSharingView = { status: null, rows: {}, cooling: false };
const NOT_KEPT = 'Your browser is not letting this site save what it needs to share safely. Allow storage for this site, or use another browser.';
const TOO_LATE = 'That took too long, so nothing was sent. Choose again.';
const SIGNED_OUT = 'We could not confirm that you are signed in to this account. Sign in again to continue.';

/**
 * What every card in this browser has to know of a child, by account, club and child: the choices sent and not answered yet, each
 * its own entry, and the number of the last choice the server has shown. A card taken off the screen and put back, a page reloaded
 * or a second tab must not say that nothing was chosen while a choice may still be carried out, nor go by a read made before one.
 * Ids and numbers only, for as long as a request can still be on its way; this page's own are kept until settled.
 */
interface Pending { id: string; choice: ProfileSharingChoice; revision: number; until: number }
export const PROFILE_SHARING_STORE = 'proslot.profileSharing.v1:';
/** Each request is an entry of its own, and so is each number seen of a child: two tabs never write over one another's. */
const sentAt = (key: string) => `${PROFILE_SHARING_STORE}sent:${key}:`;
/** The children the last answer named, for the account and club: they can stop being theirs with no new number. */
const listAt = (card: string) => `${PROFILE_SHARING_STORE}list:${card}`;
const listOf = (card: string): string[] | null => { const ids = entries(listAt(card))[0]?.ids; return Array.isArray(ids) ? ids : null; };
const lookAt = (key: string) => `${PROFILE_SHARING_STORE}look:${key}`;
const numberAt = (key: string) => `${PROFILE_SHARING_STORE}number:${key}:`;
/** What nobody came back to is thrown away after this long. Nothing is decided by it. */
const LITTER_MS = 90 * 24 * 60 * 60_000;
const inPage = new Map<string, string>(); // where the browser keeps nothing for us
const store = (): Storage | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };
/** False when only this page has it: no other tab, nor this one reloaded, will know. */
function put(name: string, value: object): boolean {
  const text = JSON.stringify(value);
  try { const s = store(); if (s) { s.setItem(name, text); inPage.delete(name); return true; } } catch { /* full, or not allowed */ }
  inPage.set(name, text);
  return false;
}
function drop(name: string) {
  inPage.delete(name);
  try { store()?.removeItem(name); } catch { /* not allowed */ }
}
/** Throws away what is long past its time, by the server's clock: a device's can be set. */
function tidy(now: number) {
  for (const kind of ['sent:', 'number:', 'look:', 'list:']) for (const [name, value] of entriesOf(PROFILE_SHARING_STORE + kind)) if (value.until + LITTER_MS < now) drop(name);
}
/** The entries under this name. */
const entries = (prefix: string): any[] => entriesOf(prefix).map(([, value]) => value);
function entriesOf(prefix: string): [string, any][] {
  const names = new Set([...inPage.keys()].filter((n) => n.startsWith(prefix)));
  const s = store();
  try { for (let i = 0; s && i < s.length; i += 1) { const n = s.key(i); if (n?.startsWith(prefix)) names.add(n); } } catch { /* not allowed */ }
  const found: [string, any][] = [];
  for (const name of names) {
    let value: any = null;
    try { value = JSON.parse(inPage.get(name) ?? s?.getItem(name) ?? 'null'); } catch { /* not ours to read */ }
    if (Number.isInteger(value?.revision) && Number.isFinite(value.until)) found.push([name, value]); else drop(name);
  }
  return found;
}
/** One stays after its time is up, until a read made since has settled it. */
const sentFor = (key: string): Pending[] => entries(sentAt(key))
  .filter((p) => typeof p.id === 'string' && (p.choice === 'share' || p.choice === 'stop')).sort((a, b) => a.until - b.until);
/** The numbers other tabs were heard to keep, whether or not the browser still does. */
const numbersHeard = new Map<string, number>();
const numberOf = (key: string): number => entries(numberAt(key)).reduce((n, k) => Math.max(n, k.revision), numbersHeard.get(key) ?? 0);
/** A choice sent: by this card (`own`) or another. */
type Held = { p: Pending; own: boolean };
/** When, by the page's own clock, a card's buttons work again after one was pressed or settled, kept for the page so that a card drawn anew keeps to it. */
const coolUntil = new Map<string, number>();
/**
 * Every choice a card on this page has sent, or seen another tab send, and none has seen the end of, by child: they count
 * whether or not the browser still keeps them, and for a card drawn anew.
 */
const held = new Map<string, Held[]>();
/** The cards on this page, by how each is told of an entry another has written or taken away. */
const onThisPage = new Map<(entry: string) => void, string>();
/** How each card on this page tells its site, by account and club: the card that learns of a change may have nobody to tell. */
const tellers = new Map<(id: string, state: ProfileSharingState) => boolean, string>();
/** How each card on this page takes over what one before it had saved, by account and club. */
/** How each card on this page is asked to look again, when one that is gone never heard what became of its choice. */
const lookers = new Map<() => void, string>();
const takers = new Map<(id: string, choice: ProfileSharingChoice, answer: { state: ProfileSharingState; revision: number }, disputed: boolean) => Promise<void>, string>();
/** How each card on this page hears which account one of them has found signed in: there is one sign-in, whatever each was drawn for. */
const accountSeen = new Set<(uid: string | null) => void>();
/** That account, and how many times it has been another than before. */
let atScreen = { uid: '', seen: 0 };
/** How many times a card on this page was told who is, the same account or another. */
let toldWho = 0;
/** How many times a card on this page was told that nobody is signed in. */
let signedOut = 0;
/** What any card on this page last read or saved of a child: the club may take one off without a new number, and only one card see it. */
const lastLook = new Map<string, { state: ProfileSharingState; revision: number; learned: number }>();
/** Every read and saved choice on this page, numbered as it begins: a read begun before another ended says nothing of which is newer. */
let looks = 0;
/** What a card that is gone was still to tell its site, once a read had settled it: for the next card there. */
const leftOwed = new Map<string, Owed>();
type Owed = { state: ProfileSharingState; revision: number };
/** The later of two answers is the one to be told, whichever came last. */
const leave = (key: string, owing: Owed) => { if (owing.revision >= (leftOwed.get(key)?.revision ?? 0)) leftOwed.set(key, owing); };
/** What was last told of a child, so that a change is told once, however many requests asked for it. */
const told = new Map<string, string>();

export interface ProfileSharingSessionOptions {
  apiUrl: string;
  orgId: string;
  /** The uid of the account on the screen. */
  uid: string;
  getIdToken: () => Promise<string | null | undefined>;
  onView: (view: ProfileSharingView) => void;
  /** False when there was nobody to tell. */
  onChange?: (athleteId: string, state: ProfileSharingState) => void | boolean;
  timeoutMs?: number;
  settleMs?: number;
  lateMs?: number;
}

export function createProfileSharingSession(options: ProfileSharingSessionOptions) {
  const apiUrl = options.apiUrl.replace(/\/+$/, ''); // one address, one set of kept entries
  const { orgId, uid, timeoutMs = TIMEOUT_MS, settleMs = SETTLE_MS, lateMs = LATE_MS } = options;
  let over = false;
  let view = NOTHING;
  // Reads are numbered as they begin. What is known of a child is replaced by a later choice, or by a later look at the same one.
  let reads = 0;
  let missed = 0; // how many looks at coming back to the page have failed
  let missedAt = 0; // the last read begun before the latest of them
  let lastRead = 0; // 0: nothing could be read yet, not even that the club does not ask
  // The server's time, as near as can be told and never late: nobody can set the page's clock, which may stop while it sleeps. A
  // share given too little time for that is refused and can be made again.
  let seenAt = { server: Date.now(), page: performance.now() };
  const serverNow = () => seenAt.server + performance.now() - seenAt.page;
  const knownAt = new Map<string, number>();
  /** The last read begun by the time that was known: one begun by then says nothing of which of the two is newer. */
  const learnedAt = new Map<string, number>();
  // Rows that could not be looked into, and the last read begun by then: only one begun later settles them.
  const unsureSince = new Map<string, number>();
  const split = new Set<string>(); // of those, the ones two reads disagreed about under one number
  const hold = (id: string, p: Pending, own: boolean) =>
    held.set(keyOf(id), [...(held.get(keyOf(id)) ?? []).filter((h) => h.p.id !== p.id), { p, own }]);
  const letGo = (id: string, gone: (h: Held) => boolean) => held.set(keyOf(id), (held.get(keyOf(id)) ?? []).filter((h) => !gone(h)));

  /** What the site is to be told of a child once a read has settled what stands. */
  /** Up by one whenever the site turns out to have signed in someone else: no read begun before that is shown. */
  let family = 0;
  let cleared = false; // nothing is shown because it could not be told who is signed in

  const show = (next: ProfileSharingView) => { if (over) return; view = next; options.onView(view); };
  const rowOf = (id: string) => view.rows[id] || ROW;
  const setRow = (id: string, change: Partial<ProfileSharingRow>) => show({ ...view, rows: { ...view.rows, [id]: { ...rowOf(id), ...change } } });
  const childOf = (id: string) => view.status?.children.find((c) => c.athleteId === id);
  const keyOf = (id: string) => JSON.stringify([apiUrl, orgId, uid, id]);
  const cardKey = JSON.stringify([apiUrl, orgId, uid]);

  /** The highest number seen for the child, by any tab, or by this page should the browser have let go of what it kept. */
  /** The children the last answer named, and when it came. */
  let listed: { ids: Set<string>; learned: number } | null = null;
  const doubtedAt = new Map<string, number>(); // the last read begun when two were seen to differ about a child
  const unread = new Map<string, number>(); // named by another card and never read here: the last read begun when that was seen
  /** Everybody this card knows of, by what a parent tells them apart by. */
  const whoIsWho = () => new Map([...(view.doubted ?? []), ...(view.status?.children ?? [])].map((c) => [c.athleteId, JSON.stringify([c.firstName, c.lastName, c.born])]));
  const changedSince = (known: Map<string, string>) => unread.size > 0 || [...whoIsWho()].some(([id, who]) => known.get(id) !== who);
  const newestOf = (id: string) => Math.max(numberOf(keyOf(id)), lastLook.get(keyOf(id))?.revision ?? 0);

  /** The account a card on this page has found signed in. */
  const accountIs = (whose: string | null) => {
    // Nobody is signed in: the card stays, and says so when pressed, but nothing on its way is taken any more.
    if (whose === null) { family += 1; return; }
    if (whose === uid) {
      if (cleared && !over) void catchUp(); // it was this one after all
      cleared = false;
      return;
    }
    cleared = !whose;
    family += 1;
    lastRead = 0;
    listed = null;
    show(NOTHING);
  };

  /** Which account is there now cannot be told: nobody's children are shown until it can. */
  const nobody = () => {
    atScreen = { uid: '', seen: atScreen.seen + 1 };
    for (const seen of [...accountSeen]) seen('');
    accountIs('');
  };
  /** Null: nobody is signed in. Undefined: it could not be told, or not in time. */
  const askToken = async (): Promise<string | null | undefined> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        options.getIdToken().then((t) => t || null), new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), timeoutMs); }),
      ]);
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  };
  /** A token for the account on the screen and no other: the site may have signed in someone else since it was drawn. */
  const token = async () => {
    for (let asked = 1; asked <= 3; asked += 1) {
      const before = atScreen.seen;
      const answers = toldWho;
      const outs = signedOut;
      const idToken = await askToken();
      if (over) return null; // no longer on the page: not one to say who is
      const whose = idToken ? uidOfToken(idToken) : null;
      if (idToken === null) {
        signedOut += 1;
        atScreen = { uid: '', seen: atScreen.seen + 1 };
        for (const seen of [...accountSeen]) seen(null);
      }
      if (!whose) return null;
      if (signedOut !== outs) continue; // asked for before nobody was signed in, and answered after
      if (whose !== atScreen.uid) {
        // Asked for before another account was seen, and answered after: either may be the one there now, so it is asked again.
        if (atScreen.seen !== before || toldWho !== answers) { nobody(); continue; }
        // Somebody else is at the screen now: another family's children are not for them to see, on this card or any other.
        atScreen = { uid: whose, seen: before + 1 };
        for (const seen of [...accountSeen]) seen(whose);
      }
      toldWho += 1;
      return whose === uid ? idToken! : null;
    }
    return null;
  };

  /** The server has shown this number for the child: a read with an older one is out of date, in every tab. `instead`: the entries it takes the place of, given up for the room when the browser has none. */
  const noted = (id: string, revision: number, instead: string[] = []) => {
    const at = numberAt(keyOf(id));
    if (revision <= numberOf(keyOf(id))) return;
    const number = { revision, until: serverNow() + lateMs };
    let kept = put(at + revision, number);
    for (const name of [lookAt(keyOf(id)), ...instead]) if (!kept) { drop(name); kept = put(at + revision, number); }
    if (kept) for (const [name, k] of entriesOf(at)) if (k.revision < revision) drop(name);
    heardHere(at + revision);
  };

  /** What the site does with it, and any fault in that, is the site's: the card goes on. */
  const teller = (id: string, state: ProfileSharingState) => {
    if (!options.onChange) return false;
    try { return options.onChange(id, state) !== false; } catch (err) { console.error('[ProfileSharingCard] onChange failed', err); return true; }
  };
  /** Tell the site of a change, once, and only of the last one known of. */
  const tell = (id: string, state: ProfileSharingState, revision: number) => {
    if (!over && unsureSince.has(id)) { leave(keyOf(id), { state, revision }); return; } // two answers disagree: said when one has settled it
    if ((leftOwed.get(keyOf(id))?.revision ?? 0) <= revision) leftOwed.delete(keyOf(id));
    const what = `${revision}|${state}`;
    if (over || atScreen.uid !== uid || revision < numberOf(keyOf(id)) || told.get(keyOf(id)) === what) return;
    told.set(keyOf(id), what);
    const beside = [...tellers].filter(([t, of]) => t !== teller && of === cardKey).map(([t]) => t);
    if (![teller, ...beside].some((t) => t(id, state))) { told.delete(keyOf(id)); leave(keyOf(id), { state, revision }); } // a card drawn later may have someone to tell
  };

  /**
   * The last choice for this child still unanswered. One is settled once there has been a choice after it was made (its own, or a
   * later one: the server then refuses it), and once a read that began after its time was up does not show it (`readAt`, by
   * the server's clock; null: no such read). A read that shows the child there under the same number (the club added or took
   * off the child, which makes no new one) may be older than the share, so only time settles that. A stop is carried out
   * whenever it arrives; one that arrives that late takes away what they asked to have taken away.
   */
  const remember = (id: string) => {
    for (const p of sentFor(keyOf(id))) {
      const known = held.get(keyOf(id))?.find((h) => h.p.id === p.id);
      if (!known || p.until > known.p.until) hold(id, p, known?.own ?? false); // it gets longer as it is sent
    }
  };
  const stillPending = (child: ProfileSharingChild, readAt: number | null): Pending | null => {
    const key = keyOf(child.athleteId);
    let last: Pending | null = null;
    let done = false;
    remember(child.athleteId);
    for (const h of held.get(key) ?? []) {
      const { p } = h;
      const settled = child.revision > p.revision || (readAt !== null && p.choice === 'stop' && child.revision === p.revision && DONE.stop.includes(child.state))
        || (readAt !== null && readAt > p.until);
      if (!settled) { if (!last || p.until >= last.until) last = p; continue; }
      letGo(child.athleteId, (x) => x === h);
      drop(sentAt(key) + p.id);
      heardHere(sentAt(key) + p.id);
      done = done || DONE[p.choice].includes(child.state);
    }
    if (done) tell(child.athleteId, child.state, child.revision);
    return last;
  };

  /** Once a later number has been seen, the child is not known until a read begun after that, however long it takes. */
  const outOfDate = (child: ProfileSharingChild) => {
    if (child.revision < newestOf(child.athleteId)) unsureSince.set(child.athleteId, reads);
    return unsureSince.has(child.athleteId) || (unread.size > 0 && child.state !== 'shared');
  };

  const isCooling = () => (coolUntil.get(cardKey) ?? 0) > performance.now();
  const warm = () => {
    setTimeout(() => {
      if (over) return;
      if (isCooling()) warm(); else if (view.cooling) show({ ...view, cooling: false });
    }, Math.max(1, (coolUntil.get(cardKey) ?? 0) - performance.now()));
  };
  /** From now, for this card and any drawn in its place. */
  const cool = () => {
    if (settleMs <= 0) return;
    coolUntil.set(cardKey, performance.now() + settleMs);
    if (!over) { view = { ...view, cooling: true }; warm(); }
  };

  /** Read everything again. True when it could be read and there is still a card to show. */
  const refresh = async (): Promise<boolean> => {
    const idToken = await token();
    if (over || !idToken || atScreen.uid !== uid) return false; // another may have been seen as this was told
    const mine = ++reads; // as it is sent, not as it was asked for: the wait for the sign-in says nothing of what the server read
    const whose = family; // finding out may have taken it up by one
    const began = ++looks;
    const numbersBefore = new Set(entriesOf(`${PROFILE_SHARING_STORE}number:`).map(([name]) => name));
    const seenBefore = new Map((view.status?.children ?? []).map((c) => [c.athleteId, newestOf(c.athleteId)]));
    const listBefore = JSON.stringify(entries(listAt(cardKey))[0]);
    const looksBefore = new Map(entriesOf(lookAt(`${cardKey.slice(0, -1)},`)).map(([name, was]) => [name, JSON.stringify(was)]));
    const read = await readProfileSharing(apiUrl, idToken, orgId, timeoutMs);
    if (over || whose !== family || read.kind === 'failed') return false;
    const begun = read.kind === 'ok' ? read.status.now ?? Date.now() : 0;
    if (read.kind === 'ok') seenAt = { server: begun, page: performance.now() };
    if (read.kind === 'ok' && read.status.now) tidy(begun);
    const newest = mine > lastRead && (view.status !== null || mine > missedAt);
    if (read.kind === 'off') {
      if (newest) {
        lastRead = mine;
        show(NOTHING);
        // No child is left to name: the other cards and tabs are told.
        if (listOf(cardKey)?.length) { put(listAt(cardKey), { revision: 0, until: serverNow(), ids: [], n: Math.random() }); heardHere(listAt(cardKey)); }
      } else if (view.status) void catchUp(); // which of the two is the later, only one more read says
      return false;
    }
    if (!newest && !view.status) { if (mine <= missedAt) void catchUp(); return false; } // the card went away since, or the page did
    // The club may take a child off without a new number: two answers under one number that crossed are asked about again.
    const disputed: string[] = [];
    const moved: { id: string; state: string; revision: number }[] = []; // seen otherwise than any card here or in another tab last did
    const merged = read.status.children.map((c) => {
      const old = childOf(c.athleteId);
      const later = !old || c.revision > old.revision || (c.revision === old.revision && mine > (knownAt.get(c.athleteId) ?? 0));
      if (old && c.revision === old.revision && c.state !== old.state && mine <= (learnedAt.get(c.athleteId) ?? 0)) disputed.push(c.athleteId);
      if (later) { knownAt.set(c.athleteId, mine); learnedAt.set(c.athleteId, reads); }
      const look = lastLook.get(keyOf(c.athleteId));
      const crossed = look?.revision === c.revision && look.state !== c.state && began <= look.learned; // with another card's
      if (crossed && !disputed.includes(c.athleteId)) disputed.push(c.athleteId);
      // Another tab has seen this number while the read was on its way, and may have seen the child taken off after it.
      const known = seenBefore.get(c.athleteId);
      const overtaken = (known === undefined ? c.revision > 0 && !numbersBefore.has(numberAt(keyOf(c.athleteId)) + c.revision) : c.revision > known) && numberOf(keyOf(c.athleteId)) >= c.revision && look?.revision !== c.revision;
      if (overtaken && !disputed.includes(c.athleteId)) disputed.push(c.athleteId);
      const before = entriesOf(lookAt(keyOf(c.athleteId)))[0]?.[1];
      // Read otherwise in another tab, or by another card, while this was on its way: which is the later, only one more read says.
      const since = !!before && before.state !== c.state && before.revision >= c.revision && looksBefore.get(lookAt(keyOf(c.athleteId))) !== JSON.stringify(before);
      if (since && !disputed.includes(c.athleteId)) disputed.push(c.athleteId);
      if (!since && !crossed && !overtaken && (!before || (before.revision <= c.revision && before.state !== c.state))) moved.push({ id: c.athleteId, state: c.state, revision: c.revision });
      if (!crossed && c.revision >= (look?.revision ?? 0)) lastLook.set(keyOf(c.athleteId), { state: c.state, revision: c.revision, learned: looks });
      return later ? c : old;
    });
    // A read that a later one has overtaken still counts for what it says of each child, not for the list or the wording.
    const byId = new Map(merged.map((c) => [c.athleteId, c]));
    // Two reads that crossed and name different children: either may be the later, so one that is not on both is not shown until
    // a read of its own says.
    const inDoubt = new Set<string>();
    const doubt = (ids: Set<string>) => { for (const id of [...ids, ...byId.keys()]) if (!ids.has(id) || !byId.has(id)) inDoubt.add(id); };
    if (listed && began <= listed.learned) doubt(listed.ids);
    if (JSON.stringify(entries(listAt(cardKey))[0]) !== listBefore) doubt(new Set(listOf(cardKey) ?? byId.keys())); // by another card, or in another tab
    // One this card did not show, by a read from before the page was left: not until a new one says so.
    if (mine <= missedAt) for (const id of byId.keys()) if (!childOf(id)) inDoubt.add(id);
    for (const id of inDoubt) doubtedAt.set(id, reads);
    // And stays off through every answer to a read begun before the two were seen to differ.
    for (const id of byId.keys()) if ((doubtedAt.get(id) ?? 0) >= mine) inDoubt.add(id); else if (newest) doubtedAt.delete(id);
    listed = { ids: new Set(byId.keys()), learned: looks };
    for (const [id, since] of [...unread]) if (byId.has(id) || (newest && mine > since)) unread.delete(id);
    for (const id of inDoubt) if (!byId.has(id) && !childOf(id) && !(view.doubted ?? []).some((c) => c.athleteId === id)) unread.set(id, reads);
    const status = newest ? { ...read.status, children: merged.filter((c) => !inDoubt.has(c.athleteId)) }
      : { ...view.status!, children: view.status!.children.filter((c) => !inDoubt.has(c.athleteId)).map((c) => byId.get(c.athleteId) || c) };
    if (newest) lastRead = mine;
    // Only of the children there now: one who is gone and comes back starts again, whatever was being saved for them.
    for (const id of disputed) { unsureSince.set(id, reads); split.add(id); }
    const rows: Record<string, ProfileSharingRow> = {};
    for (const c of status.children) {
      const row = rowOf(c.athleteId);
      if (byId.has(c.athleteId)) noted(c.athleteId, c.revision, sentFor(keyOf(c.athleteId)).filter((p) => p.revision < c.revision).map((p) => sentAt(keyOf(c.athleteId)) + p.id));
      if (byId.has(c.athleteId) && mine > (unsureSince.get(c.athleteId) ?? Infinity)) { unsureSince.delete(c.athleteId); split.delete(c.athleteId); }
      const waiting = leftOwed.get(keyOf(c.athleteId));
      // A read from before the answer does not settle it.
      const due = unsureSince.has(c.athleteId) || !waiting || waiting.revision > c.revision ? undefined : waiting;
      if (due) leftOwed.delete(keyOf(c.athleteId));
      if (due && Object.values(DONE).some((states) => states.includes(due.state) && states.includes(c.state))) tell(c.athleteId, c.state, c.revision);
      if (row.phase === 'saving') { rows[c.athleteId] = row; continue; } // its own request settles it
      const old = childOf(c.athleteId);
      const sent = stillPending(c, byId.has(c.athleteId) ? begun : null);
      // Changed from elsewhere: what the row said about the state it had is over.
      const phase = sent || outOfDate(c) ? 'unknown' as const : 'idle' as const;
      rows[c.athleteId] = { ...(old && old.state !== c.state ? ROW : row), ...((row.pending && !sent) || (row.phase !== 'unknown' && phase === 'unknown') ? { message: null } : {}), phase, pending: sent?.choice ?? null };
    }
    if (isCooling() && !view.cooling) warm();
    // Seen to change without a press of theirs: what the buttons say may have moved under the pointer.
    if (view.status && status.children.some((c) => childOf(c.athleteId)?.state !== c.state)) cool();
    const shown = new Set(status.children.map((c) => c.athleteId));
    const doubted = [...new Map([...(view.doubted ?? []), ...(view.status?.children ?? []), ...merged].map((c) => [c.athleteId, c])).values()]
      .filter((c) => !shown.has(c.athleteId) && (inDoubt.has(c.athleteId) || (doubtedAt.get(c.athleteId) ?? 0) >= mine));
    show({ status, rows, cooling: isCooling(), doubted, unread: unread.size > 0 });
    if (newest && !inDoubt.size) { put(listAt(cardKey), { revision: 0, until: serverNow(), ids: [...byId.keys()], n: Math.random() }); heardHere(listAt(cardKey)); }
    if (disputed.length || inDoubt.size) void catchUp();
    for (const c of moved) {
      put(lookAt(keyOf(c.id)), { state: c.state, revision: c.revision, until: serverNow() });
      heardHere(lookAt(keyOf(c.id)));
    }
    return Boolean(view.status);
  };

  /** One read for however many changes other tabs report at once, and one more if another came while it was on its way. */
  let catching: Promise<boolean> | null = null;
  let again = false;
  const catchUp = async (): Promise<boolean> => {
    if (catching) { again = true; return catching; }
    catching = (async () => {
      let ok = false;
      try { do { again = false; ok = await refresh(); } while (again && !over); } finally { catching = null; }
      return ok;
    })();
    return catching;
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
    // Only of the last try: an earlier one may still be carried out.
    const message = sent && change.message ? 'The last try did not go through. An earlier one may still.' : change.message;
    setRow(id, { ...change, ...(message === undefined ? {} : { message }), phase: sent || outOfDate(child) ? 'unknown' : 'idle', pending: sent?.choice ?? null, ...(change.phase && !sent ? { phase: change.phase } : {}) });
  };

  /** The other cards on this page for the same account and club: a browser tells only other tabs of an entry. */
  const heardHere = (entry: string) => { for (const [other, of] of [...onThisPage]) if (other !== hear && of === cardKey) other(entry); };
  const session = {
    /** The first read. Nothing is shown when it fails. */
    async load() { await refresh(); },

    /** `shown`: what the button they pressed was drawn with. It may have changed since, and the server then says so. */
    async choose(id: string, choice: ProfileSharingChoice, shown: ProfileSharingShown): Promise<void> {
      const { phase, pending } = rowOf(id);
      if ((phase === 'unknown' && pending !== choice) || (choice === 'share' && unread.size > 0) || !begin(id)) return;
      const pressedOn = whoIsWho();
      const key = keyOf(id);
      const missedBefore = missed;
      const mine: Pending = { id: `${Date.now()}-${Math.random()}`, choice, revision: shown.revision, until: serverNow() + lateMs };
      // Kept before anything is waited for, so that no other tab confirms "Do not share" meanwhile. A share nobody else would know
      // of is not sent; a stop always is.
      let known = put(sentAt(key) + mine.id, mine);
      if (!known) { drop(lookAt(key)); known = put(sentAt(key) + mine.id, mine); } // what was last read of them can go
      heardHere(sentAt(key) + mine.id);
      const whose = family;
      const idToken = known || choice === 'stop' ? await token() : null;
      if (over || !idToken || whose !== family) { // nothing is sent for one account once another has been seen here
        drop(sentAt(key) + mine.id);
        letGo(id, (h) => h.p.id === mine.id);
        heardHere(sentAt(key) + mine.id);
        settle(id, null, { message: known || choice === 'stop' ? SIGNED_OUT : NOT_KEPT });
        return;
      }
      // The wait may have been long (a page asleep). Past its time, or settled by another tab meanwhile, it is not sent.
      // Nor a share once somebody else is named, or somebody is named otherwise: two may have the same name.
      if (serverNow() > mine.until || !sentFor(key).some((p) => p.id === mine.id) || (choice === 'share' && changedSince(pressedOn))) {
        drop(sentAt(key) + mine.id);
        letGo(id, (h) => h.p.id === mine.id);
        heardHere(sentAt(key) + mine.id);
        const seen = await refresh();
        const now = childOf(id)?.state;
        // Done already, from another tab: nothing to choose again.
        const done = seen && !!now && DONE[choice].includes(now);
        settle(id, null, { message: done ? null : TOO_LATE, ...(seen ? {} : { phase: 'unknown' as const }) });
        return;
      }
      mine.until = serverNow() + timeoutMs + lateMs;
      put(sentAt(key) + mine.id, mine);
      hold(id, mine, true);
      heardHere(sentAt(key) + mine.id);
      const answer = await chooseProfileSharing(apiUrl, idToken, orgId, id, choice, shown, timeoutMs, choice === 'share' ? Math.floor(mine.until - lateMs / 2) : null);
      // Answered, whether or not there is still a card to say so. An answer is to this request only, not to another before or since.
      // The number it made is kept first: no other tab may see the choice gone with nothing to show for it.
      // Its number was seen before it came, here or in another tab, and the club may have taken the child off since then.
      const readElsewhere = answer.kind === 'saved' && newestOf(id) >= answer.revision;
      if (answer.kind === 'saved') noted(id, answer.revision, [sentAt(key) + mine.id]);
      if (answer.kind !== 'unknown') drop(sentAt(key) + mine.id);
      if (answer.kind !== 'unknown') letGo(id, (h) => h.p.id === mine.id);
      if (answer.kind !== 'unknown') heardHere(sentAt(key) + mine.id);
      cool();
      // For the card drawn in its place, if there is one: it may know better by now.
      const handOn = () => {
        if (answer.kind === 'unknown') for (const [look, of] of [...lookers]) if (of === cardKey) look();
        if (answer.kind !== 'saved') return;
        const next = [...takers].find(([, of]) => of === cardKey);
        if (next) void next[0](id, choice, answer, readElsewhere); else leave(key, answer); // or for the one drawn later
      };
      if (answer.kind === 'refused' && answer.reason === 'not_found') {
        // The server knows no such child of theirs: on no card, here or in another tab, until a read begun after this says otherwise.
        const ids = (listOf(cardKey) ?? view.status?.children.map((c) => c.athleteId) ?? []).filter((c) => c !== id);
        lastLook.delete(key);
        if (!over && whose === family && view.status) {
          const rows = { ...view.rows };
          delete rows[id];
          listed = { ids: new Set(ids), learned: ++looks };
          show({ ...view, rows, status: { ...view.status, children: view.status.children.filter((c) => c.athleteId !== id) } });
        }
        put(listAt(cardKey), { revision: 0, until: serverNow(), ids, n: Math.random() });
        heardHere(listAt(cardKey));
      }
      if (over) { handOn(); return; }
      if (whose !== family) { // nobody is signed in now, or somebody else: it is for this account's next read to show and to tell
        if (answer.kind === 'saved') leave(key, answer);
        settle(id, null, { phase: 'unknown' });
        return;
      }
      const old = childOf(id);
      if (answer.kind === 'saved' && old) {
        // The club may have taken the child off since, which makes no new number: a read that says otherwise is asked again.
        const look = lastLook.get(key);
        const disputed = missed !== missedBefore || listOf(cardKey)?.includes(id) === false || readElsewhere || (old.revision === answer.revision && (old.state !== answer.state || split.has(id))) || (look?.revision === answer.revision && look.state !== answer.state);
        if (answer.revision >= Math.max(old.revision, numberOf(key)) && !disputed) {
          unsureSince.delete(id);
          split.delete(id);
          lastLook.set(key, { state: answer.state, revision: answer.revision, learned: ++looks });
          put(lookAt(key), { state: answer.state, revision: answer.revision, until: serverNow() });
          knownAt.set(id, ++reads); // over any read that began before this
          learnedAt.set(id, reads);
          show({ ...view, status: { ...view.status!, children: view.status!.children.map((c) => (c.athleteId === id ? { ...c, state: answer.state, revision: answer.revision } : c)) } });
          settle(id, null, { declined: false, reopened: false, message: null });
          tell(id, answer.state, answer.revision);
        } else {
          // Somebody has chosen again since, here or in another tab: what stands now is the server's to say.
          const seen = await refresh();
          if (over) { handOn(); return; }
          const now = childOf(id);
          if (seen && now && DONE[choice].includes(now.state)) tell(id, now.state, now.revision);
          if (!seen) leave(keyOf(id), answer); // said once a read has settled it
          settle(id, seen ? seenAt.server : null, { declined: false, reopened: false, message: null, ...(seen ? {} : { phase: 'unknown' as const }) });
        }
        return;
      }
      const ok = await refresh();
      if (over) { handOn(); return; }
      const now = childOf(id)?.state;
      if (ok && now && DONE[choice].includes(now)) {
        settle(id, seenAt.server, { declined: false, reopened: false, message: null });
        tell(id, now, childOf(id)!.revision); // another tab may have settled the request, and told only its own page
        return;
      }
      settle(id, ok ? seenAt.server : null, { message: answer.kind === 'refused' ? answer.message : null, ...(ok ? {} : { phase: 'unknown' as const }) });
    },

    /** "Do not share" saves nothing, so it is only said once the server confirms that nothing is shared. */
    async decline(id: string) {
      if (rowOf(id).phase === 'unknown' || !begin(id)) return;
      if (!(await refresh())) { settle(id, null, { phase: 'unknown' }); return; }
      const child = childOf(id);
      const now = child?.state;
      if (!child) return; // no longer theirs to answer for
      if (outOfDate(child)) settle(id, seenAt.server); // another tab has changed it meanwhile
      else if (now === 'shared') settle(id, seenAt.server, { declined: false, reopened: false, message: 'This profile is shared already. Stop sharing to end that.' });
      else settle(id, seenAt.server, { declined: now !== 'already_at_club', reopened: false });
    },

    /** Look again at a row that is not known. */
    async check(id: string) {
      if (!begin(id)) return;
      if (await refresh()) settle(id, seenAt.server); else settle(id, null, { phase: 'unknown' });
    },

    /** The step between "Stopped" and sharing again. */
    reopen(id: string) {
      const row = rowOf(id);
      if (over || row.phase !== 'idle' || isCooling()) return;
      cool();
      setRow(id, { reopened: true, message: null });
    },

    /** The page is looked at again, after any time asleep or behind another: read it again. */
    async resumed() {
      if (over || (!view.status && lastRead !== 0)) return;
      if (await catchUp() || over) return;
      if (!view.status) { // the first read failed, or is still on its way
        if (lastRead === 0) { missed += 1; missedAt = reads; }
        return;
      }
      // It could not be read, and much may have changed: nothing is said of any child until it can.
      missed += 1;
      missedAt = reads;
      const rows = { ...view.rows };
      for (const c of view.status.children) {
        unsureSince.set(c.athleteId, reads); // nor by a read from before this, which one being saved may be waiting for
        if (rowOf(c.athleteId).phase === 'saving') continue;
        rows[c.athleteId] = { ...rowOf(c.athleteId), phase: 'unknown', message: null };
      }
      show({ ...view, rows });
    },

    /** Another tab has sent a choice or seen a later one: what this card shows of that child is not known until it is read again. */
    async heard(entry?: string | null, otherTab = false, written: string | boolean | null = false) { // `written`: what was put there, not taken away, whatever has become of it since
      const numbers = `${PROFILE_SHARING_STORE}number:${cardKey.slice(0, -1)},`;
      if (entry?.startsWith(numbers) && typeof written === 'string') {
        const [, key, n] = /^(.*):(\d{1,9})$/.exec(entry.slice(`${PROFILE_SHARING_STORE}number:`.length)) ?? [];
        if (key) numbersHeard.set(key, Math.max(numbersHeard.get(key) ?? 0, Number(n)));
      }
      // A request on its way counts by what the browser tells of it: what it kept may have been cleared since.
      const ours = `${PROFILE_SHARING_STORE}sent:${cardKey.slice(0, -1)},`;
      if (!over && entry?.startsWith(ours) && typeof written === 'string') {
        let p: any = null;
        try { p = JSON.parse(written); } catch { /* not ours to read */ }
        if (typeof p?.id === 'string' && entry.endsWith(`:${p.id}`) && (p.choice === 'share' || p.choice === 'stop') && Number.isInteger(p.revision) && Number.isFinite(p.until)) {
          const key = entry.slice(`${PROFILE_SHARING_STORE}sent:`.length, -p.id.length - 1);
          const all = held.get(key) ?? [];
          const known = all.find((h) => h.p.id === p.id);
          if (!known || p.until > known.p.until) held.set(key, [...all.filter((h) => h !== known), { p, own: known?.own ?? false }]);
        }
      }
      // What this page kept for itself, when the browser had no room, is older than what another tab has written since.
      if (otherTab && entry && [`${PROFILE_SHARING_STORE}look:`, `${PROFILE_SHARING_STORE}list:`].some((kind) => entry.startsWith(kind))) inPage.delete(entry);
      // Of another club, or another account: nothing here follows from it.
      if (entry && entry !== listAt(cardKey) && !['sent:', 'number:', 'look:'].some((kind) => entry.startsWith(`${PROFILE_SHARING_STORE}${kind}${cardKey.slice(0, -1)},`))) return;
      // A request another tab has seen the end of is let go, whether or not the child is on this card just now.
      if (!over && entry && !written) {
        for (const [key, all] of held) {
          if (entry.startsWith(sentAt(key)) && !sentFor(key).some((p) => entry === sentAt(key) + p.id)) held.set(key, all.filter((h) => h.own || entry !== sentAt(key) + h.p.id));
        }
      }
      if (over || !view.status) return;
      if (entry === listAt(cardKey)) {
        // Named no longer: off this card until a read of its own says.
        const ids = listOf(cardKey);
        const gone = ids ? view.status.children.filter((c) => !ids.includes(c.athleteId)) : [];
        // Somebody new, who may have the same name as one here: nobody is shared until this card has read them too.
        const known = new Set([...view.status.children, ...(view.doubted ?? [])].map((c) => c.athleteId));
        const added = (ids ?? []).filter((id) => !known.has(id));
        // One taken off who is named again: read, for only that shows them.
        if (!gone.length && !added.length) { if ((view.doubted ?? []).some((c) => ids?.includes(c.athleteId))) await catchUp(); return; }
        const rows = { ...view.rows };
        for (const id of added) unread.set(id, reads);
        if (added.length) for (const c of view.status.children) {
          if (outOfDate(c) && rowOf(c.athleteId).phase !== 'saving') rows[c.athleteId] = { ...rowOf(c.athleteId), phase: 'unknown', message: null };
        }
        for (const c of gone) { delete rows[c.athleteId]; unsureSince.set(c.athleteId, reads); }
        cool();
        show({ ...view, rows, unread: unread.size > 0, doubted: [...(view.doubted ?? []), ...gone], status: { ...view.status, children: view.status.children.filter((c) => !gone.includes(c)) } });
        await catchUp();
        return;
      }
      // Another card read this child otherwise than this one shows, under the same number: not known until it is read again.
      const other = view.status.children.find((c) => entry === lookAt(keyOf(c.athleteId)));
      if (other) {
        const found = entriesOf(entry!)[0]?.[1];
        if (!found || (found.state === other.state && found.revision === other.revision) || found.revision < other.revision) return;
        unsureSince.set(other.athleteId, reads); // whatever is on its way for them now is from before this
        if (rowOf(other.athleteId).phase !== 'saving') {
          cool();
          setRow(other.athleteId, { phase: 'unknown', message: null });
        }
        await catchUp();
        return;
      }
      // An entry another tab took away is one it saw the end of. All of them gone at once (null) says nothing of how they ended.
      for (const id of entry === null || written ? [] : view.status.children.map((c) => c.athleteId)) {
        const still = new Set(sentFor(keyOf(id)).map((p) => p.id));
        letGo(id, (h) => !h.own && !still.has(h.p.id) && (entry === undefined || entry === sentAt(keyOf(id)) + h.p.id));
      }
      const rows = { ...view.rows };
      let behind = false;
      let changed = false;
      for (const c of view.status.children) {
        const row = rowOf(c.athleteId);
        if (row.phase === 'saving') { remember(c.athleteId); continue; } // its own request settles it
        const pending = stillPending(c, null)?.choice ?? null;
        // Its entry gone does not make a row known: only a read does.
        if (row.phase === 'unknown' && !pending && !unsureSince.has(c.athleteId)) unsureSince.set(c.athleteId, reads);
        behind = behind || (row.phase === 'unknown' && sentFor(keyOf(c.athleteId)).length === 0) || c.revision < numberOf(keyOf(c.athleteId));
        const phase = pending || outOfDate(c) ? 'unknown' as const : 'idle' as const;
        if (phase === row.phase && pending === row.pending) continue;
        rows[c.athleteId] = { ...row, phase, pending, ...((row.pending && !pending) || (row.phase !== 'unknown' && phase === 'unknown') ? { message: null } : {}) };
        changed = true;
      }
      if (changed) { cool(); show({ ...view, rows }); }
      if (behind) await catchUp();
    },

    /** The account, club or view on the screen is another now: nothing that arrives later is shown or reported. */
    end() {
      over = true;
      onThisPage.delete(hear); tellers.delete(teller); takers.delete(taker); lookers.delete(looker); accountSeen.delete(accountIs);
    },
  };
  const taker = async (id: string, choice: ProfileSharingChoice, answer: { state: ProfileSharingState; revision: number }, elsewhere: boolean) => {
    const whose = family;
    const read = await catchUp();
    if (over) { // gone as well: for the card in its place, or the next one drawn
      const next = [...takers].find(([, of]) => of === cardKey);
      if (next) void next[0](id, choice, answer, elsewhere); else leave(keyOf(id), answer);
      return;
    }
    if (whose !== family || atScreen.uid !== uid) { leave(keyOf(id), answer); return; } // signed out, or somebody else: told when this parent is back
    const now = childOf(id);
    if ((!now && view.status) || listOf(cardKey)?.includes(id) === false) return; // no longer theirs to hear of
    const look = now ?? lastLook.get(keyOf(id));
    const disputed = elsewhere || !!look && look.revision === answer.revision && look.state !== answer.state;
    if (!now || !read) { if (disputed) leave(keyOf(id), answer); else tell(id, answer.state, answer.revision); } else if (DONE[choice].includes(now.state)) tell(id, now.state, now.revision);
  };
  const looker = () => { void catchUp(); };
  const hear = (entry: string) => { void session.heard(entry); };
  onThisPage.set(hear, cardKey);
  tellers.set(teller, cardKey);
  takers.set(taker, cardKey);
  lookers.set(looker, cardKey);
  accountSeen.add(accountIs);
  return session;
}
