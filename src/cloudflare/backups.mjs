// Provisions the private R2 bucket that holds the Site's scheduled database
// backups (gq-platform ADR 0017), with the account's token-manager token:
//
//   1. create gq.ops.json backups.bucket, which must be a bucket of its own
//      (not the releases, media or CI one), and set its lifecycle rule:
//      this Site's dumps are deleted backups.retentionDays after upload
//      (with a 1-hour token that can only manage buckets, deleted right after)
//   2. "GETQUICK <PROJECT> Database Backups R2": object read/write on that
//      bucket only → BACKUPS_R2_ACCESS_KEY_ID / BACKUPS_R2_SECRET_ACCESS_KEY,
//      for gq db restore-test, gq db backup and gq site check
//   3. "GETQUICK <PROJECT> Database Backups Upload R2": object write only, on
//      that bucket only → BACKUPS_UPLOAD_R2_ACCESS_KEY_ID /
//      BACKUPS_UPLOAD_R2_SECRET_ACCESS_KEY, which gq ploi backups gives the
//      server
//
// Both go to Sigillo `staging`, never printed. Idempotent: nothing changes
// when the tokens exist, Sigillo has their values and the rule is set.
//
//   gq cloudflare backups [--dry-run]

import { createReporter } from "../cli/reporter.mjs";
import {
  backupExpiryRule,
  backupsConfig,
  BACKUPS_KEY,
  BACKUPS_UPLOAD_KEY,
  ensureBackupExpiry,
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  sharedBucketProblem,
} from "../db/backups.mjs";
import { s3CredentialsFromToken } from "../r2.mjs";
import { sigilloSecrets } from "../sigillo/commands.mjs";
import { createCloudflareAccountClient } from "./account-client.mjs";
import {
  applyToken,
  bucketTokenSpec,
  ensureBucketWithTemporaryToken,
  inspectTokens,
  managerToken,
  permissionGroups,
  SECRETS_ENVIRONMENT,
  tokenName,
} from "./tokens.mjs";

/** Object write only, on one R2 bucket: the server's upload key. */
export function writeOnlyBucketPolicies({ accountId, bucket }, groups) {
  return [
    {
      effect: "allow",
      resources: { [`com.cloudflare.edge.r2.bucket.${accountId}_default_${bucket}`]: "*" },
      permission_groups: permissionGroups(["Workers R2 Storage Bucket Item Write"], groups),
    },
  ];
}

/** The two tokens gq cloudflare backups manages. */
export function backupTokenSpecs({ project, accountId, bucket }) {
  return [
    bucketTokenSpec({
      name: tokenName(project, "Database Backups R2"),
      accountId,
      bucket,
      accessKeySecret: BACKUPS_KEY.accessKeyId,
      secretKeySecret: BACKUPS_KEY.secretAccessKey,
    }),
    {
      name: tokenName(project, "Database Backups Upload R2"),
      secrets: [BACKUPS_UPLOAD_KEY.accessKeyId, BACKUPS_UPLOAD_KEY.secretAccessKey],
      policies: (groups) => writeOnlyBucketPolicies({ accountId, bucket }, groups),
      values: async (token) => {
        const credentials = await s3CredentialsFromToken(token.id, token.value);
        return {
          [BACKUPS_UPLOAD_KEY.accessKeyId]: credentials.accessKeyId,
          [BACKUPS_UPLOAD_KEY.secretAccessKey]: credentials.secretAccessKey,
        };
      },
    },
  ];
}

// `gq cloudflare backups [--dry-run]`. Resolves to an exit code.
export async function runCloudflareBackups({ context, parsed, env, fetch, exec, io, interactive }) {
  const ops = context.config;
  const config = backupsConfig(ops, ["backups.bucket", "ploi.database", "cloudflare.accountId"]);
  const shared = sharedBucketProblem(ops);
  if (shared) {
    throw new Error(`${shared}. Set it to a new name (for example ${ops.project}-db-backups).`);
  }
  const days = config.retentionDays;
  if (!Number.isInteger(days) || days < MIN_RETENTION_DAYS || days > MAX_RETENTION_DAYS) {
    throw new Error(
      `gq.ops.json backups.retentionDays must be a whole number from ${MIN_RETENTION_DAYS} to ${MAX_RETENTION_DAYS}.`,
    );
  }
  const { accountId, bucket } = config;
  const token = managerToken(context, "cloudflare backups");
  const request = createCloudflareAccountClient({ token, accountId, fetch });
  const secrets = await sigilloSecrets({ context, env, exec }, SECRETS_ENVIRONMENT);
  const specs = backupTokenSpecs({ project: ops.project, accountId, bucket });

  const ui = createReporter(io, interactive);
  ui.intro(`R2 database backups · ${bucket}`);
  const spin = ui.spinner();
  spin.start("Inspecting Cloudflare and Sigillo");
  let plans;
  try {
    plans = await inspectTokens(request, secrets, specs);
  } catch (error) {
    spin.error("Could not inspect");
    throw error;
  }
  spin.stop("Inspected");

  const rule = backupExpiryRule(config);
  const access = ["object read/write", "object write only"];
  ui.note(
    [
      `• bucket ${bucket}: created if missing (1-hour token, deleted after)`,
      `• lifecycle rule ${rule.id}: r2://${bucket}/${config.objectPrefix} deleted ${days} days after upload`,
      ...plans.map(
        ({ spec, plan }, index) =>
          ({
            ok: `✓ ${spec.name} exists and Sigillo ${secrets.name} has ${spec.secrets.join(", ")}`,
            create: `+ create ${spec.name} (${access[index]} on ${bucket} only) → Sigillo ${secrets.name} ${spec.secrets.join(", ")}`,
            roll: `~ ${spec.name} exists but Sigillo lacks its credentials: roll it and store them`,
          })[plan],
      ),
    ].join("\n"),
    "Plan",
  );
  if (parsed.dryRun) {
    ui.outro("Dry run: nothing changed.");
    return 0;
  }

  const step = ui.spinner();
  step.start(`Ensuring bucket ${bucket}`);
  try {
    const groups = await request("GET", "/tokens/permission_groups");
    const state = await ensureBucketWithTemporaryToken(
      request,
      {
        accountId,
        bucket,
        project: ops.project,
        purpose: "database backups",
        fetch,
        configure: (setup) => ensureBackupExpiry(setup, config),
      },
      groups,
    );
    for (const planned of plans) {
      if (planned.plan === "ok") continue;
      step.message(`${planned.plan === "create" ? "Creating" : "Rolling"} ${planned.spec.name}`);
      await applyToken(request, secrets, planned, groups);
    }
    step.stop(`Bucket ${bucket} ${state}, ${days}-day retention; keys in Sigillo ${secrets.name}`);
  } catch (error) {
    step.error("Failed");
    throw error;
  }
  ui.outro("Next: release the CMS (it ships deploy/ploi/db-backup.sh), then pnpm ploi:backups");
  return 0;
}
