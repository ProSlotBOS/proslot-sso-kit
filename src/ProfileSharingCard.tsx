/**
 * @proslotbosllc/sso-kit — <ProfileSharingCard />
 *
 * Where a club asks for it, a parent chooses, child by child, whether the club may see the child's shared profile. The
 * family can use the club either way; this card says so and never stands in the way of anything.
 *
 *   <ProfileSharingCard
 *     apiUrl={API_URL}
 *     orgId="yourorgid"
 *     clubName="Your Club"
 *     userKey={user?.uid}                         // re-reads when the account changes
 *     getIdToken={() => auth.currentUser?.getIdToken() ?? Promise.resolve(null)}
 *     skip={isImpersonating}                      // staff "Log In As": the choice is the parent's own
 *   />
 *
 * It renders nothing unless the server says this club asks (`enabled`) and the person has children on their account, so a
 * site can mount it before any club is switched on. The wording comes from the server and is sent back by version with the
 * choice, so what is recorded is what was on the screen. Nothing is chosen in advance, and "Do not share" is as easy to
 * press as "Share". Styles are inline, so it looks the same whatever CSS the site uses.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';

export type ProfileSharingState = 'shared' | 'not_shared' | 'withdrawn' | 'already_at_club';

export interface ProfileSharingWording {
  version: string;
  /** False while the text is a placeholder; the card then says so. */
  final: boolean;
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

const urlOf = (apiUrl: string, athleteId?: string) =>
  `${apiUrl.replace(/\/$/, '')}/api/profile-sharing${athleteId ? `/${encodeURIComponent(athleteId)}` : ''}`;
const headersOf = (idToken: string, orgId: string) => ({ Authorization: `Bearer ${idToken}`, 'X-Organization-ID': orgId });

/** The caller's children and what they chose here. Null when it cannot be read: the card then shows nothing. */
export async function fetchProfileSharing(apiUrl: string, idToken: string, orgId: string): Promise<ProfileSharingStatus | null> {
  try {
    const res = await fetch(urlOf(apiUrl), { headers: headersOf(idToken, orgId), cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || data.enabled !== true || !data.wording || typeof data.wording.version !== 'string') return null;
    return { enabled: true, wording: data.wording, children: Array.isArray(data.children) ? data.children : [] };
  } catch {
    return null;
  }
}

/**
 * Share one child's profile (`wordingVersion`: the version on the screen) or stop sharing it (`null`). Answers the new state;
 * throws with the API's message on a refusal.
 */
export async function chooseProfileSharing(
  apiUrl: string, idToken: string, orgId: string, athleteId: string, wordingVersion: string | null,
): Promise<ProfileSharingState> {
  const share = wordingVersion !== null;
  const res = await fetch(urlOf(apiUrl, athleteId), {
    method: share ? 'POST' : 'DELETE',
    headers: { ...headersOf(idToken, orgId), ...(share ? { 'Content-Type': 'application/json' } : {}) },
    cache: 'no-store',
    ...(share ? { body: JSON.stringify({ wordingVersion }) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Could not save your choice. Please try again.');
  return data.state;
}

/** Puts the club's name in the server's text. */
export const fillClubName = (text: string, clubName: string): string => String(text || '').split('{club}').join(clubName);

export interface ProfileSharingCardProps {
  apiUrl: string;
  /** The organization the choice is about: the site's own. */
  orgId: string;
  clubName: string;
  /** Changes when the signed-in account changes (its uid); null or undefined when signed out. */
  userKey?: string | null;
  /** The signed-in account's Firebase ID token, or null. */
  getIdToken: () => Promise<string | null | undefined>;
  /** Show nothing, e.g. while staff are signed in as someone else. */
  skip?: boolean;
  /** After a saved choice, e.g. to reload the family's list. */
  onChange?: (athleteId: string, state: ProfileSharingState) => void;
}

const C = { ink: '#1f2937', soft: '#4b5563', line: '#d1d5db', warnBg: '#fef3c7', warnInk: '#78350f', bad: '#b91c1c' };
const button: React.CSSProperties = {
  minHeight: 44, padding: '10px 16px', borderRadius: 8, border: `1px solid ${C.ink}`, background: '#fff', color: C.ink,
  font: 'inherit', fontSize: 14, fontWeight: 600, cursor: 'pointer',
};

export function ProfileSharingCard({ apiUrl, orgId, clubName, userKey, getIdToken, skip = false, onChange }: ProfileSharingCardProps) {
  const [status, setStatus] = useState<ProfileSharingStatus | null>(null);
  const [declined, setDeclined] = useState<Record<string, true>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ athleteId: string; message: string } | null>(null);
  // The account and club on the screen: an answer that arrives after either changed is dropped.
  const shown = useRef('');
  const key = `${apiUrl}|${orgId}|${userKey || ''}|${skip}`;
  shown.current = key;

  useEffect(() => {
    let cancelled = false;
    setStatus(null);
    setDeclined({});
    setBusy(null);
    setFailed(null);
    if (skip || !userKey) return undefined;
    (async () => {
      const token = await getIdToken().catch(() => null);
      if (!token || cancelled) return;
      const s = await fetchProfileSharing(apiUrl, token, orgId);
      if (!cancelled) setStatus(s);
    })();
    return () => { cancelled = true; };
    // getIdToken is usually an inline arrow; the account (userKey) is what should re-read.
  }, [key]);

  const choose = useCallback(async (athleteId: string, wordingVersion: string | null) => {
    const from = key;
    setBusy(athleteId);
    setFailed(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('You are signed out. Sign in again to continue.');
      const state = await chooseProfileSharing(apiUrl, token, orgId, athleteId, wordingVersion);
      if (shown.current !== from) return;
      setStatus((s) => (s ? { ...s, children: s.children.map((c) => (c.athleteId === athleteId ? { ...c, state } : c)) } : s));
      setDeclined(({ [athleteId]: _gone, ...rest }) => rest);
      onChange?.(athleteId, state);
    } catch (err: any) {
      if (shown.current === from) setFailed({ athleteId, message: err?.message || 'Could not save your choice. Please try again.' });
    } finally {
      if (shown.current === from) setBusy(null);
    }
  }, [key, getIdToken, apiUrl, orgId, onChange]);

  if (!status || status.children.length === 0) return null;
  const { wording } = status;

  const stateText = (c: ProfileSharingChild) => {
    if (c.state === 'shared') return `${clubName} can see this profile.`;
    if (c.state === 'already_at_club') return `${clubName} already has this profile. Contact the club to change that.`;
    if (c.state === 'withdrawn') return `You stopped sharing. ${clubName} can no longer see this profile.`;
    return declined[c.athleteId] ? `Not shared. ${clubName} cannot see this profile.` : 'Not shared. You have not chosen yet.';
  };

  return (
    <section aria-labelledby="proslot-profile-sharing-title"
      style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: 20, background: '#fff', color: C.ink, fontFamily: 'inherit', textAlign: 'left' }}>
      <h2 id="proslot-profile-sharing-title" style={{ margin: 0, fontSize: 18, fontWeight: 700, color: C.ink }}>{fillClubName(wording.title, clubName)}</h2>
      {wording.final !== true && (
        <p style={{ margin: '12px 0 0', padding: '8px 12px', borderRadius: 8, background: C.warnBg, color: C.warnInk, fontSize: 13 }}>
          Draft wording for review. Not final.
        </p>
      )}
      <p style={{ margin: '12px 0 0', fontSize: 14, lineHeight: 1.5, color: C.soft }}>{fillClubName(wording.body, clubName)}</p>
      <ul style={{ listStyle: 'none', margin: '16px 0 0', padding: 0 }}>
        {status.children.map((c) => {
          const name = [c.firstName, c.lastName].filter(Boolean).join(' ') || 'Your child';
          const saving = busy === c.athleteId;
          const off = busy !== null;
          const look = { ...button, opacity: off ? 0.6 : 1, cursor: off ? 'default' : 'pointer' };
          return (
            <li key={c.athleteId} style={{ borderTop: `1px solid ${C.line}`, padding: '16px 0' }}>
              <div data-tracer-mask style={{ fontSize: 15, fontWeight: 600 }}>{name}</div>
              <p role="status" style={{ margin: '4px 0 0', fontSize: 14, color: C.soft }}>{saving ? 'Saving…' : stateText(c)}</p>
              {failed?.athleteId === c.athleteId && <p role="alert" style={{ margin: '8px 0 0', fontSize: 14, color: C.bad }}>{failed.message}</p>}
              {c.state !== 'already_at_club' && (
                <div data-tracer-mask style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
                  {c.state === 'shared' ? (
                    <button type="button" disabled={off} aria-label={`${wording.withdraw}: ${name}`} style={look} onClick={() => { void choose(c.athleteId, null); }}>{wording.withdraw}</button>
                  ) : (
                    <>
                      <button type="button" disabled={off} aria-label={`${wording.agree}: ${name}`} style={look} onClick={() => { void choose(c.athleteId, wording.version); }}>{wording.agree}</button>
                      {c.state === 'not_shared' && !declined[c.athleteId] && (
                        <button type="button" disabled={off} aria-label={`${wording.decline}: ${name}`} style={look} onClick={() => setDeclined((d) => ({ ...d, [c.athleteId]: true }))}>{wording.decline}</button>
                      )}
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default ProfileSharingCard;
