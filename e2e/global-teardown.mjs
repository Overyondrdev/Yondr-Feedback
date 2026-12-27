// After every run: give the staging lock back (it also expires by itself after 30 minutes).
import { releaseLock } from './helpers.mjs';

export default async function globalTeardown() {
  await releaseLock();
}
