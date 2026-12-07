// Pinned comments: the exact spot on an asset a comment was left on (owner's request, 7 Dec 2026: "It's important that
// we know the exact spot where something was left"). README "Comments pinned to an asset".
//
// An anchor names a SURFACE (an element the page marked with data-yfb-annotate="<surface id>", usually the asset id),
// the PAGE of that surface (1 for a single image, 1 or 2 for a two-page flyer), the asset VERSION shown when the
// comment was left, and a POINT as relative coordinates (0..1 of the displayed image box, so it survives resizing),
// optionally with a small AREA (w, h, also 0..1). `ar` is the box's width / height, so the admin can draw a
// thumbnail of the right shape. Everything is optional except surface, x and y; anything else is dropped.
// Asset review (2026-12) adds one optional SHAPE drawn with the comment: `shape: 'arrow'` with its tail at (x2, y2) and
// its tip at the point (x, y), or `shape: 'pen'` with `points` [[x, y], …] (a freehand highlight, at most 80 points,
// the first one at the point). An area stays w/h as before. Shapes are only shown while their thread is open.
// Pure functions (tested by test/anchors.test.js).

export const MAX_POINTS = 80;
const SURFACE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const unit = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(+v) && +v >= 0 && +v <= 1 ? Math.round(+v * 10000) / 10000 : null;
const label = (v) => { const t = String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80); return t || null; };

/** A clean anchor, or null when it isn't one. */
export function cleanAnchor(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const surface = String(v.surface ?? '').trim();
  if (!SURFACE_RE.test(surface)) return null;
  const x = unit(v.x);
  const y = unit(v.y);
  if (x == null || y == null) return null;
  const out = { surface, page: Number.isInteger(+v.page) && +v.page >= 1 && +v.page <= 999 ? +v.page : 1, x, y };
  let w = unit(v.w);
  let h = unit(v.h);
  if (w && h) {
    w = Math.min(w, Math.round((1 - x) * 10000) / 10000);
    h = Math.min(h, Math.round((1 - y) * 10000) / 10000);
    if (w > 0 && h > 0) { out.w = w; out.h = h; }
  }
  if (!out.w && v.shape === 'arrow') {
    const x2 = unit(v.x2);
    const y2 = unit(v.y2);
    if (x2 != null && y2 != null && (x2 !== x || y2 !== y)) Object.assign(out, { shape: 'arrow', x2, y2 });
  } else if (!out.w && v.shape === 'pen' && Array.isArray(v.points)) {
    const points = v.points.slice(0, MAX_POINTS).map((p) => (Array.isArray(p) ? [unit(p[0]), unit(p[1])] : [null, null])).filter((p) => p[0] != null && p[1] != null);
    if (points.length >= 2) Object.assign(out, { shape: 'pen', points });
  }
  const version = String(v.version ?? '').trim();
  if (VERSION_RE.test(version)) out.version = version;
  const ar = Number.isFinite(+v.ar) && +v.ar > 0.05 && +v.ar < 20 ? Math.round(+v.ar * 1000) / 1000 : null;
  if (ar) out.ar = ar;
  const l = label(v.label);
  if (l) out.label = l;
  return out;
}

const pct = (n) => `${Math.round(n * 100)}%`;
/** "top-left", "centre", "bottom-right"… for a point. */
export function regionOf(x, y) {
  const v = y < 1 / 3 ? 'top' : y < 2 / 3 ? 'middle' : 'bottom';
  const h = x < 1 / 3 ? 'left' : x < 2 / 3 ? 'centre' : 'right';
  if (v === 'middle' && h === 'centre') return 'centre';
  if (v === 'middle') return `middle-${h}`;
  return h === 'centre' ? `${v}-centre` : `${v}-${h}`;
}

/** The short text the admin and the lists show: "Page 1, top-left (18%, 22%)" or "Page 2, area at centre (40%, 52%; 20% × 8%)". */
export function describeAnchor(a) {
  if (!a) return null;
  const where = a.label || `Page ${a.page || 1}`;
  const cx = a.w ? a.x + a.w / 2 : a.x;
  const cy = a.h ? a.y + a.h / 2 : a.y;
  const at = `${pct(a.x)}, ${pct(a.y)}`;
  if (a.shape === 'arrow') return `${where}, arrow to ${regionOf(a.x, a.y)} (${at})`;
  if (a.shape === 'pen') return `${where}, highlight at ${regionOf(a.x, a.y)} (${at})`;
  return a.w && a.h
    ? `${where}, area at ${regionOf(cx, cy)} (${at}; ${pct(a.w)} × ${pct(a.h)})`
    : `${where}, ${regionOf(cx, cy)} (${at})`;
}
