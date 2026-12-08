// Asset review, the human workflow (owner's decisions, 7 Dec 2026: "for now, until we get the tool working how we
// need it to work, allow everyone to see everyones comments and feedback. We will create a hierarchy later. Only admins
// and owners can approve. Owners can publish and we need to define what publish means for the asset because most assets
// will need human interaction on the feedback"). README "Asset review".
//
//   Visibility  a setting per portal (`review_visibility_<project>`): `everyone` (default) = every signed-in person
//               sees every comment on that portal's assets (read, reply, react); `own` = the earlier rule (the
//               portal's admins and owners see all, everyone else their own, mentions and assignments).
//   Comments    handled by people, not by the code-oriented owner decisions: Assign to… (one person, emailed, sees
//               "Assigned to you") and the states Open → In progress → Done, or Won't change (a reason the author
//               sees). The portal's admins and owners (and the tool's admins) assign and set any state; the assignee
//               marks In progress or Done; the author resolves their own (Done) and reopens it.
//   Review      In review → Changes requested → (a designer uploads a new version; open comments are carried
//               forward) → In review → Approved (admins and owners) → Published (owners).
//   Publish     only when Approved, owners only, one confirmed step. It FREEZES the review here: who approved, who
//               published, when, which version, how many comments were still open ("Publish anyway" is recorded);
//               every comment on the asset becomes read-only history. The portal then publishes the asset itself
//               (the Asset Library: the approved version becomes the official asset, downloadable, open-for-feedback
//               off). "Reopen review" (owners) starts a new round on a new version.
import { PORTALS } from './portals.js';
import { getSettings } from './settings.js';

export const COMMENT_STATES = ['open', 'in_progress', 'done', 'wont_change'];
// Statuses that count as "still open" when publishing (anything not closed).
export const CLOSED = ['done', 'wont_do', 'later', 'rejected', 'already_fixed'];
export const isPortal = (project) => Object.prototype.hasOwnProperty.call(PORTALS, project || '');
/** A comment on one of a portal's assets (the asset review), as opposed to feedback about a site or tool. */
export const isAssetComment = (fb) => !!fb && !!fb.asset && isPortal(fb.project || fb.site);
export const visibilityKey = (project) => `review_visibility_${project}`;

/** 'everyone' | 'own' for a project's asset comments (never 'everyone' for projects that aren't portals). */
export async function reviewVisibility(env, project) {
  if (!isPortal(project)) return 'own';
  const s = await getSettings(env.DB);
  return s[visibilityKey(project)] === 'own' ? 'own' : 'everyone';
}

/**
 * Who may move a comment to which state. Pure.
 * @param who { manage, assignee, author }  manage = the tool's admins, or the portal's admins and owners
 * @returns null if allowed, otherwise [status, message]
 */
export function stateProblem(who, from, to, reason) {
  if (!COMMENT_STATES.includes(to)) return [400, 'Choose Open, In progress, Done or Won’t change.'];
  if (to === 'wont_change' && String(reason || '').trim().length < 3) return [400, 'Say briefly why it won’t change: the author sees it.'];
  const isOpen = !CLOSED.includes(from);
  if (to === 'open' && isOpen && from !== 'in_progress') return [400, 'It is already open.'];
  if (to === 'in_progress' && from === 'in_progress') return [400, 'It is already in progress.'];
  if (to === 'done' && from === 'done') return [400, 'It is already done.'];
  if (who.manage) return null;
  // The assignee moves it on, back to Open from In progress, and reopens what they resolved (owner, 8 Dec 2026).
  if (who.assignee && (((to === 'in_progress' || to === 'done') && isOpen) || (to === 'open' && (from === 'in_progress' || from === 'done')))) return null;
  if (who.author && ((to === 'done' && isOpen) || (to === 'open' && from === 'done'))) return null;
  return [403, who.assignee ? 'You can mark it In progress or Done, or reopen it.' : who.author ? 'You can resolve your comment, or reopen it once resolved.' : 'Only the brand team and the person it is assigned to can change this.'];
}
/** The stored status for a comment state. Pure. */
export function statusFor(state, from) {
  if (state === 'open') return from === 'new' ? 'new' : 'reviewing';
  if (state === 'in_progress') return 'in_progress';
  if (state === 'done') return 'done';
  return 'wont_do';
}

/**
 * May this asset's review be published now? Pure.
 * @returns null if yes, otherwise [status, message, extra]
 */
export function publishProblem({ isOwner, review, openItems, force, version }) {
  if (!isOwner) return [403, 'Only owners can publish.'];
  if (!review || review.state !== 'approved') return [409, review && review.state === 'published' ? 'It is already published.' : 'Publish needs the review state Approved first.'];
  if (review.version && version && review.version !== version) return [409, 'A different version was approved. Approve the current version first.'];
  if (openItems.length && !force) return [409, `${openItems.length} comment${openItems.length === 1 ? ' is' : 's are'} still open or in progress. Resolve ${openItems.length === 1 ? 'it' : 'them'}, or choose Publish anyway.`, { open: openItems }];
  return null;
}
