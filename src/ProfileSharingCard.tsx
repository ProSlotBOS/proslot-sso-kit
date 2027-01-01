/**
 * @proslotbosllc/sso-kit — <ProfileSharingCard />
 *
 * Where a club asks for it, a parent chooses, child by child, whether the club may see the child's shared profile. The
 * family can use the club either way; this card says so and never stands in the way of anything.
 *
 *   <ProfileSharingCard
 *     apiUrl={API_URL}
 *     orgId="yourorgid"
 *     userKey={user?.uid}                         // the uid of the account on the screen: nothing is sent as any other
 *     getIdToken={() => auth.currentUser?.getIdToken() ?? Promise.resolve(null)}
 *     skip={isImpersonating}                      // staff "Log In As": the choice is the parent's own
 *   />
 *
 * It renders nothing unless the server says this club asks (`enabled`) and the person has children on their account, so a
 * site can mount it before any club is switched on. The wording is the server's, club name included, shown as it came and sent
 * back by version and hash with the choice, so what is recorded is what was on the screen. Nothing is chosen in advance, and
 * "Do not share" is as easy to press as "Share". Styles are inline, so it looks the same whatever CSS the site uses.
 *
 * What it reads and saves, and what it says when an answer is lost, is ./profileSharingSession.ts.
 */

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NOTHING, ROW, createProfileSharingSession } from './profileSharingSession.js';
import type { ProfileSharingChild, ProfileSharingRow, ProfileSharingState, ProfileSharingView } from './profileSharingSession.js';

export interface ProfileSharingCardProps {
  apiUrl: string;
  /** The organization the choice is about: the site's own. */
  orgId: string;
  /** The signed-in account's uid; null or undefined when signed out. */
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
/** What a row says of where things stand. Only what the server confirmed, and nothing about what a club keeps of its own. */
export function profileSharingText(child: Pick<ProfileSharingChild, 'state' | 'revision'>, row: ProfileSharingRow, club: string, saving = false): string {
  if (saving) return 'Saving…';
  if (row.unsure) return 'We could not confirm whether that was saved. It may still go through. Wait half a minute and check again.';
  if (child.state === 'shared') return `Shared with ${club}.`;
  if (child.state === 'already_at_club') return `${club} already has this profile. Contact the club to change that.`;
  if (child.state === 'withdrawn') return `Sharing with ${club} was stopped.`;
  // A choice was made before, and the club has since taken the child off.
  return row.declined || child.revision > 0 ? `Not shared with ${club}.` : 'Not shared. You have not chosen yet.';
}

export function ProfileSharingCard(props: ProfileSharingCardProps) {
  const { apiUrl, orgId, userKey, skip = false } = props;
  if (skip || !userKey) return null;
  // Another account or club is another card, from the first render: nothing of the last one is on the screen or still saving.
  return <OneFamilysCard key={JSON.stringify([apiUrl, orgId, userKey])} {...props} userKey={userKey} />;
}

const useCommitEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect; // a layout effect warns in a prerender

/** How a child is named on the card: by their birthday too where two have one name. */
const nameOf = (c: ProfileSharingChild) => ([c.firstName, c.lastName].filter(Boolean).join(' ').trim() || 'Your child')
  + (c.born ? `, born ${c.born}` : c.born === null ? ', no birthday on file' : '');

function OneFamilysCard({ apiUrl, orgId, userKey, getIdToken, onChange }: ProfileSharingCardProps & { userKey: string }) {
  const [view, setView] = useState<ProfileSharingView>(NOTHING);
  const session = useRef<ReturnType<typeof createProfileSharingSession> | null>(null);
  const latest = useRef({ getIdToken, onChange }); // usually inline arrows
  latest.current = { getIdToken, onChange };

  // Ended as the card leaves the screen, not some time after: nothing of the last account is sent once another is shown.
  useCommitEffect(() => {
    const s = createProfileSharingSession({
      apiUrl, orgId, uid: userKey, onView: setView,
      getIdToken: () => latest.current.getIdToken(),
      onChange: (athleteId, state) => latest.current.onChange?.(athleteId, state),
    });
    session.current = s;
    setView(NOTHING);
    void s.load();
    // The other parent, or this one on another device, may have chosen since.
    const onLook = () => { if (document.visibilityState === 'visible') void s.load(); };
    window.addEventListener('pageshow', onLook);
    document.addEventListener('visibilitychange', onLook);
    return () => {
      window.removeEventListener('pageshow', onLook);
      document.removeEventListener('visibilitychange', onLook);
      s.end();
    };
  }, [apiUrl, orgId, userKey]);

  const { status, rows } = view;
  if (!status || status.children.length === 0) return null;
  const { wording } = status;

  return (
    <section aria-labelledby="proslot-profile-sharing-title"
      style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: 20, background: '#fff', color: C.ink, fontFamily: 'inherit', textAlign: 'left' }}>
      <h2 id="proslot-profile-sharing-title" style={{ margin: 0, fontSize: 18, fontWeight: 700, color: C.ink }}>{wording.title}</h2>
      {wording.final !== true && (
        <p style={{ margin: '12px 0 0', padding: '8px 12px', borderRadius: 8, background: C.warnBg, color: C.warnInk, fontSize: 13 }}>
          Draft wording for review. Not final.
        </p>
      )}
      <p style={{ margin: '12px 0 0', fontSize: 14, lineHeight: 1.5, color: C.soft }}>{wording.body}</p>
      <ul style={{ listStyle: 'none', margin: '16px 0 0', padding: 0 }}>
        {status.children.map((c) => {
          const id = c.athleteId;
          const row = rows[id] || ROW;
          const name = nameOf(c);
          const shown = { version: wording.version, textHash: wording.textHash, revision: c.revision, shownAs: c.shownAs };
          const press = (label: string, act: () => void, aside = false) => (
            <button key={label} type="button" disabled={view.busy} aria-label={`${label}: ${name}`} onClick={act}
              style={{ ...button, ...(aside ? { marginLeft: 'auto' } : {}), opacity: view.busy ? 0.6 : 1, cursor: view.busy ? 'default' : 'pointer' }}>{label}</button>
          );
          const share = press(wording.agree, () => { void session.current?.choose(id, 'share', shown); });
          // Not where the button for sharing was: a slow second click must not end what the first began.
          const stop = press(wording.withdraw, () => { void session.current?.choose(id, 'stop', shown); }, true);
          const decline = press(wording.decline, () => { void session.current?.decline(id); });
          const choices = ((): React.ReactNode[] => {
            if (row.unsure) return [press('Check again', () => { void session.current?.check(id); }), ...(c.state === 'shared' ? [stop] : [])];
            if (c.state === 'already_at_club') return [];
            if (c.state === 'shared') return [stop];
            if ((c.state === 'withdrawn' || row.declined) && !row.reopened) return [press('Change your choice', () => { void session.current?.reopen(id); })];
            // Asked again, "Do not share" comes first: it takes the place of the button just pressed.
            return row.reopened ? [decline, share] : [share, decline];
          })();
          return (
            <li key={id} style={{ borderTop: `1px solid ${C.line}`, padding: '16px 0' }}>
              <div data-tracer-mask style={{ fontSize: 15, fontWeight: 600 }}>{name}</div>
              <p role="status" style={{ margin: '4px 0 0', fontSize: 14, color: C.soft }}>{profileSharingText(c, row, wording.club, view.saving === id)}</p>
              {row.message && <p role="alert" style={{ margin: '8px 0 0', fontSize: 14, color: C.bad }}>{row.message}</p>}
              {choices.length > 0 && <div data-tracer-mask style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>{choices}</div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default ProfileSharingCard;
