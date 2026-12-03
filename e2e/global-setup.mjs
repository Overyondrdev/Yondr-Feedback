// Before every run: empty staging and recreate the test people (no sample items, so counts are exact).
import { reset } from './helpers.mjs';

export default async function globalSetup() {
  console.log('staging reset:', await reset(false));
}
