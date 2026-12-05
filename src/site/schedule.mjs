// When a Site's CI Worker runs the scheduled security check
// (infra/ci/security.ts, gq-platform ADR 0017): its wrangler.jsonc cron.

import { createHash } from "node:crypto";

/**
 * The daily cron, in UTC: a minute between 03:00 and 04:59 that the
 * project's name picks, so the fleet's Sites don't all ask Ploi at once.
 */
export function securityCheckSchedule(project) {
  const slot = createHash("sha256").update(String(project)).digest().readUInt32BE(0) % 120;
  return `${slot % 60} ${3 + Math.floor(slot / 60)} * * *`;
}
