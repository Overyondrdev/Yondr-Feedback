// The staging guard rails as pure functions (no Node imports), shared by scripts/check-staging.mjs and the tests.
export const STAGING_ONLY = ['STAGING', 'STAGING_TEST_JWK', 'STAGING_TEST_PRIVATE_JWK', 'STAGING_OWNER_EMAILS'];
// Secrets that must never be on staging (they would email real people or report to the live Ops).
export const NEVER_ON_STAGING = ['OPS_INGEST_TOKEN', 'RESEND_API_KEY'];

/** Parse JSON with comments and trailing commas (wrangler.jsonc). */
export function parseJsonc(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** Problems with a parsed wrangler config: string[] (empty = fine). */
export function stagingProblems(cfg) {
  const p = [];
  const vars = cfg.vars || {};
  for (const k of STAGING_ONLY) if (k in vars) p.push(`production vars must not contain ${k} (it turns on the staging test sign-in)`);
  const st = cfg.env && cfg.env.staging;
  if (!st) return [...p, 'env.staging is missing'];
  const sv = st.vars || {};
  if (sv.STAGING !== '1') p.push('env.staging.vars.STAGING must be "1"');
  if (!sv.STAGING_TEST_JWK) p.push('env.staging.vars.STAGING_TEST_JWK (public key) is missing');
  else if (/"d"\s*:/.test(sv.STAGING_TEST_JWK)) p.push('env.staging.vars.STAGING_TEST_JWK must be the PUBLIC key (it has "d")');
  else if (sv.YONDR_AUTH_PUBLIC_JWK && JSON.parse(sv.STAGING_TEST_JWK).kid === JSON.parse(sv.YONDR_AUTH_PUBLIC_JWK).kid)
    p.push('the staging test key must have its own kid');
  for (const k of [...NEVER_ON_STAGING, 'STAGING_TEST_PRIVATE_JWK', 'STAGING_OWNER_EMAILS'])
    if (k in sv) p.push(`env.staging.vars must not contain ${k}`);
  for (const k of Object.keys(vars)) if (!(k in sv) && k !== 'DEV_EMAIL') p.push(`env.staging.vars must repeat ${k} (vars are not inherited)`);
  if (st.workers_dev !== false || st.preview_urls !== false) p.push('env.staging needs workers_dev: false and preview_urls: false');
  if (st.name && st.name === cfg.name) p.push('env.staging must not use the production Worker name');
  // Staging may bind other Workers' STAGING twins only (pinned comments ask a portal's staging twin for the person's
  // role); production never binds a staging Worker.
  for (const sv of st.services || []) if (!/-staging$/.test(sv.service || '')) p.push(`env.staging may only bind staging Workers (${sv.service})`);
  for (const sv of cfg.services || []) if (/-staging$/.test(sv.service || '')) p.push(`production must not bind the staging Worker ${sv.service}`);
  const hosts = (r) => (r || []).map((x) => (typeof x === 'string' ? x : x.pattern));
  if (!hosts(st.routes).length) p.push('env.staging needs its own route');
  for (const h of hosts(st.routes)) {
    if (hosts(cfg.routes).includes(h)) p.push(`env.staging must not use the production host ${h}`);
    if (!/^staging-[a-z0-9-]+\.overyondrdev\.com$/.test(h)) p.push(`env.staging host ${h} must be staging-<name>.overyondrdev.com`);
  }
  const dbs = (c) => (c.d1_databases || []).flatMap((d) => [d.database_name, d.database_id]);
  for (const d of dbs(st)) if (dbs(cfg).includes(d)) p.push(`env.staging must not use the production database ${d}`);
  if (!dbs(st).length) p.push('env.staging needs its own database');
  const kvs = (c) => (c.kv_namespaces || []).map((k) => k.id);
  for (const k of kvs(st)) if (kvs(cfg).includes(k)) p.push(`env.staging must not use the production KV namespace ${k}`);
  if (!kvs(st).length) p.push('env.staging needs its own screenshots KV namespace');
  if (st.triggers && st.triggers.crons && st.triggers.crons.length) p.push('env.staging must not have crons');
  return p;
}
