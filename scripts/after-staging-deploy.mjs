#!/usr/bin/env node
// After `npm run deploy:staging`: ask GitHub to run the end-to-end tests against staging (workflow "E2E (staging)",
// event `staging-deployed`). Uses the GitHub CLI if it is installed and signed in; otherwise it says how to start the
// run by hand. Never fails the deploy.
import { execFileSync } from 'node:child_process';

const REPO = 'Overyondrdev/yondr-feedback';
try {
  execFileSync('gh', ['api', `repos/${REPO}/dispatches`, '-f', 'event_type=staging-deployed'], { stdio: 'pipe' });
  console.log(`Started the staging end-to-end tests: https://github.com/${REPO}/actions/workflows/e2e-staging.yml`);
} catch {
  console.log(
    `Staging is deployed. Start the end-to-end tests at https://github.com/${REPO}/actions/workflows/e2e-staging.yml ` +
      '(Run workflow), or run them here: STAGING_TEST_SESSION_KEY=... npm run e2e:staging',
  );
}
