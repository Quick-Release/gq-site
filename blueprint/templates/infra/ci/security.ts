import { CIWorkflow } from "@cloudflare/ci";
import type { CiContext, CiParams, CloudflareArtifacts } from "@cloudflare/ci";
import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";

import { install, pnpmEnv } from "./cloudflare.ci";
import type { Bindings } from "./env";

// The scheduled security check (gq-platform ADR 0017). Once a day the cron in
// wrangler.jsonc starts this Workflow on the default branch's latest commit:
// the install step (a cache hit when CI already installed that lockfile), then
// `gq site check --security --alert`, which checks the production CMS (its
// keys and salts, core and plugin checksums, plugins and themes against
// composer.lock, no PHP in uploads and its database user's grants, through
// one read-only Ploi script), runs composer audit on apps/cms/composer.lock,
// and reads the CMS hostname's proxying and sign-in rate limit from
// Cloudflare. Failed checks go to the
// fleet's Discord webhook, which pnpm ci:deploy gives this Worker from GQ
// Platform ops; the step fails too, so the run shows as failed. It is never
// retried: a retry would post the same alert again.
export class SecurityCheck extends CIWorkflow<CloudflareArtifacts, Bindings> {
  protected async pipeline(
    _event: WorkflowEvent<CiParams<CloudflareArtifacts>>,
    _step: WorkflowStep,
    ci: CiContext,
  ): Promise<void> {
    const workspace = await install(ci, this.env);
    await workspace.runner({
      name: "security",
      env: pnpmEnv,
      command: "pnpm exec gq site check --security --alert",
      // The Ploi token reads the CMS and runs its script; Composer's login
      // reaches the registries' advisories; the edge check token reads the
      // zone; the backups key lists the database backups bucket; the webhook,
      // the edge token and the backups key only when bound (a step naming a
      // secret the Worker lacks fails).
      secrets: [
        "PLOI_API_TOKEN",
        "COMPOSER_AUTH",
        ...(
          [
            "GQ_SECURITY_DISCORD_WEBHOOK_URL",
            "CLOUDFLARE_EDGE_CHECK_API_TOKEN",
            "BACKUPS_R2_ACCESS_KEY_ID",
            "BACKUPS_R2_SECRET_ACCESS_KEY",
          ] as const
        ).filter((name) => typeof this.env[name] === "string"),
      ],
      // The integrity script may wait on Ploi for up to 15 minutes.
      config: { retries: { limit: 0, delay: 1_000 }, timeout: 20 * 60 * 1000 },
    });
  }
}

// The cron's handler (src/index.ts): one run per day, on the default branch's
// latest commit in Artifacts. A cron delivered twice starts it once.
export async function startSecurityCheck(env: Bindings, scheduledTime: number): Promise<void> {
  const repo = await env.ARTIFACTS.get(env.ARTIFACTS_REPO);
  const { defaultBranch } = await repo.info();
  const [head] = await repo.log({ ref: defaultBranch, limit: 1 });
  if (!head) {
    console.error("Security check not started: the Artifacts repository has no commit", {
      branch: defaultBranch,
    });
    return;
  }
  const id = `security-${new Date(scheduledTime).toISOString().slice(0, 10)}`;
  const params: CiParams<CloudflareArtifacts> = {
    provider: "cloudflare-artifacts",
    providerData: { namespace: env.ARTIFACTS_NAMESPACE },
    event: { type: "push" },
    owner: env.ARTIFACTS_NAMESPACE,
    repo: env.ARTIFACTS_REPO,
    sha: head.hash,
    remote: "cloudflare",
    trigger: "push",
    ref: `refs/heads/${defaultBranch}`,
    branch: defaultBranch,
  };
  try {
    await env.SECURITY_WORKFLOW.create({ id, params });
  } catch (error) {
    if (String(error).includes("already exists")) return;
    throw error;
  }
}
