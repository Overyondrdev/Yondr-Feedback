// Before every run: take the staging lock (another suite may be using this twin), then empty staging and recreate the
// test people (no sample items, so counts are exact).
import { claimLock, reset } from './helpers.mjs';

export default async function globalSetup() {
  console.log('staging lock:', await claimLock());
  console.log('staging reset:', await reset(false));
}
