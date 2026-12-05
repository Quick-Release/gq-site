// Scheduled database backups (gq-platform ADR 0017): what `gq cloudflare
// backups`, `gq ploi backups`, `gq db restore-test` and `gq site check`
// share.
//
// - Where: gq.ops.json `backups.bucket`, an R2 bucket of its own, never the
//   releases, media or CI bucket. Dumps go under `<backups.prefix><database>/`
//   as `<UTC time>-<random>.sql.gz`, each with a `.json` manifest beside it
//   (size, SHA-256, table prefix, WordPress version). Restore tests are
//   recorded under `restore-tests/<database>/`.
// - How long: the bucket's lifecycle rule deletes a dump and its manifest
//   `backups.retentionDays` after upload (30 when left out), under this
//   Site's prefix only. Restore-test records stay.
// - Who reaches it: two keys, each scoped to that bucket only. The server's
//   upload key (BACKUPS_UPLOAD_R2_*) only writes; the operators' key
//   (BACKUPS_R2_*) reads, lists and writes, for restore tests and checks.
//
// `gq site check` reports the newest backup and restore test
// (src/site/backups.mjs).

import { createR2Client } from "../r2.mjs";

export const DEFAULT_RETENTION_DAYS = 30;
export const MIN_RETENTION_DAYS = 7;
export const MAX_RETENTION_DAYS = 3650;

/** A daily backup, plus slack for a slow dump: older than this is stale. */
export const BACKUP_MAX_AGE_HOURS = 26;

/** Restore tests are monthly; one older than this is a warning. */
export const RESTORE_TEST_MAX_AGE_DAYS = 35;

export const RESTORE_TESTS_PREFIX = "restore-tests/";

/** The operators' key: read, list and write on the backups bucket. */
export const BACKUPS_KEY = Object.freeze({
  accessKeyId: "BACKUPS_R2_ACCESS_KEY_ID",
  secretAccessKey: "BACKUPS_R2_SECRET_ACCESS_KEY",
});

/** The server's key: write only, on the backups bucket. */
export const BACKUPS_UPLOAD_KEY = Object.freeze({
  accessKeyId: "BACKUPS_UPLOAD_R2_ACCESS_KEY_ID",
  secretAccessKey: "BACKUPS_UPLOAD_R2_SECRET_ACCESS_KEY",
});

/**
 * gq.ops.json's backups settings, with their defaults. Throws, naming the
 * missing keys, when `required` ones aren't set.
 */
export function backupsConfig(ops, required = ["backups.bucket", "ploi.database"]) {
  const values = {
    "backups.bucket": ops.backups?.bucket,
    "ploi.database": ops.ploi?.database,
    "cloudflare.accountId": ops.cloudflare?.accountId,
  };
  const missing = required.filter((key) => !values[key]);
  if (missing.length > 0) {
    throw new Error(
      `gq.ops.json ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} required.`,
    );
  }
  const prefix = ops.backups?.prefix ?? "db/";
  const database = ops.ploi?.database;
  return {
    accountId: ops.cloudflare?.accountId,
    bucket: ops.backups?.bucket,
    prefix,
    database,
    retentionDays: ops.backups?.retentionDays ?? DEFAULT_RETENTION_DAYS,
    // Where this Site's dumps and their manifests go.
    objectPrefix: `${prefix}${database}/`,
    // Where its restore tests are recorded.
    restorePrefix: `${RESTORE_TESTS_PREFIX}${database}/`,
  };
}

/**
 * Why the backups bucket isn't one of its own, or null: it must not be the
 * releases, media or CI bucket, whose keys the deploy, the CMS's uploads
 * and CI hold.
 */
export function sharedBucketProblem(ops) {
  const bucket = ops.backups?.bucket;
  if (!bucket) return null;
  const shared = [
    ["releases.bucket", ops.releases?.bucket],
    ["media.bucket", ops.media?.bucket],
    ["ci.backupBucket", ops.ci?.backupBucket],
  ].find(([, other]) => other === bucket);
  return shared
    ? `backups.bucket is ${shared[0]} (${bucket}): database backups need a bucket of their own`
    : null;
}

/**
 * The operators' S3 credentials for the backups bucket: BACKUPS_R2_*, or,
 * while a Site still keeps its backups in its releases bucket, that
 * bucket's R2_* (`fallback` says so).
 */
export function backupsCredentials(env) {
  if (env[BACKUPS_KEY.accessKeyId] && env[BACKUPS_KEY.secretAccessKey]) {
    return {
      accessKeyId: env[BACKUPS_KEY.accessKeyId],
      secretAccessKey: env[BACKUPS_KEY.secretAccessKey],
      fallback: false,
    };
  }
  if (env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY) {
    return {
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
      fallback: true,
    };
  }
  return null;
}

/** The operators' R2 client for the backups bucket, or throws saying what's missing. */
export function backupsClient({ config, env, fetch }) {
  const credentials = backupsCredentials(env);
  if (!credentials) {
    throw new Error(
      `${BACKUPS_KEY.accessKeyId} / ${BACKUPS_KEY.secretAccessKey} are missing; run gq cloudflare backups, then this through gq sigillo run staging.`,
    );
  }
  return createR2Client({
    accountId: config.accountId,
    bucket: config.bucket,
    accessKeyId: credentials.accessKeyId,
    secretAccessKey: credentials.secretAccessKey,
    fetch,
  });
}

/** The newest dump (`.sql.gz`) among listed objects, or null. */
export function latestBackup(objects) {
  return newest(objects.filter(({ key }) => key.endsWith(".sql.gz")));
}

/** The manifest key beside a dump's. */
export function manifestKey(dumpKey) {
  return dumpKey.replace(/\.sql\.gz$/u, ".json");
}

/** The most recently modified of listed objects, or null. */
export function newest(objects) {
  return objects.reduce(
    (latest, object) => (!latest || object.lastModified > latest.lastModified ? object : latest),
    null,
  );
}

// --- the bucket's lifecycle --------------------------------------------------

/**
 * The lifecycle rule that deletes a Site's dumps and manifests (everything
 * under its `objectPrefix`) `retentionDays` after upload. Its ID names the
 * database, so Sites that share a bucket keep their own rule.
 */
export function backupExpiryRule({ objectPrefix, database, retentionDays }) {
  return {
    id: `gq-expire-db-backups-${database}`,
    enabled: true,
    conditions: { prefix: objectPrefix },
    deleteObjectsTransition: {
      condition: { type: "Age", maxAge: retentionDays * 24 * 60 * 60 },
    },
  };
}

/**
 * The bucket's lifecycle rules with gq's expiry rule set to `rule`: added
 * when missing, replaced when it differs, every other rule kept. Null when
 * nothing changes.
 */
export function withExpiryRule(rules, rule) {
  const existing = rules.find(({ id }) => id === rule.id);
  const condition = existing?.deleteObjectsTransition?.condition;
  if (
    existing?.enabled === true &&
    (existing.conditions?.prefix ?? "") === rule.conditions.prefix &&
    condition?.type === "Age" &&
    condition.maxAge === rule.deleteObjectsTransition.condition.maxAge
  ) {
    return null;
  }
  return [...rules.filter(({ id }) => id !== rule.id), rule];
}

/** Sets the backups bucket's expiry rule through Cloudflare's API (`request`). */
export async function ensureBackupExpiry(request, config) {
  const path = `/r2/buckets/${encodeURIComponent(config.bucket)}/lifecycle`;
  const { rules = [] } = await request("GET", path);
  const next = withExpiryRule(rules, backupExpiryRule(config));
  if (next) await request("PUT", path, { rules: next });
}
