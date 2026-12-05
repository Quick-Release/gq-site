// `gq site check`'s backup checks, in its security area (gq-platform ADR
// 0017; src/db/backups.mjs has where backups go and for how long):
//
//   db-backup         the newest dump is at most BACKUP_MAX_AGE_HOURS old, in
//                     a bucket of its own
//   db-restore-test   the newest recorded restore test passed (not ready when
//                     it failed), and is at most RESTORE_TEST_MAX_AGE_DAYS
//                     old (a warning otherwise, or when there is none)
//
// Read-only. Only names, sizes, ages and counts are reported, never a key or
// content.

import {
  BACKUP_MAX_AGE_HOURS,
  BACKUPS_KEY,
  backupsClient,
  backupsConfig,
  latestBackup,
  newest,
  RESTORE_TEST_MAX_AGE_DAYS,
  sharedBucketProblem,
} from "../db/backups.mjs";
import { messageOf, notReady, ok, warn } from "./readiness.mjs";

const SECURITY_AREA = "security";
const THROUGH_SIGILLO = "run this through gq sigillo run staging (pnpm site:check)";

function hoursSince(date, now) {
  return (now - date.getTime()) / 3_600_000;
}

function describeAge(hours) {
  return hours < 48 ? `${Math.max(0, Math.round(hours))} h` : `${Math.round(hours / 24)} days`;
}

/**
 * The security area's backup checks for the production Site: whether its
 * newest dump is fresh, and its newest restore test passed recently.
 * Read-only.
 */
export async function backupsReadiness({ ops, env, fetch, now = Date.now }) {
  const add = (...checks) => checks.map((check) => ({ area: SECURITY_AREA, ...check }));
  const setup =
    "give the Site its own backups bucket (docs/guides/provisioning.md#scheduled-database-backups): " +
    "set backups.bucket, run pnpm cf:backups, release the CMS, then pnpm ploi:backups";
  if (!ops.backups?.bucket || !ops.ploi?.database || !ops.cloudflare?.accountId) {
    return add(
      notReady(
        "db-backup",
        "gq.ops.json needs backups.bucket, ploi.database and cloudflare.accountId for scheduled database backups",
        setup,
      ),
    );
  }
  const shared = sharedBucketProblem(ops);
  if (shared) return add(notReady("db-backup", shared, setup));
  const config = backupsConfig(ops);
  // A bucket of its own: the releases bucket's key (gq db backup's fallback)
  // can't read it.
  if (!env[BACKUPS_KEY.accessKeyId] || !env[BACKUPS_KEY.secretAccessKey]) {
    return add(
      notReady(
        "db-backup",
        `the backups bucket can't be listed without ${BACKUPS_KEY.accessKeyId} / ${BACKUPS_KEY.secretAccessKey}`,
        `${THROUGH_SIGILLO} once pnpm cf:backups has run`,
      ),
    );
  }
  const r2 = backupsClient({ config, env, fetch });
  let backup;
  try {
    backup = latestBackup(await r2.list(config.objectPrefix));
  } catch (error) {
    return add(notReady("db-backup", `couldn't list the backups: ${messageOf(error)}`, "retry"));
  }
  const where = `r2://${config.bucket}/${config.objectPrefix}`;
  const scheduled =
    "run pnpm ploi:backups (the daily crontab and the upload key), release the CMS (it ships deploy/ploi/db-backup.sh), then read logs/db-backup.log on the server";
  let backupCheck;
  if (!backup) {
    backupCheck = notReady("db-backup", `there is no database backup under ${where}`, scheduled);
  } else {
    const hours = hoursSince(backup.lastModified, now());
    const size = `${(backup.size / 1024 / 1024).toFixed(1)} MB`;
    backupCheck =
      hours > BACKUP_MAX_AGE_HOURS
        ? notReady(
            "db-backup",
            `the newest database backup under ${where} is ${describeAge(hours)} old (${size}); the daily one should be at most ${BACKUP_MAX_AGE_HOURS} h`,
            scheduled,
          )
        : ok(
            "db-backup",
            `the newest database backup is ${describeAge(hours)} old (${size}), kept ${config.retentionDays} days`,
          );
  }
  return add(backupCheck, await restoreTestCheck({ r2, config, now }));
}

async function restoreTestCheck({ r2, config, now }) {
  const name = "db-restore-test";
  const action = "run pnpm db:restore-test (it needs Docker)";
  let latest;
  try {
    latest = newest(
      (await r2.list(config.restorePrefix)).filter(({ key }) => key.endsWith(".json")),
    );
  } catch (error) {
    return notReady(name, `couldn't list the restore tests: ${messageOf(error)}`, "retry");
  }
  if (!latest) return warn(name, "no restore test is recorded", action);
  let record;
  try {
    record = await (await r2.get(latest.key)).json();
  } catch (error) {
    return notReady(name, `couldn't read ${latest.key}: ${messageOf(error)}`, "retry");
  }
  const days = hoursSince(latest.lastModified, now()) / 24;
  const when = `${Math.round(days)} days ago`;
  if (record?.outcome !== "passed") {
    return notReady(
      name,
      `the latest restore test (${when}, of ${record?.backup?.key ?? "an unknown backup"}) failed: ${record?.failure ?? "no reason recorded"}`,
      `fix it, then ${action}`,
    );
  }
  if (days > RESTORE_TEST_MAX_AGE_DAYS) {
    return warn(
      name,
      `the latest restore test passed ${when}; they're due every ${RESTORE_TEST_MAX_AGE_DAYS} days`,
      action,
    );
  }
  return ok(name, `the latest restore test passed ${when} (${record.backup?.key})`);
}
