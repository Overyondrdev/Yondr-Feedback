// Roles from Yondr Ops (owner's decision, 4 Dec 2026: "ops should have control over the entire site and all portals and
// profiles"). Ops → People & roles shows everyone's role in every portal and lets OWNERS change them there; each portal
// changes its OWN roles with its OWN rules. Ops never writes this database.
//
//   GET /api/ops/roles   the roles this tool has and who holds them
//   PUT /api/ops/roles   { email, role }  role: 'owner' | 'admin' | null (= no role: removed from the admin list)
//
// Who: the signed-in person's own Yondr session (Ops forwards only the yondr_session cookie, over its service binding),
// and only an OWNER of this tool (= an Ops owner: one admin list). Admins and staff get 403.
// CSRF: PUT needs X-Yondr-Feedback: 1 and Origin https://ops.overyondrdev.com (./http.js; the one origin accepted on
// staging as well, for this path only, so the end-to-end tests can play Ops).
// Never locks anyone out: nobody changes their own role from Ops, and the last owner can't be demoted or removed.
// Every change is in the activity log with "via": "ops".
import { roleOf } from './auth.js';
import { adminChangeProblem } from './api.js';

export const OPS_ROLES_PATH = '/api/ops/roles';
export const OPS_ORIGIN = 'https://ops.overyondrdev.com';
export const ROLES = [
  { id: 'admin', label: 'Admin', admin: true },
  { id: 'owner', label: 'Owner', admin: true },
];
const HINT = 'Admins use Ops and the feedback admin. Only owners can make owners; there is always at least one owner.';

const now = () => new Date().toISOString();
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const err = (status, error) => json({ error }, status);

async function people(env) {
  const { results } = await env.DB.prepare('SELECT email, role, added_by, added_at FROM admins ORDER BY role DESC, email').all();
  return results.map((a) => ({ email: a.email, name: null, role: a.role, locked: null, granted_by: a.added_by || null, granted_at: a.added_at || null }));
}

/** Why this change may not happen, as [status, message], or null. Pure (tests). */
export function opsRoleProblem({ actorEmail, targetEmail, current, next, owners }) {
  if (targetEmail === actorEmail) return [403, 'You can’t change your own role from Ops. Ask another owner.'];
  if (next !== null && !ROLES.some((r) => r.id === next)) return [400, 'Choose Admin, Owner or No role.'];
  if (current === 'owner' && next !== 'owner' && owners <= 1) return [409, 'This is the last owner. Make someone else an owner first.'];
  return null;
}

export async function opsRoles(request, env, user) {
  const actorRole = await roleOf(env.DB, user.email);
  if (actorRole !== 'owner') return err(403, 'Only owners of the feedback tool can manage its roles from Ops.');
  if (request.method === 'GET') return json({ portal: 'feedback', roles: ROLES, none_label: 'No role', hint: HINT, people: await people(env) });
  if (request.method !== 'PUT') return err(405, 'Method not allowed');

  const b = await request.json().catch(() => ({}));
  const email = String(b.email || '').trim().toLowerCase();
  const next = b.role === null || b.role === '' || b.role === undefined ? null : String(b.role);
  // The feedback tool's own admin rules (@overyondr.com only, owner rules), then the Ops-path rules.
  const current = /^[^@\s]+@overyondr\.com$/.test(email) ? await roleOf(env.DB, email) : null;
  const base = adminChangeProblem({ method: next ? 'POST' : 'DELETE', actorRole, actorEmail: user.email, targetEmail: email, targetRole: current });
  if (base) return err(base[0], base[1]);
  const owners = (await env.DB.prepare("SELECT COUNT(*) AS n FROM admins WHERE role = 'owner'").first()).n;
  const problem = opsRoleProblem({ actorEmail: user.email, targetEmail: email, current, next, owners });
  if (problem) return err(problem[0], problem[1]);
  if (current === next) return json({ ok: true, changed: false, people: await people(env) });

  if (next) {
    await env.DB.prepare('INSERT INTO admins (email, role, added_by, added_at) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET role = excluded.role, added_by = excluded.added_by, added_at = excluded.added_at')
      .bind(email, next, user.email, now()).run();
  } else {
    // One statement: two owners removing each other at once can't leave nobody in charge.
    const r = await env.DB.prepare(`DELETE FROM admins WHERE email = ? AND (role <> 'owner' OR (SELECT COUNT(*) FROM admins WHERE role = 'owner') > 1)`).bind(email).run();
    if (!Number(r.meta && r.meta.changes)) return err(409, 'This is the last owner. Make someone else an owner first.');
  }
  await env.DB.prepare('INSERT INTO activity (feedback_id, actor, action, detail, created_at) VALUES (NULL, ?, ?, ?, ?)')
    .bind(user.email, next ? 'admin_added' : 'admin_removed', JSON.stringify({ email, role: next || undefined, from: current, via: 'ops' }), now()).run();
  return json({ ok: true, changed: true, people: await people(env) });
}
