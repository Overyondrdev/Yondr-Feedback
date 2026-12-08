// Tool settings, stored in the D1 `settings` table and changed by owners in the admin (People & access → Settings).
//   page_visibility  own   (default) staff see only their own feedback, as before.
//                    staff the widget's "On this page" tab shows everyone's feedback on the same page or item: title,
//                          message, type, status, votes and the author's name from the people directory (never an email
//                          address), and staff can +1 an item instead of sending the same thing again.
//   review_visibility_<portal>  everyone (default) every signed-in person sees every comment on that portal's assets
//                    (asset review; owner's decision, 7 Dec 2026: "for now … allow everyone to see everyones comments
//                    and feedback. We will create a hierarchy later"); own: the portal's admins and owners see all,
//                    everyone else their own, threads they were mentioned in and comments assigned to them.
import { PORTALS } from './portals.js';

export const SETTINGS = {
  page_visibility: { values: ['own', 'staff'], default: 'own' },
  ...Object.fromEntries(Object.keys(PORTALS).map((p) => [`review_visibility_${p}`, { values: ['everyone', 'own'], default: 'everyone' }])),
};

/** All settings, with defaults for the ones never set. */
export async function getSettings(db) {
  const out = Object.fromEntries(Object.entries(SETTINGS).map(([k, v]) => [k, v.default]));
  const { results } = await db.prepare('SELECT key, value FROM settings').all();
  for (const r of results) if (SETTINGS[r.key] && SETTINGS[r.key].values.includes(r.value)) out[r.key] = r.value;
  return out;
}

/** Validate a change: { key, value } or { error }. Pure. */
export function validSetting(key, value) {
  const s = SETTINGS[key];
  if (!s) return { error: `Unknown setting ${key}.` };
  if (!s.values.includes(value)) return { error: `${key} must be one of: ${s.values.join(', ')}.` };
  return { key, value };
}

export async function setSetting(db, key, value, actor) {
  await db.prepare(`INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(key, value, actor, new Date().toISOString()).run();
}
