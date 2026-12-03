#!/usr/bin/env node
// Guard rails for the staging twin (run by `npm run check` and CI). Fails if:
//   - the PRODUCTION config (top level of wrangler.jsonc) has STAGING, STAGING_TEST_JWK or STAGING_TEST_PRIVATE_JWK
//     (they turn on the test sign-in, so production must never have them), or
//   - the staging environment could touch production: same Worker name, host, database or bucket, email turned on,
//     or workers_dev / preview_urls not false.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseJsonc, stagingProblems } from './staging-rules.mjs';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = stagingProblems(parseJsonc(readFileSync(process.argv[2] || 'wrangler.jsonc', 'utf8')));
  if (problems.length) {
    console.error(problems.map((x) => '✗ ' + x).join('\n'));
    process.exit(1);
  }
  console.log('check-staging: production has no staging settings; staging is separate from production');
}
