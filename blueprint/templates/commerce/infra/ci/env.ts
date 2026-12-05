import type { CiParams, CloudflareArtifacts } from "@cloudflare/ci";
import type { CiBindings } from "@cloudflare/ci/worker";

import type { MirrorParams } from "./github.ts";

// Secrets set by `pnpm ci:deploy` from Sigillo staging.
export type Bindings = CiBindings & {
  CF_TOKEN: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
  PLOI_API_TOKEN: string;
  RELEASES_R2_ACCESS_KEY_ID: string;
  RELEASES_R2_SECRET_ACCESS_KEY: string;
  // The fleet's GETQUICK Composer registry login (GQ Platform ops): CI's
  // composer install and the Ploi deploy.
  COMPOSER_AUTH: string;
  CLOUDFLARE_DEPLOY_ACCOUNT_ID: string;
  // GitHub (pnpm github:setup): the webhook secret, and either the GETQUICK
  // CI token broker's URL and this Site's credential (gq github setup --app,
  // gq-platform ADR 0012) or a fine-grained token for GITHUB_REPOSITORY
  // (Contents: read, Commit statuses: read and write). An Artifacts-only site
  // has an empty GITHUB_REPOSITORY and none of them.
  GITHUB_CI_TOKEN?: string;
  GQ_CI_BROKER_URL?: string;
  GQ_CI_BROKER_TOKEN?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  GITHUB_REPOSITORY: string;
  ARTIFACTS_NAMESPACE: string;
  ARTIFACTS_REPO: string;
  // The fleet's read:packages token (GQ Platform ops, gq-platform ADR 0013;
  // pnpm ci:deploy sets it): the install step writes it to user-level npm
  // config, so pnpm installs the @quick-release packages from GitHub Packages.
  GITHUB_PACKAGES_TOKEN?: string;
  // The storefront Runtime's secrets (pnpm frontend:secrets; Turnstile's from
  // Cloudflare): the release step passes them to the Frontend's deploy.
  GETQUICK_STOREFRONT_PROXY_SECRET?: string;
  GETQUICK_AUTH_COOKIE_SECRET?: string;
  GETQUICK_CART_SESSION_SECRET?: string;
  TURNSTILE_SECRET?: string;
  MIRROR_WORKFLOW: Workflow<MirrorParams>;
  // The scheduled security check (security.ts), started by the daily cron in
  // wrangler.jsonc, and the fleet's Discord webhook its failures go to
  // (GQ Platform ops, gq-platform ADR 0017; pnpm ci:deploy sets it).
  SECURITY_WORKFLOW: Workflow<CiParams<CloudflareArtifacts>>;
  GQ_SECURITY_DISCORD_WEBHOOK_URL?: string;
  // The read-only token its edge checks read the CMS's DNS records and the
  // zone's rate-limiting rules with (gq cloudflare cms-edge stores it in
  // Sigillo staging; pnpm ci:deploy binds it when there).
  CLOUDFLARE_EDGE_CHECK_API_TOKEN?: string;
  // Its read/write key on the database backups bucket, to list the newest
  // backup and restore test (gq cloudflare backups stores it in Sigillo
  // staging; pnpm ci:deploy binds it when there).
  BACKUPS_R2_ACCESS_KEY_ID?: string;
  BACKUPS_R2_SECRET_ACCESS_KEY?: string;
};
