// Schedules the CMS's database backup on its Ploi server (gq-platform ADR
// 0017):
//
// - the site .env's GQ_DB_BACKUP_* lines: the backups bucket, its endpoint,
//   this Site's prefix, and the bucket's upload key from Sigillo staging
//   (BACKUPS_UPLOAD_R2_*, which `gq cloudflare backups` mints: object write
//   only, on that bucket only). Every other line is left as it is; no value
//   is shown. The backup script reads them from the site-root .env, so they
//   apply without a release.
// - the daily crontab that runs the managed deploy/ploi/db-backup.sh, which
//   a CMS release ships (backupCrontab in crontabs.mjs).
// - a check of the upload key: it may write (a small probe object under the
//   Site's prefix, which the lifecycle rule deletes) and should not list.
//
// Idempotent.
//
//   gq ploi backups [--dry-run]

import { setTimeout as sleep } from "node:timers/promises";

import { applyEnv, isParseableDotenv } from "../dotenv-text.mjs";
import { createReporter } from "../cli/reporter.mjs";
import { backupsConfig, BACKUPS_UPLOAD_KEY, sharedBucketProblem } from "../db/backups.mjs";
import { createR2Client } from "../r2.mjs";
import { backupCrontab, findCrontab } from "./crontabs.mjs";
import { createPloiServerClient, ploiEnvText, UNREADABLE_ENV } from "./server-client.mjs";

/** The site .env lines deploy/ploi/db-backup.sh reads. */
export function backupEnv({ accountId, bucket, objectPrefix }, { accessKeyId, secretAccessKey }) {
  return {
    GQ_DB_BACKUP_R2_ACCESS_KEY_ID: accessKeyId,
    GQ_DB_BACKUP_R2_SECRET_ACCESS_KEY: secretAccessKey,
    GQ_DB_BACKUP_R2_ENDPOINT: `https://${accountId}.r2.cloudflarestorage.com`,
    GQ_DB_BACKUP_BUCKET: bucket,
    GQ_DB_BACKUP_PREFIX: objectPrefix,
  };
}

// The probe the upload key writes; under the Site's prefix, so it expires.
const PROBE = ".gq-upload-check";

/**
 * Whether the upload key can write to the bucket and can't list it. Resolves
 * to a list of problems (none when it is write-only and works).
 */
export async function checkUploadKey({ config, credentials, fetch, minted }) {
  const r2 = createR2Client({
    accountId: config.accountId,
    bucket: config.bucket,
    ...credentials,
    fetch,
    minted,
  });
  const problems = [];
  try {
    await r2.put(`${config.objectPrefix}${PROBE}`, "gq ploi backups\n", "text/plain");
  } catch (error) {
    problems.push(`the upload key can't write to ${config.bucket}: ${error.message}`);
    return problems;
  }
  const listed = await r2.list(config.objectPrefix).then(
    () => true,
    () => false,
  );
  if (listed) {
    problems.push(
      `the upload key can list ${config.bucket}: it should only write (run gq cloudflare backups to recreate it)`,
    );
  }
  return problems;
}

// `gq ploi backups [--dry-run]`. Resolves to an exit code.
export async function runBackups({ context, parsed, fetch, io, interactive }) {
  const ops = context.config;
  const config = backupsConfig(ops, ["backups.bucket", "ploi.database", "cloudflare.accountId"]);
  const shared = sharedBucketProblem(ops);
  if (shared) throw new Error(`${shared}; set it, then run gq cloudflare backups first.`);
  if (!ops.ploi?.siteId) throw new Error("gq.ops.json ploi.siteId is required.");
  const credentials = {
    accessKeyId: context.env[BACKUPS_UPLOAD_KEY.accessKeyId],
    secretAccessKey: context.env[BACKUPS_UPLOAD_KEY.secretAccessKey],
  };
  if (!credentials.accessKeyId || !credentials.secretAccessKey) {
    throw new Error(
      `${BACKUPS_UPLOAD_KEY.accessKeyId} / ${BACKUPS_UPLOAD_KEY.secretAccessKey} are missing; run gq cloudflare backups, then this through gq sigillo run staging.`,
    );
  }

  const ui = createReporter(io, interactive);
  ui.intro(`Ploi · database backups → r2://${config.bucket}/${config.objectPrefix}`);
  const client = createPloiServerClient({
    token: context.env.PLOI_API_TOKEN,
    serverId: ops.ploi.serverId,
    fetch,
  });
  const sitePath = `/sites/${ops.ploi.siteId}`;
  const current = ploiEnvText(await client.request("GET", `${sitePath}/env`));
  if (typeof current !== "string" || !current.trim()) {
    throw new Error("The Ploi site has no .env yet; run gq ploi provision first.");
  }
  // Never written over: text that isn't a .env (an error, "Permission denied").
  if (!isParseableDotenv(current)) throw new Error(UNREADABLE_ENV);
  const { output, changed } = applyEnv(current, backupEnv(config, credentials));

  const site = (await client.request("GET", sitePath))?.data ?? {};
  const crontab = backupCrontab({
    systemUser: site.system_user ?? ops.ploi.systemUser,
    domain: site.domain ?? ops.domains?.admin,
  });
  const existing = findCrontab(await client.list("/crontabs"), crontab);
  if (existing && existing.frequency !== crontab.frequency) {
    ui.warn(
      `The backup crontab runs at "${existing.frequency}", not gq's "${crontab.frequency}"; gq site check expects one a day.`,
    );
  }

  const plan = [
    ...changed.map((name) => `~ ${name}`),
    ...(existing ? [] : [`+ crontab (${crontab.user}, ${crontab.frequency}): ${crontab.command}`]),
  ];
  if (plan.length > 0) ui.note(plan.join("\n"), "Plan (values not shown)");
  if (parsed.dryRun) {
    ui.outro(plan.length === 0 ? "Nothing to change." : "Dry run: nothing changed.");
    return 0;
  }
  if (changed.length > 0) {
    await client.request("PATCH", `${sitePath}/env`, { content: output });
  }
  if (!existing) await client.request("POST", "/crontabs", crontab);

  // The key may have been minted moments ago by gq cloudflare backups: R2's
  // first rejections are waited out.
  const problems = await checkUploadKey({
    config,
    credentials,
    fetch,
    minted: { now: () => Date.now(), sleep },
  });
  for (const problem of problems) ui.warn(problem);
  if (problems.some((problem) => problem.includes("can't write"))) return 1;
  ui.outro(
    plan.length === 0
      ? "The Ploi site already backs up its database daily."
      : "Updated. Once a CMS release has shipped deploy/ploi/db-backup.sh, the server backs up daily; gq site check reports the newest backup.",
  );
  return 0;
}
