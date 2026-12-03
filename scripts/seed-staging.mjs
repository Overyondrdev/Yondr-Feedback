// Leave staging with the fictional sample data (test people + a few sample items): POST /__staging/reset {"seed": true}
// with a staging CI key. Usage: STAGING_TEST_SESSION_KEY=... npm run seed:staging
// Only ever talks to a staging-*.overyondrdev.com host.
const BASE = (process.env.STAGING_URL || 'https://staging-feedback.overyondrdev.com').replace(/\/+$/, '');
if (!/^https:\/\/staging-[\w-]+\.overyondrdev\.com$/.test(BASE)) throw new Error(`${BASE} is not a staging host`);
const KEY = process.env.STAGING_TEST_SESSION_KEY;
if (!KEY) throw new Error('set STAGING_TEST_SESSION_KEY (a staging CI key; README "Staging")');
const res = await fetch(BASE + '/__staging/reset', { method: 'POST', headers: { 'x-staging-key': KEY, 'content-type': 'application/json' }, body: '{"seed":true}' });
console.log('seed:staging', res.status, await res.text());
if (!res.ok) process.exit(1);
