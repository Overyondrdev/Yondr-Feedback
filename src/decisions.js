// Owner decisions on a feedback item (owner's decision, 4 Dec 2026):
//   "as an owner I need the ability to have the system implement feedback from the feedback widget, deny feedback, leave
//    it for later, and reject feedback. The implementation needs to be seamless. If the feedback is ambiguous then the
//    owner should be prompted with questions t make it perfect."
//
// POST /api/feedback/:id/decision { action, ... }   OWNERS ONLY (admins and staff get 403), CSRF as every change.
//   implement  The system builds it. The item goes to Yondr Ops (POST /api/autofix/implement, X-Ops-Token, no personal
//              data), which checks whether it is clear enough to build: if not, 1–4 questions come back and are shown on
//              the item; the owner's answers (answers: [{ id, answer }]) go back with the next call. Once clear, Ops opens
//              the GitHub issue, the builder makes a pull request, the owner approves it in Ops, and the item is Done when
//              it is live. Progress comes back as Ops "progress" events (src/opsync.js). mode "team" = "Send it to the team
//              instead" (a normal issue). Status: implementing (Planned when it went to the team).
//   deny       "We won't do this": valid but declined. Status wont_do (shown as Denied). Optional reason the author sees,
//              posted as a reply; the author gets a kind email (src/notify.js rules).
//   later      Parked: status later, out of the active queue, optional remind_on (YYYY-MM-DD; Yondr Ops reminds the
//              owners that day). Optional note (team only). No email.
//   reject     Not actionable: status rejected, a category (duplicate | spam | not_an_issue | cant_reproduce | other),
//              duplicate_of for duplicates, optional note (team only). The author gets a kind reply and email.
//   reopen     Back to New (from Later, Denied, Rejected or Already fixed).
// Before Implement, and on demand (POST /api/feedback/:id/check), the "Still valid?" check (Yondr Ops src/validity.js)
// compares the item with the repository; clearly fixed → status already_fixed (src/decide.js applyValidity).
// Every decision is in the activity log ("decided", with the owner), and closing/reopening is reported to Ops as before.
import { isStaging } from './staging.js';
import { OPS_URL, opsPayload, redact } from './ops.js';
import { stagingValidity } from './decide.js';

export const DECISIONS = ['implement', 'deny', 'later', 'reject', 'reopen'];
// Statuses only an owner may set (Implement only through its own flow).
export const OWNER_STATUSES = ['wont_do', 'later', 'rejected', 'implementing', 'already_fixed'];
export const REJECT_CATEGORIES = { duplicate: 'Duplicate', spam: 'Spam', not_an_issue: 'Not an issue', cant_reproduce: 'Can’t reproduce', other: 'Other' };
// What the author reads when an item is rejected (kind and plain; the owner's note stays with the team).
export const REJECT_REPLY = {
  duplicate: 'Thanks for this. Someone has already raised the same thing, so we’re following it up there.',
  spam: 'We’ve closed this one, as it doesn’t look like feedback we can act on.',
  not_an_issue: 'Thanks for flagging this. We looked into it, and it’s working as intended, so we’ve closed it.',
  cant_reproduce: 'Thanks for this. We tried, but couldn’t make it happen on our side. If you see it again, reply here with what you did just before, and we’ll take another look.',
  other: 'Thanks for this. We’ve looked at it and closed it.',
};
export const DENY_REPLY = 'Thanks for this. We’ve looked at it carefully and decided not to go ahead with it.';
// Ops states that mean the item is being built, and what the item's status becomes for each.
export const BUILDING = ['queued', 'building', 'awaiting_approval', 'publishing', 'under_way'];
// "live" is Ops confirming a verified fix it already reported (event "verified" makes the item live; see applyProgress).
export const PROGRESS_STATES = ['queued', 'building', 'awaiting_approval', 'publishing', 'failed', 'cancelled', 'with_team', 'live'];
export const PROMPT_STATES = ['questions', 'forbidden', 'no_workflow', 'needs_workflow_update', 'no_repo', 'switched_off', 'changed'];

const clip = (s, n) => String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, n);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Validate a decision request. Pure. today: YYYY-MM-DD. Returns { decision } or { error }. */
export function validDecision(b, { today }) {
  if (!b || typeof b !== 'object') return { error: 'Send a JSON object.' };
  const action = b.action;
  if (!DECISIONS.includes(action)) return { error: `action must be one of: ${DECISIONS.join(', ')}.` };
  const d = { action, note: clip(b.note, 2000) || null };
  if (action === 'deny') d.reason = clip(b.reason, 2000) || null;
  if (action === 'later') {
    const on = b.remind_on == null || b.remind_on === '' ? null : String(b.remind_on);
    if (on && (!DATE.test(on) || Number.isNaN(Date.parse(on + 'T00:00:00Z')))) return { error: 'remind_on must be a date (YYYY-MM-DD).' };
    if (on && on < today) return { error: 'Pick a reminder date from today on.' };
    if (on && Date.parse(on) - Date.parse(today) > 2 * 366 * 86_400_000) return { error: 'Pick a reminder date within two years.' };
    d.remind_on = on;
  }
  if (action === 'reject') {
    if (!Object.prototype.hasOwnProperty.call(REJECT_CATEGORIES, b.category)) return { error: `Choose why: ${Object.keys(REJECT_CATEGORIES).join(', ')}.` };
    d.category = b.category;
    d.duplicate_of = b.category === 'duplicate' && Number.isInteger(Number(b.duplicate_of)) && Number(b.duplicate_of) > 0 ? Number(b.duplicate_of) : null;
  }
  if (action === 'implement') {
    d.mode = b.mode === 'team' ? 'team' : 'check';
    d.reason = ['forbidden', 'no_workflow', 'needs_workflow_update', 'no_repo', 'switched_off'].includes(b.reason) ? b.reason : null;
    d.answers = (Array.isArray(b.answers) ? b.answers : []).slice(0, 4)
      .map((a) => ({ id: clip(a && a.id, 10), answer: clip(a && a.answer, 1000) })).filter((a) => a.id && a.answer);
    d.confirmed = b.confirmed === true;
    d.validity_ack = b.validity_ack === true; // "Implement anyway" after the check said the page changed
  }
  return { decision: d };
}

/**
 * What a deny / later / reject / reopen does to an item. Pure.
 * @returns { status, sets: { column: value }, reply: string|null (public, the author sees it), internal: string|null }
 */
export function decisionEffect(item, d, { by, now }) {
  const base = { decided_by: by, decided_at: now };
  if (d.action === 'deny') {
    return { status: 'wont_do', sets: { ...base, decision_reason: d.reason, reject_category: null, duplicate_of: null, remind_on: null },
      reply: d.reason || DENY_REPLY, internal: d.note };
  }
  if (d.action === 'later') {
    return { status: 'later', sets: { ...base, remind_on: d.remind_on }, reply: null,
      internal: [d.remind_on ? `Parked until ${d.remind_on}.` : 'Parked (no reminder date).', d.note].filter(Boolean).join(' ') };
  }
  if (d.action === 'reject') {
    const dup = d.duplicate_of ? ` (see #${d.duplicate_of})` : '';
    return { status: 'rejected', sets: { ...base, reject_category: d.category, duplicate_of: d.duplicate_of, decision_reason: null, remind_on: null },
      reply: REJECT_REPLY[d.category].replace(/ there\.$/, ` there${dup}.`), internal: d.note };
  }
  // reopen
  return { status: 'new', sets: { ...base, remind_on: null }, reply: null, internal: d.note || 'Reopened.' };
}

/** The item's status for an Implement answer from Ops. null = unchanged. Pure. */
export function statusForImplement(state, current) {
  if (BUILDING.includes(state)) return current === 'implementing' ? null : 'implementing';
  if (state === 'with_team' || state === 'failed') return current === 'planned' ? null : 'planned';
  return null;
}

/** What Ops gets for an Implement: the usual redacted report, the section, the owner's answers. No personal data. Pure. */
export function implementPayload(item, attachments, { answers = [], note = null, interpretation = null, confirmed = false, round = 0, mode = 'check', reason = null } = {}) {
  const section = item.section || null;
  return {
    ...opsPayload(item, attachments, 'implement'),
    section: section ? { heading: redact(clip(section.heading, 120)) || null, trail: (section.trail || []).map((t) => redact(clip(t, 120))).slice(0, 6) } : null,
    answers: answers.map((a) => ({ question: redact(clip(a.question, 300)), answer: redact(clip(a.answer, 1000)) })),
    note: note ? redact(clip(note, 1000)) : null,
    interpretation: interpretation ? redact(clip(interpretation, 600)) : null,
    confirmed: !!confirmed, round, mode, ...(reason ? { reason } : {}),
  };
}

/** Ask Yondr Ops (synchronously: the owner is waiting for the questions). Returns { status, body }. */
export async function askOps(env, payload) {
  if (!env.OPS_INGEST_TOKEN) return { status: 503, body: { error: 'Yondr Ops isn’t connected to this tool yet (OPS_INGEST_TOKEN), so Implement can’t run. Deny, Later and Reject still work.' } };
  try {
    const res = await fetch(OPS_URL + '/api/autofix/implement', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ops-token': env.OPS_INGEST_TOKEN, 'user-agent': 'yondr-feedback' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { status: 502, body: { error: `Yondr Ops answered ${res.status}${body && body.error ? `: ${body.error}` : ''}. Try again in a minute.` } };
    return { status: 200, body };
  } catch (e) {
    return { status: 502, body: { error: 'Yondr Ops didn’t answer in time. Try again in a minute.' } };
  }
}

// ------------------------------------------------------------------ staging: a stand-in for Ops (fictional data only)
// Staging never talks to Ops. This plays its part so the whole flow can be tried and tested end to end: a short or vague
// request (or one containing "vague") gets two questions; "sign-in" is a forbidden area; otherwise it is queued. The
// Ops simulator on /__staging/ then moves it on (building → ready for approval → live).
export function stagingImplement(payload) {
  const text = `${payload.title || ''} ${payload.message || ''}`;
  if (payload.mode === 'team') return { ok: true, state: 'with_team', issue_url: null, message: 'Sent to the team (staging: no issue is opened).' };
  // "Still valid?" first, as Ops does.
  const validity = payload.round < 1 && !payload.answers.length && !payload.validity_ack ? stagingValidity(payload) : null;
  if (validity) {
    if (validity.result === 'fixed') return { ok: true, state: 'already_fixed', validity, message: `This looks already fixed: ${validity.summary}` };
    if (validity.result === 'changed') return { ok: true, state: 'changed', validity, message: `${validity.summary} Implement anyway?` };
  }
  const vague = /\bvague\b|\b(nicer|better|off|pop)\b/i.test(text) || text.trim().split(/\s+/).length < 8;
  if (vague && payload.round < 1 && !payload.answers.length) {
    return { ok: true, state: 'questions', round: 1, validity, message: 'A few quick questions, so it’s built exactly right.',
      interpretation: 'Tidy up the part of the test page this feedback is about.',
      questions: [
        { id: 'q1', text: 'What should change?', options: ['The heading', 'The spacing', 'The text', 'The button'] },
        { id: 'q2', text: 'How should it look when it’s done?', options: ['Like the section above it', 'Bigger and easier to read'] },
      ],
      estimate: { usd: 2, line: 'About $2.00 (most runs cost less). Staging: nothing is spent.' } };
  }
  if (/sign[- ]?in|log[- ]?in|password/i.test(text) && payload.mode !== 'team') {
    return { ok: true, state: 'forbidden', message: 'This needs a change the automatic builder can’t make (it touches sign-in). Send it to the team instead?' };
  }
  return { ok: true, state: 'queued', validity, autofix_id: 9000 + payload.feedback_id, message: 'Queued (staging: use the Ops simulator on /__staging/ to move it on).',
    estimate: { usd: 2, line: 'About $2.00 (most runs cost less). Staging: nothing is spent.' } };
}

export const callImplement = (env, payload) => (isStaging(env) ? Promise.resolve({ status: 200, body: stagingImplement(payload) }) : askOps(env, payload));
