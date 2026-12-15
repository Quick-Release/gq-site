# Changelog

All notable changes to `@getquick/site` are recorded here. Versions follow
[Semantic Versioning](https://semver.org/); each release is tagged `v<version>`.

## 0.49.0 — 2026-12-15

- **Every Site gets a URL reference, `infra/URLS.md`.** `gq sync` writes it
  from `gq.ops.json` as a fully generated file: the WordPress CMS, the
  Frontend and its Worker, the staging Sites, where each hostname's DNS is
  (the Cloudflare zone, or the DNS host outside it), the media, database
  backups, releases and CI buckets on R2, and the account, repository and CI
  Worker, with Cloudflare dashboard links. A value the manifest lacks shows as
  not set, naming its key. `gq sync --check` reports the file while it lags
  the manifest. Two optional manifest keys feed it: `domains.staging`
  (`admin`, `frontend`), the staging hostnames, and `dns` (`provider`,
  `note`), who hosts the DNS of hostnames outside `cloudflare.zoneName`. Both
  are reference only: no command deploys to or checks them
  ([#227](https://github.com/Quick-Release/gq-site/issues/227)). A Site gets
  the file on its next `@getquick/site` update and `gq sync`; one that already
  has its own `infra/URLS.md` moves it aside first, as `gq sync` stops on it.
- **`gq verify` runs `gq sync --check` first.** The pre-push hook,
  `gq release push` and CI now fail while a Site's managed files or
  `gq.ops.json` aren't as `gq sync` writes them: a pending manifest
  migration, a managed file a newer `@getquick/site` would update, or a hand
  edit to one. Before, nothing in a Site's checks caught that drift, and every
  later check ran against stale deploy files. After updating
  `@getquick/site`, run `gq sync` and commit what it writes before pushing.
  A Site whose own `verify.checks` already runs it can drop that entry.

## 0.48.3 — 2026-12-15

- **`gq release package` can upgrade WordPress core.** It ran
  `composer update <package>`, a partial update that kept
  `roots/wordpress-no-content` at its locked version, so adopting 0.48.0's
  WordPress 7.2 failed ("fixed to 7.1.4 (lock file version) by a partial
  update") before anything was committed or deployed. It now runs
  `composer update <package> --with-dependencies`, which also moves the
  package's own dependencies and leaves other root requirements alone
  ([#224](https://github.com/Quick-Release/gq-site/issues/224)).

## 0.48.2 — 2026-12-14

- **`gq site check` catches form posts that can't reach Gravity Forms.** Gravity
  Forms registers its REST submissions route (`/wp-json/gf/v2/forms/<id>/submissions`)
  only while its REST API is enabled, and a fresh install has it disabled. With
  the API off, every form post failed with `404 rest_no_route`, yet readiness
  passed. A new `submissions` check, in `gq site check` and
  `gq site check --local`, asks Gravity Forms to validate an empty submission
  (`?_validate_only=1`, which stores no entry). It fails on `rest_no_route`,
  on the REST gate's `401`, and on any answer that isn't Gravity Forms'. The
  forms guide's `configure-gravity-forms.php` now enables the REST API on
  every CMS deploy
  ([#222](https://github.com/Quick-Release/gq-site/issues/222)). A Site with
  `forms` adds those lines to its own copy, or enables the API in Forms →
  Settings → REST API, and releases the CMS.

## 0.48.1 — 2026-12-14

- **`gq ploi events` and `gq site check`'s `cms-events` read every page of a
  server's crontabs.** They read only Ploi's first page (15 crontabs), so on a
  server with more, the delivery retry crontab went unseen: `cms-events`
  failed with "the server has no crontab running … retry-due" and each
  `gq ploi events` added another identical crontab
  ([#219](https://github.com/Quick-Release/gq-site/issues/219)). A Site that
  ran it more than once should delete the duplicate retry crontabs in Ploi,
  keeping one.

## 0.48.0 — 2026-12-12

- **Latest WordPress only.** New Sites start on WordPress 7.2 (both CMS
  skeletons pin `roots/wordpress` 7.2, up from 7.1.4), and the real-WordPress
  smokes test that release only. GETQUICK supports only the latest WordPress
  release; an existing Site adopts it by pinning `roots/wordpress` 7.2 and
  running `gq release package roots/wordpress`, whose activation's
  `wp core update-db` upgrades the database (db version 61833 to 64486)
  ([WordPress core](docs/reference/packages.md#wordpress-core)). 7.2's new
  `/random/` redirect to a published post stays 404 to anonymous visitors
  behind the CMS's `content-api.php`, like the rest of its front end.

## 0.47.0 — 2026-12-12

- **`gq telemetry <stage>` uses that stage's gq-telemetry deployment.** The
  registry and receiver are `https://telemetry-staging.bnq.pt` for `staging`
  and `https://telemetry.bnq.pt` for `production`, fixed in `gq`, and the
  registry token is the stage's operator token from GQ Platform `ops`:
  `GQ_TELEMETRY_STAGING_REGISTRY_CLIENT_ID` and `_CLIENT_SECRET`, or
  `GQ_TELEMETRY_PRODUCTION_REGISTRY_CLIENT_ID` and `_CLIENT_SECRET`. A
  staging command can never send production's token or reach its host, nor
  the reverse, and `gq telemetry ploi <stage>` gives the CMS that stage's host
  as `GQ_TELEMETRY_URL`. The single `GQ_TELEMETRY_REGISTRY_URL`,
  `GQ_TELEMETRY_REGISTRY_CLIENT_ID`, `GQ_TELEMETRY_REGISTRY_CLIENT_SECRET` and
  `GQ_TELEMETRY_RECEIVER_URL` are no longer read: GQ Platform `ops` never held
  them. The token is read from `ops` only, never from a Site's copy or the
  shell. See
  [Bruaa staging pilot: operator steps](docs/guides/plugin-telemetry.md#bruaa-staging-pilot-operator-steps).

## 0.46.0 — 2026-12-05

- **Every Site's CI Worker runs the security checks once a day** (gq-platform
  ADR 0017). A cron in `infra/ci/wrangler.jsonc`, at a UTC minute between
  03:00 and 04:59 that the project's name picks, starts a new
  `SecurityCheck` Workflow (`infra/ci/security.ts`, Workflow
  `<ci.worker>-security`) on the default branch's latest commit in
  Artifacts: CI's install step, then `gq site check --security --alert`.
  Failures go to the fleet's Discord channel and fail the run, which is
  never retried. `gq ci deploy` reads `GQ_SECURITY_DISCORD_WEBHOOK_URL` from
  GQ Platform `ops` with the operator's login and binds it as a Worker
  secret, like `COMPOSER_AUTH`; without it the deploy goes on and says why.
  Existing Sites: bump `@getquick/site`, run `gq sync`, then `pnpm ci:deploy`
  as an operator who can read GQ Platform `ops`. See
  [Scheduled security check](docs/guides/provisioning.md#scheduled-security-check).
- **`gq site check --security`** runs only the Security area, with just
  `PLOI_API_TOKEN` and `COMPOSER_AUTH`. With `--alert` outside
  `gq sigillo run`, the webhook comes from the command's environment (the CI
  Worker's); under `gq sigillo run` it is still read from GQ Platform `ops`
  only.
- **Integrity and malware checks** join `gq site check`'s Security area, on
  content and commerce Sites, from one read-only Ploi script run as the CMS's
  system user: `wp-core-checksums` (`wp core verify-checksums`, leaving out
  the files the deploy deletes), `wp-plugin-checksums`
  (`wp plugin verify-checksums --all`, leaving out the plugins the Site
  patches), `wp-plugins-themes` (what is in `web/app/plugins`, `themes` and
  `mu-plugins` is the deployed `composer.lock`'s, at its versions, or the
  Site's own) and `uploads-php` (no PHP file in `web/app/uploads`).
- **`composer-audit`** joins the Security area: `composer audit --locked
--no-dev` on the Site's `apps/cms/composer.lock` fails on a known security
  advisory, naming the package, CVE and severity, and the update to run.
  Packagist's advisories cover PHP libraries; WordPress plugins and themes
  from `repo.wp-packages.org` have no advisory feed yet.
- `pnpm site:check` now also needs Composer on the machine and the Site's
  `apps/cms/composer.lock` for `composer-audit`, and the Ploi server's PHP and
  WP-CLI for the integrity script.
- **`gq cloudflare cms-edge`** puts the CMS behind Cloudflare's edge
  (gq-platform ADR 0017): it proxies (orange-clouds) the `domains.admin`
  records in `cloudflare.zoneId`, refusing while the zone's SSL/TLS mode is
  Off or Flexible, and adds the zone's `getquick-cms-login` rate-limiting
  rule on `wp-login.php` and `xmlrpc.php` (root and Bedrock's `/wp/` paths),
  per IP: 5 requests in 10 seconds on a Free zone, 10 a minute blocked for 10
  minutes on a paid one. A rule made by hand that already limits
  `wp-login.php` is left alone, and no DNS record is ever created. It stores
  a read-only "CMS Edge Check" token in Sigillo staging,
  `CLOUDFLARE_EDGE_CHECK_API_TOKEN`. `--dry-run` prints the plan; an
  offboarded Site refuses it.
- **`gq site check` checks the CMS's edge** (Security area): `cms-proxied`
  fails while `domains.admin` is DNS only, and `login-rate-limit` fails
  while no enabled rate-limiting rule in the zone limits `wp-login.php`.
  Both fail without `CLOUDFLARE_EDGE_CHECK_API_TOKEN` or `cloudflare.zoneId`,
  and only warn for a CMS hostname outside `cloudflare.zoneName`, where
  gq-config's failed-login throttling is the only limit. `--security` and
  the daily check run them too: `gq ci deploy` binds the edge token to the
  CI Worker when Sigillo staging has it. Proxied, the CMS sees Cloudflare's
  addresses; gq-config's throttling reads `CF-Connecting-IP` from
  Cloudflare's edge ranges itself, and restoring the real IP on the server
  stays recommended for logs.
- **`gq site check` checks the CMS database user's grants** (`db-grants`).
  The integrity checks' Ploi script also lists
  `SHOW GRANTS FOR CURRENT_USER()`, stripping each grant to its privileges
  and target on the server: no user, host, password or hash is read or
  shown. A global privilege (`SUPER`, `FILE`, …), one on another database,
  `PROXY` or `WITH GRANT OPTION` fails readiness; more than WordPress needs
  on its own database (Ploi's `ALL PRIVILEGES`) warns, with the
  `REVOKE`/`GRANT` to narrow it in
  [provisioning](docs/guides/provisioning.md).
- **New CMS skeletons no longer install `twentytwentyfive`.**
  `getquick-theme` is the only theme, and `config/application.php` makes it
  `WP_DEFAULT_THEME`, so WordPress installs with it active and falls back to
  it. Nothing used the core theme: the deploy activates and requires
  `getquick-theme`, and readiness requires it (or its child) active.
- Existing Sites (edge, grants, theme): bump `@getquick/site`; with the
  token-manager token, run `gq sigillo run operations -- gq cloudflare cms-edge`
  (try `--dry-run` first; set the zone's SSL/TLS mode to Full (strict)
  before), then `pnpm ci:deploy` so the Worker gets the edge token, and
  `pnpm site:check`. Narrow the database user's grants if `db-grants` warns.
  Dropping `twentytwentyfive` and setting `WP_DEFAULT_THEME` is optional,
  by hand: see [Generate and sync a site](docs/guides/sites.md).
- **Every Site's CMS database is backed up daily to a bucket of its own**
  (gq-platform ADR 0017). `gq cloudflare backups` (`pnpm cf:backups`) creates
  gq.ops.json `backups.bucket`, which may no longer be the releases, media or
  CI bucket, with a lifecycle rule that deletes the Site's dumps
  `backups.retentionDays` after upload (new; 30 when left out), and mints two
  keys scoped to it: an operators' read/write key (`BACKUPS_R2_*`) and a
  write-only upload key for the server (`BACKUPS_UPLOAD_R2_*`), into Sigillo
  `staging`. `gq ploi backups` (`pnpm ploi:backups`) gives the site `.env` the
  upload key (`GQ_DB_BACKUP_*`) and adds a daily crontab, at a time fixed per
  Site, that runs the new managed `deploy/ploi/db-backup.sh`: `wp db export`,
  gzipped, checked and uploaded with a manifest (size, SHA-256, table prefix,
  WordPress version) under a name the upload key can't guess, through URLs
  signed on the server, never showing the key or the database.
- **`gq db restore-test`** (`pnpm db:restore-test`) restores the newest
  backup (or `--backup <key>`) into a disposable MySQL 8.4 or MariaDB 11.4
  container (`--image` picks another), checks it against its manifest and
  that WordPress's core tables, `siteurl`, `home` and a user are there, removes
  everything, and records when, which backup, the image, counts and the
  outcome in `restore-tests/<database>/` in the backups bucket. Database errors
  are recorded by code only. Needs Docker.
- **`gq site check`** reports, in Security: `db-backup`, not ready when the
  newest backup is missing or older than 26 hours, the bucket is shared or its
  key is missing; and `db-restore-test`, not ready when the latest restore
  test failed, a warning when it is older than 35 days or there is none.
  Both run with `--security`, so the CI Worker's daily security check covers
  them and `--alert` sends their failures to the fleet's Discord channel;
  `gq ci deploy` binds `BACKUPS_R2_*` to the Worker when Sigillo staging has
  them.
- `gq db backup`, `gq db sync` and `gq wp` read the backups bucket with
  `BACKUPS_R2_*`, falling back to the releases bucket's `R2_*` while a Site
  still keeps its backups there. `gq offboard --archive` counts only dumps as
  database backups.
- Existing Sites: bump `@getquick/site`, set `backups.bucket` to a new bucket
  (for example `<project>-db-backups`), run `gq sync`, `pnpm cf:backups`,
  release the CMS, then `pnpm ploi:backups` and `pnpm ci:deploy`, and
  `pnpm db:restore-test` once
  the first backup is there. See
  [Scheduled database backups](docs/guides/provisioning.md#scheduled-database-backups).

## 0.45.3 — 2026-12-05

- `gq telemetry` gives a Site its Plugin telemetry credential (gq-platform
  ADR 0016) for staging or production, never local or dev: `provision`,
  `rotate` and `revoke` a per-Site Ed25519 key in `gq-telemetry`'s Site
  registry, `off` and `on` switch a stage, `status` checks the registry
  against the Site's Sigillo, and `ploi` gives the CMS's `.env` what
  gq-config's collector reads: the key, the Site ID, the receiver's origin
  and the Site's off switch, mirrored from the registry. `ploi` delivers the
  stage of the Ploi site's CMS, `gq.ops.json` `ploi.stage` (`staging` or
  `production`, production when left out), and gives a key only to a CMS
  whose `.env` already names that WordPress stage (`WP_ENVIRONMENT_TYPE`, else
  `WP_ENV`); gq never sets it. The private key lives only in the stage's Sigillo environment and
  the CMS. The registry's Access service token and the receiver's origin are
  read from GQ Platform `ops`. See [Plugin telemetry credential](docs/guides/plugin-telemetry.md).
- **Every Site installs and activates Two Factor and its WebAuthn provider**
  (`wp-plugin/two-factor` 0.17.0, `wp-plugin/two-factor-provider-webauthn`
  2.6.4, from `repo.wp-packages.org`), content and commerce alike. Both CMS
  skeletons pin them, and `gq sync` sets the pins as managed keys of every
  Site's `apps/cms/composer.json`, beside the content pair's pin where a Site
  has it. `deploy/ploi/admin.sh` activates both after `wordpress.plugins` on
  every deploy, and fails before the database update, saying what to run,
  when Composer didn't install one. Requiring two factors for privileged
  roles comes with GQ Config. Existing Sites: bump `@getquick/site`, run
  `gq sync`, then
  `pnpm cms:composer:update wp-plugin/two-factor wp-plugin/two-factor-provider-webauthn`,
  commit `apps/cms/composer.json` and `composer.lock`, and release the CMS.
  A Site that already pins either at another version has an edit `gq sync`
  refuses to overwrite: set the blueprint's version first.
- **`gq site check` checks the CMS's WordPress keys and salts** (a new
  Security area, `wp-salts`, on content and commerce Sites). It reads the
  Ploi site's `.env` with `PLOI_API_TOKEN`, and a key or salt that is
  missing, still `replace-me` or shorter than 32 characters fails readiness,
  reported by name and length, never by value.
- **`gq site check --alert`** posts the failed security checks to the fleet's
  Discord channel. The webhook URL is `GQ_SECURITY_DISCORD_WEBHOOK_URL` in
  GQ Platform `ops`, read at use with the operator's Sigillo login only when
  there is something to send, and never printed
  ([secrets](docs/guides/secrets.md#gq-platform-ops-the-security-alert-webhook)).
  An alert that can't be sent is reported on stderr, and the check still exits 1.
- **New CMS skeletons define `FORCE_SSL_ADMIN`** outside `development`, so
  sign-in and the admin are HTTPS only. `apps/cms/config/application.php`
  is a Site's own once created: an existing Site adds the same three lines
  itself.
- **The CMS deploy removes core's `readme.html`, `license.txt` and
  `wp-config-sample.php`** after every Composer install, full or
  Composer-only. Core only changes through a deploy (`DISALLOW_FILE_MODS`).
  Sites get it with `gq sync` and their next CMS release.
- The smoke wizard (`scripts/smoke/gq-smoke-up.sh`) reads the Cloudflare
  token-manager token from GQ Platform's Sigillo project (`ops`); a Ploi API
  token is pasted from an existing Site's Sigillo staging.

## 0.45.2 — 2026-11-29

- New content and commerce CMS scaffolds pin Safe SVG 2.5.2, Simple History
  5.37.0, and S3 Uploads 3.0.14. Content pins WPGraphQL 2.29.0, and commerce
  pins WooCommerce 11.3.1. Existing Sites manage these pins in their own
  `apps/cms/composer.json`.

## 0.45.1 — 2026-11-23

- `gq cloudflare ci` ensures seven-day object expiry on new and existing CI
  backup buckets while preserving other lifecycle rules. Existing Sites can
  update their `@getquick/site` pin and rerun `pnpm cf:ci`.
  See [Provisioning](docs/guides/provisioning.md).

## 0.45.0 — 2026-11-17

- **Pins.** `@getquick/content` and `getquick/gq-content` 0.7.0, and GQ
  Design (`getquick/gq-design`, `@quick-release/design-contract`,
  `@quick-release/design-renderer`) 0.10.6. Content 0.7.0 adds the consent
  catalog services `viewmedica`, `valet_health` and `reputationhub`, and
  delivers the CMS's gradient presets (`getquickGradients`, stored with the
  design presets as `gradients`). GQ Design 0.10.5 stops anonymous reads
  from creating a `wp_global_styles` post per read (gq-design#131), which on
  a content Site fed itself through settings events until the design presets
  query outlasted the Frontend's 8 s refresh timeout; 0.10.6 styles only
  Design regions in the editor canvas, with a `getquick_design_style_scope`
  filter for Sites that want the canvas-wide reset.
  `getquick/getquick-theme` 0.6.2 and `getquick/getquick-ecommerce` 0.4.4
  (both `^0.10`) are unchanged.
- **New Sites' pages pass their presets to `blockPresetStyles`**
  (`blockPresetStyles(content)` in `Home.astro`, `blockPresetStyles(entry)`
  in `[...slug].astro`), so their content gets
  `--wp--preset--gradient--<slug>` and `.has-<slug>-gradient-background`.

Existing Sites: follow
[0.6.2 to 0.7.0](docs/guides/content-pair-migration.md#062-to-070-getquicksite-0450).
`gq sync` sets the pair's pins (and, on a commerce Site, GQ Design's npm
pins); raise `getquick/gq-design` to 0.10.6 in `apps/cms/composer.json`,
change the pages' `blockPresetStyles` calls by hand (they are the Site's),
choose the editor's style scope, release the CMS before the Frontend and
refresh the design presets. A Site that ran GQ Design 0.10.4 or earlier
counts its Global Styles posts and removes the duplicates with GQ Design's
operator script.

## 0.44.3 — 2026-11-17

- **The CMS's PHP errors go to a log file, never to nginx**
  ([guide](docs/guides/provisioning.md#phps-error-log)). With `error_log`
  unset, PHP-FPM sent every logged warning to nginx over FastCGI stderr,
  which nginx reads into the response's header buffer: enough warnings on
  one request (0.44.2's block-rich `POST /wp/graphql`) failed it with
  `upstream sent too big header` and a 502, whichever plugin raised them.
  `apps/cms/config/application.php` now logs web requests' errors to the
  Ploi site's `logs/php-error.log` (outside the shipped paths; `PHP_ERROR_LOG`
  names another file) in every environment but `development`; WP-CLI still
  prints its warnings. `deploy/ploi/admin.sh` creates `logs/` on every
  deploy and keeps one previous file once it passes 64 MiB
  (`PHP_ERROR_LOG_MAX_BYTES`). No server-wide change: Sites get both with
  `gq sync` and the next CMS release (`pnpm ploi:release`), which runs the
  new deploy script.
- **Nomia's `20-wpgraphql-blocks-quiet.sh` must go with the 0.44.2 bump**
  ([guide](docs/guides/dependency-patches.md#retire-nomias-extension-without-a-rollout-gap)).
  The site-owned extension checks the first round's hashes, so on 0.44.2 and
  later it fails every full deploy; the guide no longer suggests keeping it
  as a fallback.

## 0.44.2 — 2026-11-17

- **The wpgraphql-blocks warning patch guards the accesses it missed, which
  could cost a block-rich page its blocks**
  ([guide](docs/guides/dependency-patches.md#adopt-the-0442-round)). The
  0.18.2 round left core/image `width`, `height`, `id` and `url` and
  core/cover `useFeaturedImage` and `id` unguarded, and those attributes are
  often absent. PHP-FPM sends each warning to nginx over FastCGI stderr; on a
  page with a dozen image or cover blocks that overflows nginx's FastCGI
  header buffer, `POST /wp/graphql` gets a 502, and `@getquick/content` falls
  back to the entry without its blocks. A second round, appended to the same
  patch file as a delta on the first, guards those and every other unguarded
  access of the same kind in `plugin.php` and `includes/utils.php` (audio,
  media-text, site-logo, comments, pagination, the posts index branch and the
  field arguments), with missing still meaning falsy. The runner expects the
  new bytes and upgrades a plugin carrying the first round as well as a
  pristine one. Sites get it with `gq sync`, then any Composer install or
  deploy.

## 0.44.1 — 2026-11-13

- **The CI release step's result now shows the release's outcome.** Cloudflare
  Workflows keeps only the first ~1 KB of a step's result
  (`{exitCode, logs: {stdout, …}}`), and the release step filled it with its
  environment listing, so the Frontend deploy guards' post-deploy lines were
  never readable in CI (hop 2's Sites compared their Workers by hand).
  `scripts/ci-release.mjs` now writes everything to stderr and ends with a
  short summary on stdout: each stage's status (`admin`, `frontend`), the
  Ploi release header and the deploy guards' verdicts. A failed step's error
  still carries the output's last 20,000 characters. The Frontend deploy
  wrapper prints `✓ <worker> deployed with every binding it had before.` after
  a deploy that kept every binding. Sites get both with `gq sync`.

## 0.44.0 — 2026-11-13

- **Alchemy hop 2: beta.86 and the account's state store v8**
  ([plan](docs/research/alchemy-cloudflare-package-migration.md#hop-2-in-the-blueprint),
  [#185](https://github.com/Quick-Release/gq-site/issues/185)). The managed
  `pnpm-workspace.yaml` keys and both skeletons pin `alchemy`,
  `@alchemy.run/cloudflare` and `@alchemy.run/frontend-frameworks` at exactly
  2.0.0-beta.86, and `effect`, `@effect/platform-node`,
  `@effect/platform-node-shared` and the `effect` peer rule at 4.1.4, which
  beta.86 needs (`^4.1.4`) and loads (beta.85 dropped the `effect/Crypto`
  import that broke 0.43.0). `@effect/sql-d1` 4.1.4 now matches its Effect
  peer. beta.84 and 4.0.7 are earlier blueprint values, so `gq sync` takes them
  over without asking.
- **⚠ Irreversible for the whole Cloudflare account.** beta.85 and later
  upgrade the account's Alchemy state store (`alchemy-state-store`, one per
  account) from protocol v7 to v8 on their first run with `--yes`, a plan
  included. Once any Site deploys this release, the store is v8 for good. No
  Alchemy project in that account on beta.84 or older (every Site still on
  0.43.x, Ekis, gq-support, gq-games-api, legaciti, bioeconomia.pt,
  cesam-astro) can plan or deploy again until it moves to beta.85+. Its Workers
  keep serving. Rolling back means a newer Alchemy or a Cloudflare Worker
  version rollback, never an older Alchemy. **Don't deploy, or plan, a Site
  on this release outside the hop-2 cutover window** (below).
- **The deploy wrapper's guards.** The managed
  `infra/scripts/deploy-frontend.mjs` (content and commerce) now runs Alchemy
  through `@getquick/site/deploy-guards`. Before Alchemy runs, it reads the
  Frontend Worker and the account's state store through the Cloudflare API
  (`CLOUDFLARE_API_TOKEN`, names only, never values):
  - **State store.** A deploy or plan that would upgrade a v7 store is refused
    unless `--upgrade-state-store` is given. A store newer than the installed
    Alchemy is refused too. A plan (`--dry-run`) no longer passes `--yes`, which
    in Alchemy also authorizes the store upgrade.
  - **Secrets.** From beta.85, a full deploy unbinds every secret it doesn't
    declare, and `frontend.run.ts` declares one only when its variable is
    set. A deploy or plan that would unbind a secret the Worker has bound is
    refused unless `--drop-secret <NAME>` names it.
  - **The plan check.** After `pnpm plan:frontend`, the `--detailed` plan is
    parsed: any replaced, deleted or orphaned resource, any `unbind` and any
    `env` entry removed from a resource fails the plan. Compatibility-flag
    changes are printed (Alchemy beta.84 added `new_module_registry` on deploy
    without the plan showing it), as are the Worker's current date, flags and
    secret count. Alchemy has no structured plan output (`--log-format json`
    prints no plan), so the check reads beta.86's text format, pinned by
    fixtures.
  - **After a deploy.** The Worker's bindings and compatibility settings are
    read again: a binding that disappeared fails the deploy (exit 1), and a
    flag or date change is reported.
- **Protected databases.** In production, the publication D1, the Consent D1
  and the storefront Runtime's D1 databases are now `RemovalPolicy.protect()`
  (beta.86): any plan or deploy that would replace or delete one fails before
  anything is applied, including one that removes its declaration. The policy
  isn't a prop, so a plan shows these databases as unchanged. Other stages
  are unchanged.
- **`gq doctor` checks the Frontend's Astro** against
  `@alchemy.run/frontend-frameworks`' peer range: from beta.85 it needs
  `astro ^7.4.0`, while Cooldown Gaming, Nomia and CESAM lock Astro 7.3.x.
  The fix is `pnpm --dir apps/frontend update astro@^7.4.0`.
- **Smokes.** `scripts/smoke/sync-upgrade.sh` also runs from 0.43.1 in CI (the
  fleet after hop 1). It accepts beta.85+'s store lookup as reaching
  Cloudflare, runs the managed `plan:frontend` wrapper as far as its first
  Cloudflare API read, and fails when `pnpm install` rewrites
  `pnpm-workspace.yaml`. pnpm appends a `minimumReleaseAgeExclude` entry for
  every exact pin younger than 24 hours, an exemption a Site would otherwise
  commit.
- **What a Site must do, in its own repository and session.** _Before the
  window:_ upgrade `@getquick/site` to this release, run `gq sync` and
  `pnpm install`, and commit the sync diff with `pnpm-lock.yaml`.
  `pnpm-workspace.yaml` must gain nothing but the pins: no
  `minimumReleaseAgeExclude` entries. If `gq doctor` names Astro, run
  `pnpm --dir apps/frontend update astro@^7.4.0` and commit that too. Run
  `gq sync --check`, `gq doctor`, `pnpm infra:check`, `pnpm ci:check` and
  `gq verify`. Open the PR, but don't merge, tag or plan it against production
  yet: while the store is v7, `pnpm plan:frontend` refuses (planning would
  upgrade the store).
- **The cutover window** (owner decisions, 2026-11-13, on
  [#185](https://github.com/Quick-Release/gq-site/issues/185)). It opens right
  after this release is published, the same day, and runs in one sitting. From
  the first hop-2 store upgrade until the last Site's post-checks, nothing else
  deploys in the account.
  1. Export every stack's state with beta.84 (from a Site still on 0.43.1:
     `pnpm --dir infra exec alchemy state read -r --backend cloudflare <Stack>/<stage>`)
     and take D1 exports of each Site's `<project>-fe-publications` and
     `<project>-fe-consent` (Bruaa: its storefront databases). Keep the files
     private: the store's own stack holds its bearer token.
  2. **The store gate.** Cooldown Gaming runs
     `pnpm plan:frontend --upgrade-state-store`, which upgrades the account's
     store and changes no Site resource. It is the only run that passes the
     flag.
  3. **All five Sites plan** (`pnpm plan:frontend`, now against the v8 store),
     and each plan is read in full and reviewed before any Site deploys. Every
     plan check must pass: no replacement, deletion, unbind or removed env
     entry.
  4. Deploy in order, Cooldown Gaming → Southside → Nomia → CESAM → Bruaa:
     merge and release (`pnpm push`). The tag's CI deploys it, and the wrapper
     compares bindings and flags. After each deploy run `pnpm site:check`,
     `pnpm frontend:events:check`, a refresh round trip and a consent record
     write and read (Bruaa: `site:check` and its storefront smoke).

  If a plan check or a deploy fails, stop: the Sites not yet deployed keep
  serving, and only their deploys wait.

- **Frozen stacks.** Every Alchemy project in the account that isn't a
  Blueprint Site stays on its Alchemy version and is left untouched:
  `legaciti-dashboard-infra` (legaciti), `GQSupportWorker` (gq-support),
  `gq-games-api`, `EkisStorefront` and `EkisDocs` (Ekis), `NomiaWeb`,
  `NomiaDocs` and `NomiaInfrastructure` (bioeconomia.pt), `CesamAstro`
  (cesam-astro) and a former client Site's archived Frontend stack. After the
  window none of them can plan or deploy, while their resources keep serving. Each
  moves to beta.85+ in its own repository when it next needs a deploy.
  nomia-bnq doesn't use bioeconomia.pt's `nomia-media` and `nomia-db-backups`
  buckets.

## 0.43.1 — 2026-11-12

- **Fix: Sites can plan and deploy their Frontend again.** 0.41.0 to 0.43.0
  pinned Effect 4.1.4, but Alchemy up to 2.0.0-beta.84 imports
  `effect/Crypto`, which Effect 4.1 removed. `plan:frontend` and
  `deploy:frontend` (and CI's deploy) failed with `ERR_MODULE_NOT_FOUND …
effect/dist/Crypto.js` while loading the stack, though type checks, builds
  and `gq doctor` passed. The managed `pnpm-workspace.yaml` keys and both
  skeletons now pin `effect`, `@effect/platform-node`,
  `@effect/platform-node-shared` and the `effect` peer rule at 4.0.7, the
  latest 4.0.x. 4.1.4 is an earlier blueprint value, so `gq sync` takes it
  over without asking. After the sync, run `pnpm install` and commit the
  lockfile. `scripts/smoke/sync-upgrade.sh` now plans the synced Site's
  Frontend stack as far as Cloudflare, with a token Cloudflare refuses, so a
  pair that can't load fails CI.

## 0.43.0 — 2026-11-12

- **Alchemy's package split, hop 1 of the Alchemy migration**
  ([plan](docs/research/alchemy-cloudflare-package-migration.md),
  [#185](https://github.com/Quick-Release/gq-site/issues/185)). From
  2.0.0-beta.84, Alchemy's Cloudflare provider is its own package. The
  managed `infra/frontend.run.ts` (Astro, TanStack and commerce) and
  `infra/consent.ts` now import `@alchemy.run/cloudflare` instead of
  `alchemy/Cloudflare`, and the managed `infra/package.json` depends on it
  (`"catalog:"`). Alchemy, `@alchemy.run/cloudflare` and
  `@alchemy.run/frontend-frameworks` are pinned at exactly 2.0.0-beta.84, the
  last release whose Cloudflare state store speaks the v7 protocol, so Sites
  on beta.79 and beta.84 keep deploying side by side in the one account.
  beta.85 and later, which upgrade the account's store, are hop 2. Effect,
  `@effect/platform-node` and `@effect/platform-node-shared` are 4.1.4, which
  `@alchemy.run/cloudflare` needs (`^4.0.5`).
- **The catalog's Alchemy and Effect pins are managed keys.** `gq sync` now
  sets these keys of a Site's `pnpm-workspace.yaml`: `catalog.alchemy`,
  `catalog["@alchemy.run/cloudflare"]`,
  `catalog["@alchemy.run/frontend-frameworks"]`, `catalog.effect`,
  `catalog.@effect/platform-node`, `overrides.@effect/platform-node-shared`
  and `peerDependencyRules.allowedVersions.effect`. The file otherwise stays
  the Site's: gq parses it with the `yaml` package (a new dependency) to find
  each key and rewrites only those values' bytes, so comments, blank lines,
  quoting and key order are kept. A missing key is added in its mapping. The
  first sync takes over a value an earlier release created (beta.79 or
  beta.83, rc.115 or 4.1.4). A value the Site chose itself, like a hand edit
  after gq wrote it, stops `gq sync` with a diff, and `gq sync --check` fails
  on any drift. The templates and the versions they need now move in the same
  sync.
- **Guards.** `gq doctor` fails when `infra/node_modules` lacks one of the
  three Alchemy packages, when they aren't one version, or when that version
  isn't what the catalog (or `infra/package.json`) pins. That catches a sync
  committed without `pnpm install`. The managed `infra/scripts/deploy-frontend.mjs`
  refuses to run, before Alchemy does, when it can't resolve
  `@alchemy.run/cloudflare` from `infra`.
- **What a Site must do.** Upgrade `@getquick/site` to 0.43.0, run `gq sync`
  and then `pnpm install`, and commit the sync diff with `pnpm-lock.yaml`. Run
  `gq sync --check`, `gq doctor`, `pnpm infra:check` and `pnpm ci:check`, read
  `pnpm plan:frontend` against production state (no resource may be replaced
  or deleted, and no binding removed), and then release. If `gq sync` stops on
  a catalog pin the Site chose itself, set it back to the value it shows (or
  delete the key) and sync again. Rollback is code only, because the store
  stays v7: revert the sync commit or redeploy the previous tag. The per-Site
  order is in the plan, starting with Cooldown Gaming.
- **A sync smoke from an earlier release.** `scripts/smoke/sync-upgrade.sh`
  (CI job `sync-upgrade`) generates a content Site, Astro and TanStack, with
  0.40.0 from npm (Alchemy beta.79, Effect rc.115). It syncs the Site with
  this checkout and checks that both the infra and the catalog moved and
  nothing else in `pnpm-workspace.yaml` did. Then `pnpm install`,
  `pnpm install --frozen-lockfile`, `infra:check`, `ci:check` and `gq doctor`
  must all pass.

## 0.42.0 — 2026-11-12

- **Readiness reads a Frontend kept behind Cloudflare Access.** A Frontend
  behind an Access people policy before launch answered readiness's anonymous
  page reads with a redirect to the Access login, so `gq site check` failed
  `homepage` ("answers HTTP 302") and `third-party-hosts` ("no public page
  could be read"), and `gq media check`'s `frontend` probe could not read the
  homepage. Readiness now sends an optional Access service token,
  `GQ_FRONTEND_ACCESS_CLIENT_ID` and `GQ_FRONTEND_ACCESS_CLIENT_SECRET` (both
  or neither, from Sigillo staging through `pnpm site:check` /
  `pnpm media:check`), as `CF-Access-Client-Id` / `CF-Access-Client-Secret`
  with the `homepage` and language homepage checks, the `third-party-hosts`
  page reads, the media check's `frontend` probe and a commerce storefront's
  homepage reads. Only the Frontend's exact HTTPS origin receives it, never
  `/gq/*` (its routes authenticate themselves), the CMS, media, third-party
  hosts or provider APIs; a credentialed read never follows a redirect, and
  invalid values and transport errors are never shown. Without the pair, a
  redirect to `*.cloudflareaccess.com` still fails, now naming the two
  variables and the remedy: a service token admitted by a Service Auth
  policy on the Frontend's Access application. Unset, nothing changes. See
  [A Frontend behind Cloudflare Access](docs/guides/provisioning.md#a-frontend-behind-cloudflare-access).

## 0.41.1 — 2026-11-12

- **CI runs the Sites' pinned Node.** The managed CI image
  (`infra/ci/Dockerfile`) ran the Node 22.22.3 its `cloudflare/sandbox`
  0.12.1 base bundles, while Sites pin 24.21.0 locally (`.nvmrc`,
  `.mise.toml`), so a Site's checks could pass locally and fail in CI:
  Astro 7.4.2 and later refuse a Node older than 22.23.4, and an Astro
  Site's release failed `astro check` in `gq verify --ci`. The image now
  installs Node 24.21.0 from nodejs.org's official linux-x64 build, checked
  against its published SHA-256, over the base's Node in `/usr/local`, so the
  sandbox server's JavaScript executors, `pnpm` and every CI step run it. The
  sandbox base and the `@cloudflare/sandbox` pin are unchanged
  (`@cloudflare/ci` 0.2.0 requires 0.12.1). A Site adopts it by upgrading
  `@getquick/site`, running `gq sync` and `pnpm ci:deploy`, which rebuilds
  the image.

## 0.41.0 — 2026-11-12

- **Astro or TanStack for new content Sites**
  ([gq-platform ADR 0015](https://github.com/Quick-Release/gq-platform/blob/main/docs/adr/0015-astro-or-tanstack-for-new-content-site-frontends.md)).
  Both are supported choices for a new content Site's Frontend. In a terminal,
  `gq new` now asks a content Site for Astro or TanStack Start when
  `--framework` is not given. Outside a terminal, an omitted `--framework`
  still creates TanStack Start, and a commerce Site is still always TanStack
  Start and never asked.
- **Both skeletons on current upstream releases, with shared toolchain pins.**
  The Astro skeleton moves to `astro` ^7.4.11, `@astrojs/check` ^0.9.12 and
  Tailwind CSS 4.3.5. The TanStack skeleton moves to `@tanstack/react-start`
  1.169.5, `@vitejs/plugin-react` 6.3.0, TypeScript 7.0.2 and
  `@cloudflare/workers-types` 5.20261110.1. Both now share Vite+ 1.6.0, Vitest
  5.1.0, Alchemy 2.0.0-beta.83 and Effect 4.1.4, up from Vite+ 0.3.0 and
  Vitest 4.1.11 (Astro), Vite+ 1.0.0 and Vitest 5.0.1 (TanStack), Alchemy
  beta.79 and Effect 4.0.0-rc.115. The managed `infra` and `infra/ci`
  packages move to TypeScript ^7.0.2, and `infra/ci` to
  `@cloudflare/workers-types` ^5.20261110.1. These pins are in the create-once
  workspace and app `package.json` files, so an existing Site keeps its own
  until it bumps them; the managed `infra` code still type-checks against the
  old pins. The Astro Frontend stays on TypeScript 6 (`@astrojs/check` does
  not support 7 yet), and Alchemy stays before beta.84, which moves the
  Cloudflare provider to its own package; see
  [Frontend frameworks](docs/reference/frontend-frameworks.md#versions).

## 0.40.0 — 2026-11-12

- **A Site's own Composer logins.** `gq.ops.json` `composer.logins` declares
  http-basic logins for registries only that Site installs from, such as
  Gravity Forms' `composer.gravity.io`, whose secret parts live in the Site's
  own Sigillo (`usernameSecret`, `passwordSecret`; or literal `username`,
  `password`). `gq sigillo run` adds them to the fleet's `COMPOSER_AUTH`,
  never replacing its `proxy.composer.getquick.io` login, so `pnpm
cms:composer`, `pnpm ploi:release` and `pnpm ci:deploy` (and so CI
  releases) can install them. `gq ploi release` and `gq ci deploy` refuse to
  run without every declared login, and `gq doctor` fails a declared secret
  that Sigillo staging lacks and warns for other environments. The forms
  guide now covers [installing Gravity Forms](docs/guides/forms.md#installing-gravity-forms),
  including a deploy extension that registers its license from
  `$COMPOSER_AUTH`.

## 0.39.0 — 2026-11-12

- **WordPress's scheduled events run in production.** Production disables
  WP-Cron and nothing ran its events, so scheduled posts never published and
  core's and plugins' events (GQ Design's font updates, WooCommerce's Action
  Scheduler) never fired. `gq ploi provision` now adds, for every variant, an
  every-minute Ploi crontab running
  `flock -n … wp cron event run --due-now --quiet` as the site's system user;
  `gq site check` reports it as `cms-cron` (content and commerce), and
  `gq offboard` deletes it and `--restore` re-adds it beside the retry
  crontab ([ADR 0022](docs/adr/0022-run-wordpress-scheduled-events-from-a-server-cron.md)).
  An existing Site adopts it by running `pnpm ploi:provision` after upgrading;
  a Site that already has the retry crontab keeps it unchanged.
- **Latest WordPress only.** New Sites start on WordPress 7.1.4 (both CMS
  skeletons pin `roots/wordpress` 7.1.4, up from 7.1.3), and the real-WordPress
  smokes test that release only. GETQUICK supports only the latest WordPress
  release; an existing Site adopts it by pinning `roots/wordpress` 7.1.4 and
  running `gq release package roots/wordpress`
  ([WordPress core](docs/reference/packages.md#wordpress-core)).

## 0.38.0 — 2026-11-10

- Adopt `getquick/gq-content` and `@getquick/content` 0.6.2, adding the
  store-backed `listPosts` API for standard published posts. Design stays
  0.10.4; all other package pins stay unchanged.
- See the [adoption guide](docs/guides/content-pair-migration.md#061-to-062-getquicksite-0380)
  for the refresh required before enabling a conditional empty message.

## 0.37.2 — 2026-11-09

### Fixed

- **Editorial permalink correction.** `gq content slug <id> --type <type>
--slug <ascii-slug> --yes` changes only a slug through the protected REST
  route. Requires a fresh matching base receipt, refuses known collisions,
  and verifies exact slug, content, status and REST-visible metadata in both
  the write response and a fresh read. Slugs must be lowercase ASCII segments.

## 0.37.1 — 2026-11-09

### Fixed

- **Draft discovery.** `gq content list` explicitly requests `status=any`,
  including drafts when checking for duplicates or recovering a timed-out write.
- **Validated publication.** `gq content publish <id> --type <type> --yes`
  publishes one nonempty draft only when its current raw bytes match the base
  and validation receipts and the Composer lock is unchanged. It sends only
  the status transition, then verifies the response and persisted content.

## 0.37.0 — 2026-11-09

### Added

- **Editorial REST workflows.** `gq content types`, `list` and `terms`
  discover REST-enabled editorial types and related taxonomies, including
  reusable blocks. Existing get/diff/validate/put commands accept discovered
  custom types while retaining validation receipts and revision checks.
- **Drafts and PDF media.** `gq content create` creates one draft with REST
  metadata and term IDs; block content then uses the validated edit workflow.
  `media` searches attachments and `upload` sends one local PDF. Transport
  validates binary/filename pairs and retains exact-origin credentials,
  manual redirects and GET/POST-only requests.

### Fixed

- **Generated Frontend checks.** Keep the checker's wasm runtime on the
  emnapi core 1.x ABI and surface checker import failures in the smoke test.

Existing Sites: update `@getquick/site` and follow
[editorial workflows](docs/guides/cms-content.md#editorial-custom-types-drafts-terms-and-pdfs).
Site owners grant the dedicated Editor REST capabilities and adopt the
bounded Access/WAF routes. Creation makes drafts; publication remains a
Site editorial action. WP-CLI break-glass restrictions are unchanged.

## 0.36.0 — 2026-11-03

### Changed

- **Pins.** `@getquick/content` and `getquick/gq-content` 0.6.1, beside GQ
  Design (`getquick/gq-design`, `@quick-release/design-contract`,
  `@quick-release/design-renderer`) 0.10.4. The pair brings 0.6.0's Gravity
  Forms file uploads (a File Upload field with verifiable extensions renders
  and posts `multipart/form-data` through the managed form route, up to
  10 MiB per post) and bundles GQ Design 0.10.4's renderer: a `core/list`
  without an authored marker now shows `disc` (`ul`) or `decimal` (`ol`)
  markers, inside, instead of none. GQ Design 0.10.4 shows the same markers
  in the editor and fixes the line break after a marker.
  `getquick/getquick-theme` 0.6.2 (which accepts `^0.10`) and
  `getquick/getquick-ecommerce` 0.4.4 are unchanged.

Existing Sites: content Sites follow
[0.5.1 to 0.6.1](docs/guides/content-pair-migration.md#051-to-061-getquicksite-0360).
`gq sync` sets the pair's pins; raise `getquick/gq-design` to 0.10.4 in
`apps/cms/composer.json`, set the list style type to `none` on lists that
should stay bare, and release the CMS and the Frontend together. On a
commerce Site `gq sync` sets GQ Design's npm pins; raise
`getquick/gq-design` to 0.10.4 in `apps/cms/composer.json` with them.

## 0.35.0 — 2026-11-01

### Added

- **The commerce storefront renders GQ Design's theme, self-hosted fonts and
  text styles.** 0.34.0 rendered them only on content Sites. The commerce
  Frontend skeleton's root route now reads GQ Design's public tokens from the
  CMS (`/wp-json/getquick-design/v1/tokens`) through a server function
  (`src/design.server.ts`). Each Worker isolate reads them at most once a
  minute. The route renders them in the head with
  `@quick-release/design-renderer`: the theme's scoped Preflight and
  variables, then at most two font preloads (`crossorigin`), the
  `@font-face` rules and the slot stacks on `:root` and the content root,
  then the text styles. The `<body>` is the `.gqd-content` root. A CMS on
  GQ Design 0.9.x has no fonts or text styles, and none render; without the
  CMS's tokens the page renders with no design head. Font files from
  Google's hosts are dropped. The skeleton's `src/design.test.ts` covers the
  head, and `commerce-check.sh` renders the built storefront against a 0.10.2
  CMS, a 0.9.x CMS and an unreachable one (`commerce-fonts.mjs`).

### Changed

- **Pins.** GQ Design (`getquick/gq-design`, `@quick-release/design-contract`,
  `@quick-release/design-renderer`) 0.10.2. Unauthored headings now take the
  text styles, the slot stacks reach the content root, and a bad text style
  value is dropped instead of throwing. `@getquick/content` and
  `getquick/gq-content` 0.5.1, which bundle that renderer.
  `getquick/getquick-theme` 0.6.2 and `getquick/getquick-ecommerce` 0.4.4
  are unchanged.

Existing Sites: content Sites follow
[0.5.0 to 0.5.1](docs/guides/content-pair-migration.md#050-to-051-getquicksite-0350):
pins only, with no layout change after 0.34.0's. A commerce Site's Frontend
files are created once, so `gq sync` sets only GQ Design's npm pins. Add
`apps/frontend/src/design.server.ts` from the blueprint, export `cms` from
`src/storefront.server.ts`, and make the root route's loader, `head` and
`<body className="gqd-content">` change as in the blueprint's
`src/routes/__root.tsx`. Then raise `getquick/gq-design` to 0.10.2 in
`apps/cms/composer.json`, run `pnpm cf:media` for the media CORS rule and
`pnpm ploi:fonts` (0.33.0) if the Site has neither yet, and release the CMS
before the Frontend.

## 0.34.0 — 2026-11-01

### Added

- **The content Frontend renders GQ Design's self-hosted fonts and text
  styles** (#164). The blueprint's `Layout.astro` reads the design presets
  once (they also feed the theme fallback) and renders `@getquick/content`'s
  `designFontsHead(presets)` right after the theme's stylesheet: at most two
  font preloads (`crossorigin`), the `@font-face` rules, the slot stacks and
  the text styles, which override the theme's Preflight. A CMS on GQ Design
  0.9.x has no fonts, and the head gets nothing for them. The TanStack Start
  content skeleton renders the same after its theme styles. The layout's
  route tests cover both.

### Changed

- **Pins.** `@getquick/content` and `getquick/gq-content` 0.5.0; GQ Design
  (`getquick/gq-design`, `@quick-release/design-contract`,
  `@quick-release/design-renderer`) 0.10.1; `getquick/getquick-theme` 0.6.2
  and `getquick/getquick-ecommerce` 0.4.4, which accept GQ Design 0.10, with
  their recorded requirements.
- A new TanStack Start Site's `pnpm-workspace.yaml` exempts GQ Design's npm
  packages from the minimum release age, as it does the storefront.

Existing Sites: `Layout.astro` is created once, so `gq sync` doesn't add the
fonts to an existing Site's layout; see
[0.4.2 to 0.5.0](docs/guides/content-pair-migration.md#042-to-050-getquicksite-0340)
for the layout change, the CMS pins and the design refresh.

## 0.33.0 — 2026-11-01

### Added

- **GQ Design's self-hosted Google fonts work on every Site**
  ([gq-design ADR 0006](https://github.com/Quick-Release/gq-design/blob/main/docs/adr/0006-self-hosted-google-fonts.md)).
  - **Media CORS.** `gq cloudflare media` gives the media bucket a CORS rule
    letting any origin `GET` and `HEAD` it, since browsers refuse fonts from
    the media host without `Access-Control-Allow-Origin`. It keeps the
    bucket's other rules, and when it adds the rule it purges cached
    responses under `<media.domain>/uploads/fonts/` (its temporary token may
    now purge the zone's cache). Idempotent: a bucket that already allows
    public `GET`/`HEAD` is left alone.
  - **Deploy step.** The generated CMS deploy script
    (`deploy/ploi/admin.sh`) runs `wp getquick-design fonts update` on every
    deploy, after the plugins are active and the site is out of maintenance
    mode. It is skipped, with a line saying why, without GQ Design
    (`gq-design`) 0.10 or later, active; a failure is logged and never fails
    the deploy. Not before WordPress is installed, nor on a Composer-only
    deploy.
  - **API key.** `gq ploi fonts` (`pnpm ploi:fonts`) sets
    `GETQUICK_GOOGLE_FONTS_API_KEY` in the Ploi site's `.env`, read at use
    from Sigillo GETQUICK Registry `prod` with the operator's login (a value
    already in the command's environment wins). It never prints the value.
    Both CMS `.env.production.example` templates list the line, and `gq new`'s
    provisioning sequence runs `ploi:fonts` after `ploi:media`.
  - **Readiness.** `gq media check` and `gq site check` report `media-cors`
    (not ready when a CORS preflight for a `GET` from the Frontend isn't
    allowed) and `google-fonts-key` (a warning when the CMS's `.env` lacks
    the key).
- Font caching needs nothing here: GQ Design 0.10 stores font objects with
  `Cache-Control: public, max-age=31536000, immutable` through S3 Uploads;
  other media keep their policy.

Existing Sites: upgrade the exact pin and run `gq sync` (it regenerates
`deploy/ploi/admin.sh` and adds the `ploi:fonts` script), then
`pnpm ploi:fonts` and a CMS release. The deploy step does nothing until the
Site runs GQ Design 0.10 or later. The fleet's media buckets already have the
CORS rule.

## 0.32.0 — 2026-10-31

### Changed

- **The registry credentials are the fleet's, read at use from GQ Platform
  `ops`**
  ([gq-platform ADR 0013](https://github.com/Quick-Release/gq-platform/blob/main/docs/adr/0013-fleet-registry-credentials-read-at-use-from-gq-platform-ops.md)).
  `COMPOSER_AUTH` (the GETQUICK Composer registry login) and
  `GITHUB_PACKAGES_TOKEN` (a classic `read:packages` token for
  `@quick-release/*`) live once in the GQ Platform Sigillo project
  (`01M5Z0QYDH1PPN7N3C4A7KZAXJ`), environment `ops`, instead of a copy in
  every Site's `staging` and `dev`. `gq sigillo run` reads both with the
  operator's own Sigillo login before it starts the command and puts them in
  its environment (pnpm also gets the token as
  `npm_config_//npm.pkg.github.com/:_authToken`, so
  `gq sigillo run local -- pnpm install` needs no `~/.npmrc` token). That
  covers `cms:composer`, `db:sync`, `ploi:release`, `release:package`,
  `ci:deploy` (into the CI Worker), package discovery and `site:check`.
  `gq setup` installs a Site whose `.npmrc` names GitHub Packages with the
  token in pnpm's environment, never a file. A new Site's onboarding copies
  neither; rotating one is a change in GQ Platform `ops` plus
  `pnpm ci:deploy` per Site.
- **GQ Platform `ops` wins over a Site's own copy.** A Site's copy (its
  Sigillo environment or the shell) is used only while GQ Platform `ops`
  can't be read or lacks the name, and `gq sigillo run` then warns, naming
  the secret, never its value. Existing Sites keep working mid-upgrade.
- **`gq ci deploy` requires `GITHUB_PACKAGES_TOKEN` on a commerce Site**
  (its CI install refuses without it), and a missing registry credential's
  error says it comes from GQ Platform `ops` and why gq couldn't read it. So
  do `gq cms composer`, `gq ploi release` and package discovery.
- **The commerce CI install's refusal** points to `pnpm ci:deploy` and GQ
  Platform `ops` instead of Sigillo staging (`infra/ci/cloudflare.ci.ts`,
  `infra/ci/env.ts`; `gq sync` updates them).

### Added

- **`gq doctor` checks the registry credentials:** whether GQ Platform `ops`
  can be read and holds both (with the remedy when it can't: ask a GQ
  Platform admin for access), and a warning for every copy the Site's own
  Sigillo environments still hold, with the
  `gq sigillo secrets <environment> delete <name>` that removes it.

### Upgrading

Bump the pin, `pnpm install`, `gq sync`, then make sure whoever runs the
Site's commands can read GQ Platform `ops` (`pnpm doctor`). Run
`pnpm ci:deploy` so the CI Worker gets the fleet's values. Then delete the
Site's copies `pnpm doctor` lists (`COMPOSER_AUTH` and
`GITHUB_PACKAGES_TOKEN` in `staging`, `COMPOSER_AUTH` in `dev`).

## 0.31.1 — 2026-10-31

### Fixed

- **`gq github setup --app` no longer stops on a repository already in the
  GETQUICK CI installation.** It always called GitHub's
  `PUT /user/installations/{id}/repositories/{repo}` through `gh`, which
  GitHub refused with 403 for an organization owner's `gh` login (an OAuth app
  token), skipping the broker credential, URL and webhook. It now asks GitHub
  as the App first (an installation token limited to Metadata read, then every
  page of `GET /installation/repositories`, then the token is revoked); a
  repository already there is planned as `✓ … in the installation` and not
  added, and `--dry-run` shows the real membership. A missing repository is
  still added through `gh`, before anything else is written; a 403 or 404
  stops with the remedy (an organization owner adds it at the installation's
  settings page, or switches the installation to "All repositories", with its
  trade-off), and which token types GitHub documents for that call. It now
  needs `GQ_CI_GITHUB_APP_ID` and `GQ_CI_GITHUB_APP_PRIVATE_KEY` from GQ
  Platform `ops` as well. See
  [provisioning](https://github.com/Quick-Release/gq-site/blob/main/docs/guides/provisioning.md#when-github-refuses-to-add-the-repository).

## 0.31.0 — 2026-10-31

### Added

- **`gq site check` is a commerce Site's readiness gate**
  ([ADR 0021](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0021-declare-a-commerce-site-ready-through-the-same-gate.md),
  [#26](https://github.com/Quick-Release/gq-site/issues/26)). It no longer
  refuses a commerce Site; `pnpm site:check` checks what the storefront
  Runtime (`@quick-release/storefront` 0.2.2) and GQ eCommerce expose, each
  where it can be observed:
  - **CMS:** `/wp-json/` serves WordPress's REST index (installed, pretty
    permalinks); WooCommerce, GQ Config, GQ eCommerce and GQ Design register
    their routes; `getquick-theme` (or a child) is active, read as the CMS
    check user; the Store API lists products (an empty catalogue warns); and
    GQ eCommerce's customer auth accepts Sigillo staging's
    `GETQUICK_STOREFRONT_PROXY_SECRET`, which also says whether customer
    sign-in is on.
  - **Storefront:** the homepage is a 200 no edge or shared cache could hold;
    a cart round-trips through the Worker (a WooCommerce cart and a cart
    handle kept in `CART_SESSIONS`, found again by a second read); with
    sign-in on, the Worker's `/api/auth/configuration` is `available` (its
    proxy secret is the CMS's) and Sigillo staging has Turnstile's pair, and
    with sign-in off that check warns, since storefront 0.2.2 can't prove the
    Worker's secret then; and a sign-in probe for a made-up account is
    refused at Turnstile, proving the three rate limiters are bound.
  - **Consent and legal pages:** ADR 0019's checks, from GQ Config's
    storefront settings: the Legal Contract's required pages (commerce roles
    included) and controller, GA4 behind the consent Runtime, and no
    third-party host on the homepage.
  - **Independent media:** `gq media check --upload`, as on content.

  Nothing creates an order, a customer or a sign-in. Payments, checkout,
  shipping, tax and catalogue delivery are out of scope. `--local` checks
  the DDEV CMS's REST API, plugins, Store API and theme, and local uploads.
  `gq new --variant commerce` now ends its provisioning sequence with
  `site:check`. Content Site readiness is unchanged.

## 0.30.0 — 2026-10-31

### Added

- **CI reaches GitHub through the GETQUICK CI App, with no token to paste**
  ([gq-platform ADR 0012](https://github.com/Quick-Release/gq-platform/blob/main/docs/adr/0012-fleet-ci-credentials-through-a-github-app-and-token-broker.md)).
  One Quick-Release GitHub App (Contents read, Commit statuses write,
  Metadata read; selected repositories) replaces each Site's fine-grained
  `GITHUB_CI_TOKEN`. Its private key lives only in GQ Platform Sigillo `ops`
  and in the `gq-ci-broker` Worker, which mints installation tokens narrowed
  to one repository for each Site's CI Worker.
  - `gq github app create` creates the App from a manifest: it serves a
    loopback page that posts the manifest to GitHub, an organization owner
    confirms and installs it in a browser, and it stores the App's ID, slug,
    installation and PKCS#8 key, and a generated broker key, in GQ Platform
    `ops`. `--dry-run` prints the manifest.
  - `gq ci broker deploy` (from a Site, under `staging`) refuses until the App
    exists, proves it against GitHub, deploys the broker with the Site's CI
    Wrangler and deploy token from a throwaway directory, sends its secrets
    over stdin and checks its `/health`.
  - `gq github setup --app` adds the Site's repository to the installation
    through your `gh` login, creates or updates the push webhook, stores the
    Site's broker credential and the broker's URL in Sigillo `staging`
    (`GQ_CI_BROKER_TOKEN`, `GQ_CI_BROKER_URL`), and proves the broker mints for
    the repository.
  - The generated CI Worker asks the broker for a token inside each mirror
    and commit-status step, and falls back to `GITHUB_CI_TOKEN`. `gq sync`
    updates `infra/ci` (both variants).
  - `gq ci deploy` sends the broker pair instead of `GITHUB_CI_TOKEN` when the
    secret store has it, and removes a `GITHUB_CI_TOKEN` an earlier deploy left
    on the Worker. Without the pair it works as before.
  - `gq doctor` reports which credential a Site on GitHub uses, warns about a
    leftover `GITHUB_CI_TOKEN`, and fails when the broker's `/health` isn't
    configured.

## 0.29.3 — 2026-10-31

### Fixed

- **The CMS deploy gives a Site with plain permalinks pretty ones, so
  `/wp-json/` reaches the REST API.** A fresh WordPress install has plain
  permalinks, so WordPress doesn't route `/wp-json/`, and GQ Config's
  headless routing then 301-redirects it to the Frontend. On a commerce Site
  that broke the storefront's Store API and auth upstreams (503/400, found on
  Bruaa's staging); on a content Site it breaks `gq content`, `gq media
check`'s REST read, the forms submissions route and a `/graphql`
  `wordpress.graphqlPath` (WPGraphQL's rewrite rule). The default
  `/wp/graphql` matches by path without rewrite rules, so content delivery
  was unaffected, and the content Sites already deployed have a structure in
  their databases. The generated `deploy/ploi/admin.sh` now sets
  `/%postname%/` after the deploy extensions, before `wp rewrite flush`, only
  when `permalink_structure` is empty: a structure an administrator or an
  extension set stays, and one it can't read fails the deploy instead of being
  replaced. Both variants; `gq sync` updates the script. **A Site with a
  deploy extension that does this (Bruaa's `deploy/ploi/admin.d/20-permalinks.sh`)
  can delete it.**
- **`pnpm plan:frontend` plans with the deploy's account and secrets.** It ran
  `alchemy deploy --dry-run` directly, so, unlike `pnpm deploy:frontend`, it
  had no `CLOUDFLARE_ACCOUNT_ID` from `gq.ops.json` `cloudflare.accountId`
  ("Provider 'Cloudflare' is not configured in profile 'default'"), no
  Sigillo staging secrets and, on a content Site, no
  `PUBLIC_WORDPRESS_GRAPHQL_URL`. `infra`'s `plan:frontend` now runs the
  deploy wrapper, `node scripts/deploy-frontend.mjs --dry-run --detailed`,
  with the deploy's checks, and the root `plan:frontend` runs it under
  `gq sigillo run staging` as `deploy:frontend` does; `plan:frontend:raw`
  runs it without. Both variants; `gq sync` updates the managed scripts.
- **An adopting Site's root files get what a new Site's have.** Adopting from
  a gated foundation (Bruaa) left two gaps `gq sync` didn't report:
  - `gq sync --recreate package.json` adds to an existing root `package.json`
    each key of the blueprint's initial one it lacks (the `dev`,
    `frontend:dev`, `build`, `check`, `lint`, `format` and `test` scripts and
    the `@getquick/site`, `sigillo`, `vite` and `vite-plus` devDependencies;
    a dependency in any dependency map counts as there), and changes no key
    it has. The keys it adds are the Site's, not managed. Until now only a
    `package.json` gq created got them, so `gq verify` failed on a missing
    `check` script.
  - `gq sync` and `gq sync --check` warn when `package.json` lacks any of
    those keys, and when `pnpm-workspace.yaml` lists no workspace packages:
    pnpm writes such a file when it installs before `gq sync` has created the
    blueprint's, and sync keeps it as it keeps any create-once file. Each
    warning names the `--recreate` that fixes it. `gq doctor` fails on the
    workspace file and on a missing script `gq verify` runs, and warns about
    the other keys.
  - The commerce guide's "Adopting from a gated foundation" installs the
    bumped `@getquick/site` before syncing, then runs
    `gq sync --recreate pnpm-workspace.yaml --recreate package.json`.
- **The fleet's rate-limit namespace register exists.** The commerce guide
  said to pick unused IDs from a register that didn't exist.
  `blueprint/rate-limit-namespaces.json`, documented in
  `docs/reference/rate-limit-namespaces.md`, lists them by Cloudflare account:
  Ekis 1001–1003 and Bruaa 1007–1009 in `8f38791a8c37b182239af2a385ab3c31`.
  1004–1006, the guide's example, are reserved for documentation and tests in
  every account. `gq doctor` warns when a commerce Site's
  `cloudflare.rateLimitNamespaces` hold an ID another Site holds in the same
  account, a reserved ID, one ID twice, or IDs the register doesn't list for
  it, and the package suite fails when an example in the docs isn't reserved
  or the reference's table differs from the register.

## 0.29.2 — 2026-10-31

### Fixed

- **A new Site's CMS installs again: its GETQUICK pins resolve together.**
  0.29.0 pinned `getquick/gq-design` exactly at 0.9.4 in both CMS skeletons,
  beside `getquick/getquick-theme` 0.5.1 and (commerce) `getquick/getquick-ecommerce`
  0.3.5, which require `getquick/gq-design ^0.3.1`, so `composer install` in a
  new content or commerce Site's `apps/cms` couldn't resolve. Both skeletons
  now pin `getquick/getquick-theme` 0.6.1 and `getquick/gq-support` 0.1.10,
  and the commerce one `getquick/getquick-ecommerce` 0.4.3; theme 0.6.1 and
  eCommerce 0.4.3 require `getquick/gq-design ^0.9.0`. `getquick/gq-config`
  stays 0.4.3 (theme 0.6.1 accepts `>=0.4.0 <1.0`): 0.5.1 adds a server-side
  password policy that would send the local `dev`/`dev` admin to its Profile
  on every wp-admin login, a change a patch release doesn't make. Both
  generated skeletons resolve against the registry, and on WordPress 7.1.3
  `admin.sh`'s steps activate every `wordpress.plugins` entry and
  `getquick-theme`, gq-config loads, and eCommerce 0.4.3 boots on GQ Design
  0.9.4 and registers the storefront's `getquick-config/v1/woocommerce/auth/*`
  routes. It still reads `GETQUICK_STOREFRONT_PROXY_SECRET`, and its auth
  contract is still 0.1.9, which `@quick-release/storefront` 0.2.2 uses.
  A Site's `apps/cms/composer.json` is its own once created, so a Site
  generated by 0.29.0 or 0.29.1 sets those pins itself and runs
  `pnpm cms:composer:update getquick/getquick-theme getquick/gq-support getquick/gq-design`
  (commerce: also `getquick/getquick-ecommerce`).
- **Pins Composer can't install together fail the package suite, offline.**
  `blueprint/package-requirements.json` records what each pinned GETQUICK
  package's pinned version requires of the others, from the registry's
  metadata, and the catalogue check refuses a pin that a recorded
  requirement excludes, a pin moved without its record, and a GETQUICK
  requirement neither skeleton pins. The catalogue now reads the commerce CMS
  skeleton too (`variantComposerFiles`), catalogues `getquick/getquick-ecommerce`,
  and requires each skeleton to pin its variant's packages, at one pin.
  `gq packages check` fails when a record differs from the registry
  (`requirements-drift`), `gq packages propose` holds a move that a pinned
  package's requirement excludes (`unsatisfied`, with its lockstep group:
  GQ Design 0.10.0 while getquick-theme requires `^0.9.0`), and `--write`
  edits both skeletons and the records. An exact pin under `manual` policy is
  reported as `manual` instead of `unsupported-constraint`.
  `scripts/smoke/cms-resolve.sh` resolves both generated skeletons with
  `composer update --dry-run` against the registry and checks each GETQUICK
  package locks at its pin; CI runs it when the repository has a
  `COMPOSER_AUTH` secret, and otherwise skips it with a warning.

## 0.29.1 — 2026-10-31

### Fixed

- **A new commerce Site passes its own root `vp fmt --check`.** In a commerce
  Site generated by 0.29.0, the formatter rewrapped the managed
  `infra/storefront-bindings.ts` and `infra/scripts/deploy-frontend.mjs`, so
  the pre-commit hook (`vp staged`) edited them on the first commit and
  `gq sync --check` then refused with "Local edits to managed files". Both
  templates are now as Oxfmt writes them; `gq sync` updates them in a Site
  that hasn't edited them (one whose hook already reformatted them:
  `git checkout` them to the 0.29.0 text, or delete them, then `gq sync`).
  The commerce Frontend skeleton's `tsconfig.json` and `vite.config.ts`,
  which the formatter also rewrote, are formatted too, and `gq sync` adds a
  managed dependency (GQ Design's npm packages) where it sorts in a sorted
  `package.json` dependency map instead of after its siblings, as the Site's
  formatter orders it. Those three are the Site's own once created: a Site
  generated by 0.29.0 runs `pnpm exec vp fmt --write apps/frontend` once.
  Content Sites, Astro and TanStack, already passed and are unchanged. The
  formatter-stability suite now generates every variant and framework and
  runs the Site's root `vp fmt --check`, offline, and the generated-site
  smokes run it after installing.

## 0.29.0 — 2026-10-30

### Added

- **A commerce Site's Frontend mounts the storefront Runtime**
  ([#89](https://github.com/Quick-Release/gq-site/issues/89) slice 6). The
  commerce skeleton depends on `@quick-release/storefront` 0.2.2 and
  `@quick-release/auth-contract` 0.1.9 (GitHub Packages, pinned exactly,
  nothing from Ekis), configures the Runtime from `gq.ops.json` in
  `src/storefront.server.ts`, mounts it at `/api/auth/*` and `/api/store/*`,
  and gives the router the Runtime's Query client. Installing a generated
  commerce Site therefore needs a `read:packages` token; generating one
  doesn't. The commerce CI Worker (its own `infra/ci/cloudflare.ci.ts` and
  `env.ts`) writes `GITHUB_PACKAGES_TOKEN` to the install container's
  user-level npm config, refusing without it, and hands the storefront's
  secrets to the Frontend's deploy. A Site generated by 0.28.0 adds the same
  by hand: [Add the storefront Runtime](docs/guides/storefront-runtime.md).
  Content Sites' files are unchanged. A commerce Site still has no readiness
  ([#26](https://github.com/Quick-Release/gq-site/issues/26)).

- **GQ Design is pinned as one lockstep group**
  ([#93](https://github.com/Quick-Release/gq-site/issues/93),
  [ADR 0018](docs/adr/0018-ship-gq-designs-contract-and-renderer-as-lockstep-packages.md)).
  `getquick/gq-design` is pinned exactly at `0.9.4` in both CMS skeletons
  (was `*@stable`), and a commerce Frontend's managed keys pin
  `@quick-release/design-contract` and `@quick-release/design-renderer` at
  the same version, so `gq sync` adds them to a commerce Site's
  `apps/frontend/package.json` (run `pnpm install` afterwards). The package
  catalogue gains npm packages (`ecosystem: "npm"`, discovered on GitHub
  Packages with `GITHUB_PACKAGES_TOKEN` or the user's npm config), the
  `exact` policy and `lockstep` groups: `gq packages check` reports the
  newest version every member's registry serves and names a lagging member,
  and `gq packages propose` moves the whole group or none of it. `gq doctor`
  fails a Site whose `composer.lock` and `pnpm-lock.yaml` lock GQ Design at
  different versions, naming both; a content Site, which locks no design
  package, passes. No renderer adapter is generated yet.

### Fixed

- A commerce deploy before provisioning names the missing
  `gq.ops.json domains.admin` instead of crashing.

## 0.28.0 — 2026-10-30

### Added

- **`gq new --variant commerce` generates a commerce Site**
  ([#89](https://github.com/Quick-Release/gq-site/issues/89) slices 1–5,
  [ADR 0017](docs/adr/0017-generate-commerce-sites-from-the-variant-alone.md)).
  The variant alone selects a Site's skeletons and managed files:
  `ownership.json` entries take `variants`. A commerce Site gets a Bedrock CMS
  with WooCommerce 11.2.1 and GQ eCommerce 0.3.5 and no WPGraphQL, a minimal
  TanStack Start Frontend on Vite+ (no storefront Runtime yet), an Alchemy
  `Website.Vite` deploy that applies the bindings the storefront Runtime's
  `infra.json` declares once the Frontend depends on it, and a token-free
  `.npmrc` for `@quick-release`. `gq.ops.json` gains
  `cloudflare.rateLimitNamespaces` and refuses `wordpress.languages` on
  commerce. On commerce, `gq frontend secrets` generates the storefront's
  proxy secret and keyrings, `gq ploi provision` gives the CMS the proxy
  secret, `gq ci deploy` forwards the storefront secrets and
  `GITHUB_PACKAGES_TOKEN`, and `gq db sync` (still live-to-local only)
  anonymises customers and orders before WordPress reads the copy. `gq site
check`, `gq frontend refresh`, `gq frontend events check` and `gq ploi
events` refuse a commerce Site: it has no readiness yet
  ([#26](https://github.com/Quick-Release/gq-site/issues/26)), and passing
  `gq verify` doesn't make it ready. CI's `generated-commerce` job proves a
  generated commerce Site installs with a frozen lockfile, stays in sync and
  verifies. See [Commerce sites](docs/guides/commerce-sites.md).

### Changed

- The shared `deploy/ploi/admin.sh` records `SITE_VARIANT`; on commerce it
  runs `wp wc update` after activating the plugins and skips the
  wpgraphql-blocks dependency patch. Content Sites run as before.

## 0.27.0 — 2026-10-30

### Added

- **Agent access to production CMS content**
  ([#137](https://github.com/Quick-Release/gq-site/issues/137),
  [gq-platform ADR 0011](https://github.com/Quick-Release/gq-platform/blob/main/docs/adr/0011-agent-access-to-production-cms-content.md)).
  `gq content get|diff|validate|put` read and write one page's or post's raw
  block markup over REST, as the Site's agent user (an Editor, by an
  application password) behind Cloudflare Access: with the agent's service
  token or a person's `cloudflared access login` session. `get` writes
  `content.raw` or its parsed block tree (`.json`), which is what an edit
  changes; `validate` writes the result to the same post in the Site's DDEV
  CMS and fails if KSES changes it or the block editor (in a headless Chrome)
  marks any block invalid or unregistered; `put` refuses bytes that didn't
  pass `validate` and a post changed since `get`, writes once and confirms
  the new revision, the rollback. The Sigillo names `GQ_CMS_AGENT_USERNAME`,
  `GQ_CMS_AGENT_APPLICATION_PASSWORD`, `GQ_CMS_AGENT_ACCESS_CLIENT_ID` and
  `GQ_CMS_AGENT_ACCESS_CLIENT_SECRET` go only to the configured CMS origin
  and the page, post and revision routes, never through a redirect.
  `gq wp` is break-glass WP-CLI: the host comes from `gq.ops.json` or Ploi,
  the command runs as a Ploi one-off script from an allowlist (no raw SQL,
  PHP or bulk or destructive commands), and a write runs `gq db backup`
  first; `post update <id> <file>` confirms the stored bytes and the new
  revision. `scripts/smoke/cms-content.sh` proves the route on a real
  WordPress. See
  [Agent access to production CMS content](docs/guides/cms-content.md).

## 0.26.0 — 2026-10-29

### Added

- **A Frontend behind an external proxy**
  ([#134](https://github.com/Quick-Release/gq-site/issues/134)). The new
  optional `gq.ops.json` key `domains.frontendProxy` (with
  `domains.frontendTarget`) says that a reverse proxy we run outside
  Cloudflare serves `domains.frontend`, with a certificate of its own, and
  forwards to `frontendTarget`, with `Host` and SNI `frontendTarget`. Use
  it when the client requires a certificate authority Cloudflare can't serve.
  The production Frontend deploy (Astro and TanStack) then gives the Worker
  the Custom Domain `frontendTarget` and no Cloudflare for SaaS route.
  `domains.frontend` stays the public, canonical origin.
  `frontendProxy.trustedProxies` lists the proxy's addresses (IPv4 or IPv6,
  or CIDRs). The production Worker gets them as `GQ_TRUSTED_PROXIES`, and the
  form and consent routes pass them to `@getquick/content` as
  `trustedProxies`.
  `gq cloudflare custom-hostname` refuses such a Site and says why. `gq
offboard` cuts no route for it, and lists the proxy and the public
  hostname's DNS as manual steps. See
  [A Frontend behind an external proxy](docs/guides/provisioning.md#a-frontend-behind-an-external-proxy).

### Changed

- The content package pair moves to **0.4.2** (`getquick/gq-content` and
  `@getquick/content`, tag `v0.4.2`). It adds `trustedProxies` to
  `createFormsServer` and `createConsentServer`, and its rate limits key an
  IPv6 visitor by its /64. See
  [0.4.0 to 0.4.2](docs/guides/content-pair-migration.md#040-to-042-getquicksite-0260).

### Fixed

- The managed `/gq/forms/` and `/gq/consent` routes pass `siteOrigins` (the
  origins of `domains.frontend` and `domains.frontendTarget`) to
  `@getquick/content`. Behind an external proxy, a browser's post from the
  public hostname is then the Site's own, not a cross-site 403. A TanStack
  Site's consent handler is in `apps/frontend/src/site.server.ts`, which `gq
sync` creates once and doesn't update: an existing TanStack Site adds
  `siteOrigins` and `trustedProxies` to its `createConsentServer` call by hand.

## 0.25.0 — 2026-10-27

### Added

- **A Frontend on the client's own domain**
  ([#131](https://github.com/Quick-Release/gq-site/issues/131)). The new
  optional `gq.ops.json` key `domains.frontendTarget` says that
  `domains.frontend` is outside the Cloudflare zone and is served as a
  Cloudflare for SaaS custom hostname. It names the Frontend's hostname in
  the zone, which the public one CNAMEs to. `domains.frontend` stays the
  public, canonical hostname everywhere it is read. The production
  Frontend deploy (`infra/frontend.run.ts`, Astro and TanStack) keeps its
  Custom Domain on `frontendTarget` and adds the route
  `<domains.frontend>/*` on the zone.
- `gq cloudflare custom-hostname [--dry-run]` creates the custom
  hostname: TXT ownership pre-validation and a DV certificate that
  delegated DCV renews. It then prints the DNS records the client adds:
  the ownership TXT, the `_acme-challenge` CNAME and the traffic CNAME.
  `gq cloudflare custom-hostname status [--json]` checks the fallback
  origin, the hostname, its certificate, the route, the client's CNAME and
  their CAA records (`letsencrypt.org`, `pki.goog`, `ssl.com` must be
  allowed), and exits 1 until all are right. Enabling Cloudflare for SaaS
  and setting the fallback origin are done once per zone, by hand, and
  never to a Site's own Frontend host: both commands say when the fallback
  origin is missing or is this Site's. See
  [A Frontend on the client's own domain](docs/guides/provisioning.md#a-frontend-on-the-clients-own-domain).

- **TanStack Start Frontends**
  ([#130](https://github.com/Quick-Release/gq-site/pull/130)). The new
  optional `gq.ops.json` key `framework` (`"astro"` or `"tanstack"`) picks
  the Frontend's framework, separately from `variant`. Left out, it is
  `"astro"`, so existing Sites keep Astro. A TanStack content Frontend
  needs `contentRuntime: "package"`. `gq sync` manages its `/gq` route
  adapters (events, refresh, consent and, with `forms`, forms), and the
  production deploy uses Alchemy's `Cloudflare.Website.Vite`, with the
  same Stack, D1 and consent identities as Astro. `gq doctor` and
  `gq site check` give advice that fits the framework.
  `scripts/smoke/tanstack-check.mjs` builds and runs a generated TanStack
  Frontend in workerd, in CI. See
  [Frontend frameworks](docs/reference/frontend-frameworks.md).

### Changed

- `gq new` creates TanStack Start Frontends by default. `--framework astro`
  still creates the Astro skeleton. Existing Sites aren't migrated: changing
  `framework` means replacing the Site's own app.
- `gq offboard` removes a custom hostname's route and records it in
  `offboarded.cut.workerRoutes`, and `--restore` adds it back. The custom
  hostname itself stays on the zone. `gq offboard --archive` deletes DNS
  records at `domains.frontendTarget` instead of `domains.frontend`, and
  lists deleting the custom hostname as a manual step. While a Site is
  offboarded, `gq cloudflare custom-hostname` refuses to run; its `status`
  still works.

## 0.24.1 — 2026-10-26

### Fixed

- **Form submissions reach Gravity Forms.** The CMS's `content-api.php`
  closed the whole REST API to anonymous callers, so every post from the
  `/gq/forms/` route failed with `401 rest_auth_required`. Its gate now lets
  an anonymous request through only when it is a `POST`, without a method
  override, to exactly `/gf/v2/forms/<id>/submissions`, while gq-content's
  forms module reports Gravity Forms active. The REST index, reading forms or
  entries and every other route stay closed
  ([The CMS's REST gate](docs/guides/forms.md#the-cmss-rest-gate)).
  `content-api.php` is created once, so `gq sync` doesn't change an existing
  Site's copy: a Site with `forms` adds the exception by hand, and
  `gq doctor` fails one whose copy still closes submissions.

### Added

- `scripts/smoke/cms-rest-gate.sh`, run in CI: the generated `content-api.php`
  on a real WordPress over HTTP, with stand-ins for Gravity Forms' routes and
  gq-content's forms module.

## 0.24.0 — 2026-10-26

### Added

- **Headless Gravity Forms**
  ([gq-platform ADR 0009](https://github.com/Quick-Release/gq-platform/blob/main/docs/adr/0009-headless-gravity-forms.md)).
  The optional `gq.ops.json` key `forms` (`provider: "gravityforms"`, `spam`:
  `"honeypot"` and/or `"turnstile"`) needs `contentRuntime: "package"` and
  `gravityforms` in `wordpress.plugins`. With it, `gq sync` manages
  `apps/frontend/src/pages/gq/forms/[...rest].ts`, which hands
  `POST /gq/forms/<id>` to `@getquick/content/forms/server`'s
  `createFormsServer`, using the descriptor published with the posting page.
  Without the key, sync writes no form route, and it removes one it wrote that
  the Site hasn't edited. The managed route holds no form logic. New Sites'
  `src/lib/content.ts` passes `forms: Boolean(manifest.forms)`; existing Sites
  add `forms: true` themselves. Rendering the `gravityforms/form` block stays
  Site-owned: see [Headless Gravity Forms](docs/guides/forms.md).
- The Frontend deploy binds `FORMS_RATE_LIMITER` on a Site with forms. When
  the Site chose Turnstile, it also binds `TURNSTILE_SECRET_KEY` (a secret) and
  `TURNSTILE_SITE_KEY` (plain) from Sigillo staging, and refuses to deploy
  without them. An optional `GQ_FORMS_ACCESS_CLIENT_ID` and
  `GQ_FORMS_ACCESS_CLIENT_SECRET` pair serves a CMS whose submissions path is
  behind Cloudflare Access; half a pair is refused. CI forwards all four.
- Readiness adds a `forms` area to `gq site check`. `gravity-forms` checks
  that the CMS's WPGraphQL has gq-content's `getquickForms`. `form-fields`
  checks every form that published content references with `formsReadiness`.
  `spam-controls` checks Turnstile's keys, and `cms-access` checks the Access
  pair. `gq site check --local` runs `wp gq-forms status --format=json` in
  DDEV. `gq doctor` checks the form route, the runtime opt-in and Turnstile's
  keys in Sigillo staging.

### Changed

- Pin `@getquick/content` and `getquick/gq-content` to the 0.4.0 pair, which
  adds the forms capability. Nothing changes for a Site that doesn't opt in.
  Existing package-runtime Sites upgrade `@getquick/site`, run `gq sync`,
  install both halves, and commit both lockfiles
  ([0.3.2 to 0.4.0](docs/guides/content-pair-migration.md#032-to-040-getquicksite-0240)).

## 0.23.2 — 2026-10-24

### Fixed

- Adopt the `@getquick/content` / `getquick/gq-content` 0.3.2 pair through
  the normal managed keys. Existing package-runtime Sites upgrade the root
  blueprint, run `gq sync`, then install and commit both dependency locks.
- Validate the published runtime's `databaseId`, `getquickBlocksJson` and
  resolved `theme` fields in the skipped GraphQL schema probe, so the Site
  check catches a CMS that cannot serve the pinned runtime's queries.
- New content Sites compose the resolved publication theme, scoped Preflight
  and canonical presentation CSS across body and selected chrome, with exact
  Tailwind 4.3.3 pins. Shared navigation, Carousel, Hero and Cover video
  initializers follow the layout's cleanup/remount lifecycle. Post/Site
  contexts and Query preloads use existing publication loaders.
- Remove superseded starter Container spacing/caps and Hero viewport/breakout
  appearance. These defaults deliberately change appearance; they are not a
  compatibility resolver. Existing create-once Site layouts/styles require
  deliberate adoption; sync updates managed pins and adapters only. See
  [presentation adoption](docs/guides/content-pair-migration.md#031-to-032-getquicksite-0232)
  for the paired release and Site-owned file steps. Immutable producer and
  explicitly supporting inputs retain separate provenance and bounded checks.

## 0.23.1 — 2026-10-23

### Fixed

- Pin `@getquick/content` and `getquick/gq-content` to the published 0.3.1
  pair ([runtime release](https://github.com/Quick-Release/gq-content/releases/tag/v0.3.1),
  source `cbf2925`). CMS-selected Grid blocks retain their responsive column
  classes; the runtime supplies shared styles for chrome and content.
- New Sites render `designGridStyle()` from `@getquick/content` once in the
  layout's document head. Existing Sites must add the same head style manually:
  `Layout.astro` is create-once and sync does not edit it. See
  [Grid adoption](docs/guides/content-pair-migration.md#030-to-031-getquicksite-0231).
  Sync updates both managed pins; install both dependencies and commit lockfiles
  before releasing the CMS and Frontend together. No CMS resave or data migration
  is required. Site per-block renderers and configured column counts remain in force.

## 0.23.0 — 2026-10-23

### Added

- **Optional trusted private Site preview bindings** ([#122](https://github.com/Quick-Release/gq-site/pull/122)).
  The manifest accepts HTTPS `preview.cmsUrl` and `preview.audience`, and the
  new `@getquick/site/preview-bindings` export validates them before deployment.
  Configured previews require a dedicated trusted Site CMS username/application
  password pair; an optional Access service pair adds gateway authentication.
  Managed Frontend deployment binds private credentials as Redacted Worker
  secrets outside explicit `Website.env`; CI forwards them to the release step.
  Partial, malformed or orphaned configuration fails closed. Sites without
  preview configuration or secrets keep their existing behavior.
- **Preview trust and adoption guidance** documents the dedicated low-privilege
  CMS identity, private Sigillo/CI injection, rotation and pending human review
  and public-delivery acceptance. Alchemy merges bindings before building:
  build code and dependencies can read credentials and must be trusted not to
  serialize or log them. This is not build-process isolation.

Existing Sites: after publication, upgrade the exact `@getquick/site` pin,
install and run `gq sync`, reviewing all intervening managed changes. Add the
Site-owned server routes/helper and optional manifest configuration separately;
arrange the dedicated CMS identity, private credentials and any Access policy
before a separately authorized deployment. See
[private draft preview configuration](docs/reference/manifest.md#draft-preview-bindings).
This release prepares blueprint plumbing; it does not establish live preview,
human review or public-delivery acceptance (Design issues 66/67).

## 0.22.0 — 2026-10-23

### Changed

- **New Sites pin the gq-content 0.3.0 pair** (was 0.2.0): `getquick/gq-content`
  and `@getquick/content` exactly `0.3.0`
  ([Quick-Release/gq-content v0.3.0](https://github.com/Quick-Release/gq-content/releases/tag/v0.3.0),
  tag at `a84d4db`), in the managed keys, the CMS and Frontend skeletons, and
  `@getquick/site`'s own dependency. 0.3.0 serves the header and footer
  editors select in GQ Design's Header & Footer with the site chrome, as
  `SiteChrome.header` and `.footer` (`{ title, blocks }` or null), and
  renders them with `content.renderDesignPattern`
  ([gq-content ADR 0006](https://github.com/Quick-Release/gq-content/blob/v0.3.0/docs/adr/0006-serve-cms-selected-header-and-footer-patterns-with-site-chrome.md)).
  There is no new D1 migration. The content-pair smoke checks 0.3.0's
  published integrity and ZIP.
- **The content skeleton's layout renders the selected header and footer**
  (`apps/frontend/src/layouts/Layout.astro`, created once). Each region
  renders through `renderDesignPattern`, and the layout keeps its own header
  (logo and primary menu) when the chrome serves none; the language switcher
  and the consent footer stay. A Site block without saved HTML needs a
  renderer the Site passes in `blocks`; until then it renders nothing and is
  logged. The skeleton's stubbed WordPress answers `header` and `footer`, and
  a rendered-route test proves a selected pattern replaces the Site's own.
  Patterns need GQ Design 0.4.1 or newer on the CMS (`getquick/gq-design` is
  required at `*@stable`, so a Site's `composer.lock` decides).
- The readiness schema test leaves out 0.3.0's entry query by `nodeByUri`,
  which runs only on a Site that configures `collections`. `gq site check`
  doesn't require `designPattern`: a CMS without it still serves the chrome.

Existing Sites on the pair: upgrade `@getquick/site`, run `gq sync`, update
both lockfiles, then follow
[0.2.0 to 0.3.0](docs/guides/content-pair-migration.md#020-to-030-getquicksite-0220):
GQ Design 0.4.1+, port the layout's header and footer by hand, add
`header: null, footer: null` to chrome stubs, and refresh the whole Site
after the release.

## 0.21.0 — 2026-10-22

### Added

- **Offboarding archives and deletes the consent records**
  ([#114](https://github.com/Quick-Release/gq-site/issues/114); ADR 0019,
  ADR 0011). `gq offboard --archive` now finds each stage's consent database
  (`<project>-fe-consent[-<stage>]`) and purge Worker
  (`<project>-consent-purge[-<stage>]`): production's by name, another
  stage's when the stage is tied to the project by its `PUBLICATION_DB`
  binding, and its purge Worker only when it binds that stage's database
  as `CONSENT_DB`. The archive exports each database beside
  `publications*.sql` (`consent.sql`, `consent-<stage>.sql`), and
  `manifest.json` records them under `sources.frontend[.stages[]].consent`.
  Once the archive is verified, each purge Worker and then each consent
  database is deleted, before the Frontend's Workers and stores, and a rerun
  picks up where a failed one stopped. A look-alike named for a stage
  nothing ties to the project is listed for the operator and left alone. A
  Site without a consent Runtime offboards exactly as before.
  - The archive then holds visitors' consent records, personal data: the
    [consent guide](docs/guides/consent.md) and the
    [offboarding guide](docs/guides/offboarding.md) say so, and that
    CONSENT-1's retention (CN-R10) governs how long the archive keeps them.
  - `consentDatabaseName` and offboarding share one source for the consent
    names (`src/offboard/names.mjs`).
- **A Site's consent retention, from `gq.ops.json`**
  ([#115](https://github.com/Quick-Release/gq-site/issues/115); CN-R10,
  ADR 0019). The new optional `consent.retentionDays` (a whole number of
  days from 1 to 1826, validated by the schema and `gq doctor`) is how long a
  consent record is kept after its decision stops being in force. When it is
  set, the Frontend's deploy (`infra/consent.ts`, `infra/frontend.run.ts`)
  binds it as the plain variable `CONSENT_RETENTION_DAYS` to the Frontend
  and the purge Worker from that one value. The managed purge entry
  (`apps/frontend/workers/consent-purge.ts`) and the content skeleton's
  managed `/gq/consent` routes pass it to `createConsentServer` as
  `retentionDays`, so the purge deletes by the retention the read endpoints'
  `check()` reports. Left out, nothing is bound and both keep the consent
  Runtime's default (1826 days). A Site whose consent routes are its own adds
  the same `retentionDays` line ([consent guide](docs/guides/consent.md#the-sites-retention)).

### Fixed

- **The content skeleton's `src/lib/content.ts` is formatter-stable for any
  project name** ([#113](https://github.com/Quick-Release/gq-site/issues/113)).
  For a name of four characters or fewer (e.g. `acme`), the line building the
  CMS's DDEV GraphQL URL fit in 100 columns, so `vp fmt --check` failed in
  `apps/frontend` and a new Site's pre-commit hook rewrote the file on its
  first commit. The DDEV project name is now its own constant. The
  formatter-stability test now also checks the create-once files `gq new`
  renders, for 1-, 4- and 40-character names. (`.astro` files aren't
  formatted by `vp fmt` or the pre-commit hook.) Existing Sites can keep their
  file; `vp fmt --write` fixes it once.

## 0.20.1 — 2026-10-22

### Added

- **New content Sites compose the consent Runtime**
  ([#110](https://github.com/Quick-Release/gq-site/issues/110); CONSENT-1
  and LEGAL-1 under Platform ADR 0008, **Proposed**). The content skeleton
  composes `@getquick/content` 0.2.0's consent UI, routes and runtime option
  at its documented seams, and copies none of its logic:
  - `src/lib/content.ts` passes `consent: { services: [], cmsSettings: true, firstPartyHosts }`
    to `createContentRuntime`: published bodies' third-party embeds become
    placeholders at delivery, and each language's chrome carries GQ Config's
    Legal Contract and GA4 toggle. The Site's Frontend and media domains are
    first party.
  - `src/layouts/Layout.astro` renders `consentPage()`: its configuration
    and styles in `<head>`, the banner and preferences dialog first in
    `<body>`, the legal links and **Cookie settings** in a new `<footer>`,
    and `startConsent()` in a script. With no optional service there is no
    banner; GQ Config's GA4 toggle adds it.
  - `src/pages/gq/consent.ts` and `src/pages/gq/consent/[...rest].ts` are
    new **managed** route adapters (on a Site with
    `"contentRuntime": "package"`, as `gq/events.ts` and `gq/refresh.ts`):
    `createConsentServer({ siteId: project, bindings }).handle()`, else 404.
    The provisioned consent database is now written and read.
  - The Frontend's stub CMS answers `ConsentSettings`, and its tests assert
    the composition through Astro's Container API.

  `gq sync` adds the two routes to a 0.20.0 Site and never touches its
  layout or `lib/content.ts`; [Consent and legal pages](docs/guides/consent.md#adopting-it-on-an-existing-site)
  gives the exact change to make by hand.

- **`scripts/smoke/consent.sh`** (CI's `consent` job): a generated Site's
  Frontend, built by Alchemy and served in workerd with a local D1
  publication store and consent database, passes gq-content's
  `runConsentAcceptance` in Chromium on representative routes, records a
  decision at `POST /gq/consent` and reads it back with the bearer, and is
  ready by `gq site check`'s consent part with GA4 on; monolingual and
  bilingual. `scripts/smoke/acceptance.sh` runs it too. `playwright` is a
  development dependency.

## 0.20.0 — 2026-10-22

### Changed

- **New content Sites run the Content Runtime from the gq-content package
  pair** ([ADR 0020](docs/adr/0020-wire-new-content-sites-to-the-gq-content-package-pair.md);
  [#77](https://github.com/Quick-Release/gq-site/issues/77)). `gq new` no
  longer copies the runtime into a Site. It writes
  `"contentRuntime": "package"` in `gq.ops.json`, and the Site requires the
  CMS plugin `getquick/gq-content` and the Frontend package
  `@getquick/content`, both exactly `0.2.0`
  ([Quick-Release/gq-content v0.2.0](https://github.com/Quick-Release/gq-content/releases/tag/v0.2.0)).
  On such a Site, `gq sync` manages:
  - the two pins, as managed keys in `apps/cms/composer.json` and
    `apps/frontend/package.json`. `gq sync --check` fails while they
    disagree, naming both;
  - the route adapters `apps/frontend/src/pages/gq/events.ts` and
    `refresh.ts`, which hand requests to the package's `handleEvent` and
    `handleRefresh`.
    The Frontend skeleton configures the runtime in `src/lib/content.ts`
    (create-once) and its pages import the package's delivery and HTML
    helpers (#2 in gq-content). The CMS skeleton defines `GQ_CONTENT_SITE_ID`
    as the project. The copied delivery, store, events, reconciliation,
    WPGraphQL client, HTML helpers, their tests, the five SQL migrations and the
    CMS's three event mu-plugins are gone from the skeletons. The generated
    Frontend keeps its rendered-route test of what the Site composes.
- **The publication store's migrations come from the installed package.**
  `infra/frontend.run.ts` and `infra/scripts/deploy-frontend.mjs` take them
  from a Site's own `apps/frontend/migrations` when it has them, and
  otherwise, on a Site on the pair, from `@getquick/content/migrations`
  installed in `apps/frontend`. An older Site that installs the package for
  consent alone gets no store from it. Installing the package is what switches durable delivery
  on.
- **`blueprint/packages.json`** catalogues `getquick/gq-content`
  (`manual`): its pin moves only with `@getquick/content`'s.
- **ADRs 0003–0010 and 0013** are superseded in part: their runtime
  decisions by gq-content's ADR 0002; their provisioning parts stay.
- **Proofs.** `scripts/smoke/content-pair.sh` (CI's `content-pair` job,
  replacing `frontend-runtime`) proves that a generated Site wires the
  pinned pair: its pins and their published integrity, the crontab's
  command against the CMS plugin's published ZIP (by SHA-256), the
  migrations the deploy resolves, and the Frontend served in workerd with a
  local D1 store through its `/gq` routes, `gq frontend refresh` and
  `gq frontend events check`. The runtime-behaviour proofs moved to
  gq-content with the runtime: `frontend-runtime.sh`,
  `frontend-languages.mjs` and `cms-events.sh` are removed, and
  `cms-polylang.sh` keeps only the Polylang provisioning half.
  `test/site/schema.test.mjs` now checks `gq site check`'s schema fields
  against the pinned package's queries.
- `@getquick/site` depends on `@getquick/content` 0.2.0 exactly (was
  0.1.0), the version new Sites pin. 0.2.0 adds the content extension a
  Site uses to carry its own fields
  ([gq-content ADR 0004](https://github.com/Quick-Release/gq-content/blob/v0.2.0/docs/adr/0004-carry-a-sites-own-content-as-a-typed-extension.md));
  its D1 migrations are byte-identical to 0.1.0's.
- **Moving an existing Site onto the pair** has its guide,
  [docs/guides/content-pair-migration.md](docs/guides/content-pair-migration.md):
  set `contentRuntime`, delete the copied runtime (its `/gq` routes first,
  which `gq sync` otherwise stops on as local edits, and
  `apps/frontend/migrations`, which the deploy otherwise keeps using), run
  `gq sync --recreate apps/frontend/src/lib/content.ts`, define
  `GQ_CONTENT_SITE_ID` in the CMS, carry the Site's own fields through the
  package's `extension`, and refresh the whole Site after the release.

Existing Sites: nothing changes. A Site without `contentRuntime` keeps its
copied runtime, and `gq sync` neither adds the pair nor rewrites or deletes
its copies; it only stops recording the dropped create-once files in
`gq.lock.json`. Moving an existing Site onto the pair is a separate
migration.

## 0.19.1 — 2026-10-22

### Added

- **Consent records, provisioned in the EU** ([ADR 0019](docs/adr/0019-record-visitors-consent-in-a-separate-eu-database.md);
  gq-platform ADR 0008, Proposed). A Frontend with the consent Runtime
  (`@getquick/content` exporting `./consent/migrations`) deploys with its own
  consent database, `<project>-fe-consent[-<stage>]`, created with
  `jurisdiction: "eu"` and migrated from the Runtime, bound as `CONSENT_DB`
  beside `CONSENT_RATE_LIMITER` and the `CONSENT_READ_TOKEN` secret, and a
  daily purge Worker, `<project>-consent-purge[-<stage>]`, that calls the
  Runtime's `purge()`. New managed files: `infra/consent.ts` and
  `apps/frontend/workers/consent-purge.ts`. A Frontend without the Runtime
  deploys as before.
- **`gq frontend secrets`** generates `CONSENT_READ_TOKEN`; CI releases and
  `pnpm deploy:frontend` bind it; **`gq ploi events`** writes it to the CMS's
  `.env` as `GETQUICK_CONSENT_READ_TOKEN`, with `GETQUICK_FRONTEND_URL`.
- **`gq doctor`** fails on a consent database outside `eu`.
- **`gq site check`** gains a _Consent and legal pages_ part: `legal-pages`
  (GQ Config's Legal Contract: a missing required page or an incomplete
  controller isn't ready; an untranslated page warns), `consent-runtime`
  (GA4 on in GQ Config without the consent Runtime isn't ready) and
  `third-party-hosts` (a homepage loading from a host outside the Site, or an
  embed the Runtime blocked, isn't ready). `cms-events` also compares the
  CMS's consent read token with Sigillo's.

### Changed

- The CMS skeleton requires `getquick/gq-config` 0.4.3 (the Legal Contract
  and Consent tab).
- `@getquick/site` depends on `@getquick/content` 0.1.0 exactly: readiness's
  third-party scan is gq-content's own `scanConsentHtml`.
- New Sites' `pnpm-workspace.yaml` lets `@getquick/content` and
  `@quick-release/storefront` install the day they are released, as
  `@getquick/site` already could.

### Tested with

`getquick/gq-config` 0.4.3, `@getquick/content` and `getquick/gq-content`
0.1.0 (tag `v0.1.0`, `51a9f3e`) and `@quick-release/storefront` 0.2.1, with
their integrities in the [consent guide](docs/guides/consent.md#tested-platform-release-combination).
The skeletons don't pin gq-content or the storefront yet (#77, #89).

Existing Sites: upgrade the exact pin and run `gq sync`; nothing changes for
a Frontend without the consent Runtime. A Site's pnpm may hold back
`@getquick/content`, now a dependency of `@getquick/site`, for its minimum
release age: add `"@getquick/content"` to `minimumReleaseAgeExclude` in its
`pnpm-workspace.yaml`. A Site whose GQ Config predates
0.4.3, has unassigned legal pages or loads third-party hosts is no longer
ready under `gq site check`. Adoption: [consent guide](docs/guides/consent.md).

## 0.19.0 — 2026-10-21

### Added

- **`gq release package <composer-package>`** (`pnpm release:package`, a new
  managed script): a fast CMS redeploy of one GETQUICK Composer package. From
  a clean tree it runs `composer update <package>` in `apps/cms` with the
  registry login, syncs and checks the current `VERSION` as `release prepare`
  does, commits the lock (`Update <package> to <version>`, with the commit of
  a `dev-*` version), and deploys that commit with `gq ploi release`. No tag,
  push or version bump; push the commit afterwards. An offboarded Site
  refuses it like `release push`.

### Documented

- **A Site on a branch.** A Site may require a GETQUICK package from a branch,
  such as `"getquick/gq-design": "dev-main as 0.5.99"` (the alias keeps
  getquick-theme's `<1.0` constraint satisfiable). `gq sync`, the release
  commands, `gq ploi release` and package discovery never rewrite the
  requirement or reject a lock that pins a branch commit; tests now hold
  that. The registry must serve the branch's archive for the server's
  `composer install`.

Existing Sites: upgrade the exact pin and run `gq sync`, which adds the
`release:package` script to `package.json` (and updates `gq.lock.json`).

## 0.18.3 — 2026-10-18

### Fixed

- **Composer plugins in the Cloudflare CI image.** CI steps run as root, and
  non-interactive Composer disables every plugin for root unless it detects
  Docker, which Cloudflare's containers aren't. `composer/installers` then
  left WordPress plugins and themes in `vendor/`, and 0.18.2's dependency
  patch failed on a missing `web/app/plugins/wpgraphql-blocks/plugin.php`.
  The managed `infra/ci/Dockerfile` now sets `COMPOSER_ALLOW_SUPERUSER=1`,
  Composer's supported switch, and installs GNU `patch`, which the patch
  runner needs and the image lacked. The CMS `composer.json`'s
  `allow-plugins` still decides which plugins run; secrets, the install
  command and patch verification are unchanged.
- **CI install proof.** `scripts/smoke/ci-composer.sh` builds a generated
  Site's CI image and runs the install step's own Composer command as root
  on a clean CMS, with Composer's Docker detection off as on Cloudflare:
  every WordPress package lands in its installer path, the patch applies with
  the reviewed hashes, the CMS lint and tests pass, a plugin missing from
  `allow-plugins` is still refused, and without the switch the install fails
  as it did in CI. GitHub CI runs it on every push.

Existing Sites: upgrade the exact pin and sync, which regenerates only
`infra/ci/Dockerfile` (and `gq.lock.json`); nothing site-owned changes. CI
reads the image only when the CI Worker is deployed, so **redeploy the CI
Worker** (`pnpm ci:deploy`) before the next CI run or release tag; pushing the
synced Dockerfile alone keeps the old image. See
[Adopt the CI image fix](docs/guides/dependency-patches.md#adopt-the-ci-image-fix-0183).

## 0.18.2 — 2026-10-17

### Fixed

- **Shared wpgraphql-blocks 2.2.0 warning patch.** Manage the reviewed patch
  and PHP runner through `gq sync`. New CMS apps apply it through Composer's
  autoload event locally and in CI/production; both full and Composer-only
  Ploi deployments verify it after restoring shipped code. Reinstalls through
  `gq cms composer reinstall` rebuild autoloads to run the same lifecycle.
  Stage and verify both files before replacement, repair partial application,
  reject unsupported versions/source drift and lint even on reruns. Preserve
  response bytes without changing global PHP error reporting.
- **Patch verification** covers upstream sources, reruns, partial file/hunk
  repair, drift, PHP syntax, actual Composer events and registered resolver
  response/query-argument equivalence across all 32 blocks argument combinations.

Existing Sites upgrade the exact `@getquick/site` pin, sync, and merge the
Composer scripts into their site-owned CMS `composer.json` before deployment.
See [adoption and Nomia extension retirement](docs/guides/dependency-patches.md)
for the staged rollout, publication steps and Site-local production audit.

## 0.18.1 — 2026-10-14

### Fixed

- **CMS blueprint dependency versions.** Pin WordPress to 7.1.3 and the
  bundled plugins and themes to their latest stable registry releases. GQ
  Design uses `*@stable` so Composer updates can select the latest compatible
  stable release, including new major versions. Exact GETQUICK pins use
  `manual` catalogue policy. Raise the CMS's PHP minimum to 8.4.1 to match
  its GETQUICK dependencies and existing DDEV and CI runtimes.
- **Bilingual CMS proof** now uses GQ Polylang for WPGraphQL 0.1.3.

Existing Sites must deliberately update their CMS `composer.json` and commit
the resulting `composer.lock`; `gq sync` preserves this create-once file.

## 0.18.0 — 2026-10-08

### Added

- **Blueprint package discovery and upgrade proposals.** A declarative
  catalogue, `blueprint/packages.json`, lists the GETQUICK Composer plugins
  and themes with their upstream repository, discovery mechanism, canonical
  registry, variants and policy. It holds no constraints: the pins stay in
  the CMS `composer.json` template. `gq packages check` reports each
  package's constraint, its newest stable upstream and installable registry
  versions with provenance, a target and blockers.
  `gq packages propose --latest` proposes caret-compatible upgrades.
  `--write` applies them to the template in a gq-site checkout and changes
  nothing else. `getquick/gq-theme` is catalogued but never proposed in
  place of `getquick/getquick-theme`. Fleet updates and lockfiles are
  deferred ([Blueprint packages](docs/reference/packages.md)).

## 0.17.7 — 2026-10-06

### Fixed

- **Explicit canonical CMS GraphQL paths.** Set `wordpress.graphqlPath` to
  `/graphql` for a matching Access application and origin gate, or retain the
  existing `/wp/graphql` default. Production readiness and generated Frontend
  build configuration use the setting; local DDEV and post-import checks keep
  their local endpoint without receiving production Access credentials.
- **Generated Frontend deployment types** now accept absent optional Access
  bindings under the installed Alchemy API without inferred `undefined` values.
  String public URL bindings are supplied to Astro's build environment; no
  credentials become public variables.
  - **Existing sites:** bump the package pin, set the production path if needed,
    then run `gq sync`. Remove or align stale public URL overrides. No gate,
    Access policy, DNS or origin changes are performed by synchronization.

## 0.17.6 — 2026-10-06

### Added

- **Optional, scoped Cloudflare Access credentials for CMS callers.**
  GraphQL publication/readiness requests use the dedicated GraphQL identity;
  media REST probes use a separate automation identity alongside the existing
  WordPress application password. Partial pairs, unexpected origins/paths and
  credentialed redirects fail closed without exposing credentials.
  - **Existing sites:** update the package pin and run `gq sync` for managed
    deployment wiring, then deliberately adopt the site-owned Frontend
    `runtime.ts` / `wordpress.ts` transport changes. Bind only the GraphQL pair
    on the server. This release does not install GQ Auth, change Access policies
    or enable a CMS gate; see [CMS Access](docs/guides/cms-access.md).

- **The generated `AGENTS.md` section starts with a Scope rule** for every
  harness that reads `AGENTS.md` (Claude Code through `CLAUDE.md`, Codex, pi).
  An agent in a Site changes only that Site. A request owned by another
  repository (the blueprint, a GETQUICK plugin or package, or gq-platform)
  gets that repository named and a new session there suggested, with nothing
  changed.
  - **Existing sites:** `gq sync` rewrites the section; commit the result.
- **`gq scope route` and `gq scope fence` keep an agent session in its own
  repository**, as Claude Code hooks (`--hook`) or by hand.
  - `route` tells the agent which other repositories a request names, who
    owns each and where its clone is.
  - `fence` denies edits, git and gh writes, and file commands aimed outside
    the repository; another checkout of the same repository counts as
    inside.
  - `GQ_SCOPE=off` turns both off for deliberate orchestration.
  - This repository's `.claude/settings.json` runs both; the
    [agent scope guide](docs/guides/agent-scope.md) shows the user-level
    wiring that covers every repository on a machine.

## 0.17.5 — 2026-10-04

### Changed

- **New CMS skeletons install `getquick/gq-config ^0.4.0`**, replacing
  `getquick/getquick-config ^0.3.4`, and require
  `getquick/getquick-theme ^0.5.1`, which depends on the renamed package.
  The must-use plugin load check still uses `GETQUICK_CONFIG_VERSION`;
  existing API identifiers remain unchanged.
  - **Existing sites:** the CMS is site-owned, so `gq sync` does not migrate
    its Composer requirements. Remove `getquick/getquick-config`, require
    `getquick/gq-config ^0.4.0` and `getquick/getquick-theme ^0.5.1`, then
    update and commit the site's `composer.lock` together with `composer.json`.
    Verify the must-use plugin loads and the site's existing API routes work
    before deploying. No consumer migration is performed by this release.

## 0.17.4 — 2026-10-04

### Changed

- **`docs/agents/issue-tracker.md` spells out every `/wayfinder` operation**,
  not just its map issue: child tickets as sub-issues of the map, blocking
  through GitHub's native issue dependencies, the frontier query, claiming
  and resolving a ticket. It matches the `setup-matt-pocock-skills`
  GitHub template, so `/wayfinder` no longer guesses how tickets link and
  block. Existing sites pick it up with `gq sync`.

## 0.17.3 — 2026-10-04

### Added

- **`gq offboard` supports Artifacts-only Sites** (no `github.repository`),
  which needed GitHub before
  ([ADR 0011](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0011-offboard-a-site-by-cutting-access-before-archiving.md)).
  Such a Site needs `artifacts.namespace` and `artifacts.repo` instead, and
  gq calls no `gh` for it.
  - The cut disables the `GETQUICK <PROJECT> Artifacts` token right after the
    backup, then revokes the repository's active git tokens, so nobody can
    push and start CI. `--restore` re-enables the token.
  - `--archive` adds `code.bundle` to the Site Archive, a git bundle of every
    ref of the Artifacts repository, with its refs in `manifest.json`. The
    verification reads the repository's refs again, so a push since the
    bundle stops the run before anything is deleted. The repository is then
    deleted, and there is no webhook to delete or record to push.

- **Artifacts namespaces are created in the EU by default**,
  `artifacts.jurisdiction` in `gq.ops.json`: `"eu"` (the default when it's
  left out), `"us"` or `"unrestricted"` (the opt-out). Cloudflare can't
  change a namespace's jurisdiction after it is created
  ([ADR 0014](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0014-keep-a-sites-code-in-the-eu-unless-it-opts-out.md)).
  - `gq cloudflare ci` creates a missing namespace there. An existing one
    elsewhere stops it, naming the namespace, both jurisdictions and the
    ways out: set `artifacts.jurisdiction` to match, or delete the
    namespace, run `gq cloudflare ci` again and push the code again. With
    its Artifacts token already stored, it checks before changing anything,
    `--dry-run` included; otherwise once the token exists, still before the
    repository.
  - `gq doctor` fails on the same mismatch. It reads the namespace with
    `ARTIFACTS_API_TOKEN` from the environment or Sigillo `staging`, and
    says when it has neither.

### Changed

- **Existing sites:** one without `artifacts.jurisdiction` whose Artifacts
  namespace is unrestricted (every namespace `gq cloudflare ci` created
  before this release) now stops `gq cloudflare ci` and fails `gq doctor`.
  No `gq sync` migration sets it for them (ADR 0014): set
  `"jurisdiction": "unrestricted"` to keep it, or recreate it in the EU
  (see [Cloudflare provisioning and CI](https://github.com/Quick-Release/gq-site/blob/main/docs/guides/provisioning.md#cloudflare-provisioning-and-ci)).

### Fixed

- **Empty Artifacts-only code archives report no bundle.** The archive summary
  no longer points to a nonexistent `code.bundle` when the repository has no
  refs. Resumed archives read the saved manifest to report the actual archived
  files, even after the Artifacts repository has been deleted.

## 0.17.2 — 2026-10-04

### Fixed

- **A bilingual Site's Frontend tests pass.** Two bugs in the Frontend
  skeleton's tests, which 0.17.1's checks missed because the generated site
  they test is named Acme and monolingual:
  - `src/languages.test.ts` expected every page's `<title>` to end in
    "— Acme", the stub CMS's name, where the page renders the site's own
    name. It failed 4 tests on any site not named Acme.
  - The monolingual suites (`entries`, `events`, `homepage`,
    `reconciliation`, `retries`, `routes`, `settings`, `withdrawals` and
    `lib/wordpress`) read the site's real `gq.ops.json`, so they failed
    (about 190 tests) once it listed `wordpress.languages`. Each now
    mocks it without `languages`, the Site it describes;
    `languages.test.ts` and `language-updates.test.ts` cover the bilingual
    one.
  - `scripts/smoke/frontend-check.sh` (CI's `generated-frontend`) now
    generates a site not named Acme, and runs its tests and `astro check`
    again after listing English in `wordpress.languages`.
  - **Existing sites:** the Frontend is site-owned, so syncing doesn't
    change it. A bilingual site copies these tests from a new site's
    `apps/frontend/src`, or in a copy it already adapted, replaces the
    `— Acme</title>` assertions with its own name and adds the
    `gq.ops.json` mock to each monolingual suite. A monolingual site needs
    neither.

## 0.17.1 — 2026-10-04

### Added

- **Bilingual content Sites**, `wordpress.languages` in `gq.ops.json`: the
  languages beside `wordpress.locale` (the default), each a `locale` and the
  `slug` of its URL directory (`{ "locale": "en_US", "slug": "en" }` for
  `/en/`). See
  [More languages](https://github.com/Quick-Release/gq-site/blob/main/docs/guides/sites.md#more-languages).
  - `gq sync` refuses an invalid or repeated locale or slug, a slug that is
    the default language's (its language code), `languages` without
    `locale`, and `languages` without Polylang (`polylang-pro` or
    `polylang`) and `gq-polylang-graphql` in `wordpress.plugins`.
  - The CMS deploy script installs each language's core language pack, then
    runs the new generated `deploy/ploi/polylang.sh`, which makes Polylang's
    languages match with WP-CLI: it creates or updates each language, sets
    the default and the URL mode (a directory per language, the default's
    hidden), and gives content without a language the default one. It
    never deletes a language: one `gq.ops.json` no longer lists stops the
    deploy, named, before anything changes. A site without `languages`
    deploys as before.
  - `scripts/smoke/cms-polylang.sh` proves it on a real WordPress with
    Polylang and GQ Polylang for WPGraphQL.
  - **Existing sites:** `gq sync` adds `deploy/ploi/polylang.sh`, whether
    or not the site lists `languages`.
- **A new Frontend serves each language from its own rows** (the Frontend
  skeleton). See the Frontend's README, "Languages".
  - A route's language is its first segment when that is another language's
    slug, and the default language otherwise. `/en/` is English's home.
  - The store keeps `home` and `chrome` for the default language and adds
    `home:<slug>` and `chrome:<slug>` for each other one; `design` stays
    shared. Entries are stored with their language and translations. No
    migration: the rows are new keys, and the new body fields are optional.
  - A whole-Site refresh reads each language's front page (`nodeByUri`),
    title and tagline (`language(code:)`) and menu
    (`menuItems(where: { location, language })`). The report lists the other
    languages under `languages`.
  - Each page has its language's `<html lang>`, chrome and home link,
    `hreflang` alternates to its published translations plus `x-default`,
    and a language switcher. The 404, "Temporarily unavailable" and
    placeholder pages are in the page's language (English and Portuguese,
    `src/lib/copy.ts`); a monolingual Site keeps them in English.
  - No fallback: a route without an entry in its language is a 404, and so
    is every page of a language whose home was never stored. A front page
    reached at another route moves to its language's home (`/en/home/` →
    `/en/`), and withdrawing a language's front page withdraws its home.
  - A monolingual Site renders, stores and reads the CMS as before.
  - `frontend-runtime.sh` adds a bilingual variant
    (`scripts/smoke/frontend-languages.mjs`) that serves `/en/` from the
    store through an outage and a restart.
  - **Existing sites:** the Frontend is site-owned, so syncing doesn't
    change it. A site going bilingual copies from a new site's
    `apps/frontend`: `src/lib/site-language.ts`, `copy.ts`, `delivery.ts`,
    `publications.ts`, `wordpress.ts` and `reconciliation.ts`,
    `src/components/Home.astro`, `src/layouts/Layout.astro`, both pages in
    `src/pages`, and `src/languages.test.ts`.
- **Every language kept current and checked**
  ([ADR 0013](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0013-serve-each-language-from-its-own-shared-rows.md),
  which amends ADRs 0003, 0004, 0005, 0007, 0009 and 0010).
  - **Publication events** (the CMS skeleton's `publication-events.php`) name
    the entry's `language`, and its `uri` is in that language's directory.
    A language's front page sends its home (`/en/`), not `/`. The Frontend
    refreshes that language's home for a home URI, and the entry otherwise;
    it refuses an entry whose language isn't its URI's.
  - **Settings events** (`settings-events.php`) name the language a change
    is in: English's menu locations (Polylang's `nav_menus`) or a menu
    assigned in English refresh only `chrome:en`, and English's string
    translations (its title and tagline) only `home:en`. The logo, the icon,
    the design and the site's own title and tagline name no language and
    refresh every language's rows. Each language's settings are recorded
    and retried apart (`menus:en`, `identity:en` in
    `wp gq-events settings`).
  - **Refresh.** A whole-Site refresh is `ready` only once every language's
    front page and chrome are stored, and `gq frontend refresh` lists each
    language. A targeted refresh refuses `/en/` as it refuses `/`.
  - **Reconciliation** reads the design and each language's front page and
    chrome (1 + 2 per language of its 40 requests), so it catches up fewer
    entries per run on a bilingual Site, and lists every language's entries
    (`language: ALL`).
  - **`gq site check`** asks the CMS for its languages and requires each
    `gq.ops.json` declares, validates each language's front page, title and
    menu, requires every language's front page and chrome in the store
    (naming one that is missing) and every language's front page published,
    and fetches `/` and each `/<slug>/` (`homepage-<slug>`). The signed check reports the other languages' rows
    as `store.languages`.
  - A monolingual Site's events, refresh, reconciliation and readiness are
    unchanged.
  - `scripts/smoke/cms-polylang.sh` proves the CMS's events per language on
    a real WordPress with Polylang.
  - **Existing sites:** a site going bilingual also copies, from a new
    site, `apps/frontend/src/lib/events.ts` and
    `src/pages/gq/refresh.ts`, `src/language-updates.test.ts`, and the CMS's
    `web/app/mu-plugins/publication-events.php`, `settings-events.php` and
    `delivery-retries.php`. A monolingual site needs none of them.

### Fixed

- `gq cms start` names DDEV's own local URL on a slow machine. It waited only
  a second for `ddev describe`, which asks Docker, and otherwise fell back to
  `.env.example`'s URL; it now looks it up beside launching the startup, so
  waiting up to five seconds never delays startup. This was also the
  intermittent failure in `test/cms/ddev.test.mjs` under a loaded test run.

## 0.17.0 — 2026-10-03

### Added

- **The site's main language**, `wordpress.locale` in `gq.ops.json`: a
  WordPress locale such as `pt_PT_ao90`. See
  [The site's language](https://github.com/Quick-Release/gq-site/blob/main/docs/guides/sites.md#the-sites-language).
  - `gq new` takes `--locale` and asks for it in a terminal. Without the
    flag outside a terminal, the site gets `en_US`.
  - The CMS deploy script installs the locale's core language pack when it
    is missing and makes it the site's language. It then installs and
    updates the plugin and theme translations WordPress.org has for it. A
    missing core pack fails the deploy; a missing plugin or theme
    translation only warns. Without `wordpress.locale`, the deploy leaves
    the language alone, as before.
  - The deploy no longer deletes `apps/cms/web/app/languages`, and the
    generated `.gitignore` section ignores it.
  - A new Frontend's `<html lang>` follows `wordpress.locale`
    (`pt_PT_ao90` → `pt-PT`), through `src/lib/site-language.ts`.
  - `gq db sync` installs the locale's language packs in DDEV.
  - **Existing sites:** add `wordpress.locale` to `gq.ops.json`, run
    `gq sync` (it updates `deploy/ploi/admin.sh` and `.gitignore`) and
    release. The Frontend is site-owned, so syncing doesn't change it: copy
    `src/lib/site-language.ts` (and its test) from a new site, and in
    `src/layouts/Layout.astro` import `siteLang` from it and write
    `<html lang={siteLang}>`.

## 0.16.2 — 2026-10-03

### Fixed

- A new site's first commit no longer edits the managed `scripts/ci.test.mjs`.
  0.16.0 gave its push-event test a shorter repository, and the pre-commit
  hook's formatter joined a line the template had wrapped, so `gq sync` then
  reported the file as a local edit. The template now has the line as the
  formatter writes it.
  - **Existing sites:** if `gq sync` reports `scripts/ci.test.mjs` as edited
    for this reason, delete it and run `gq sync`.

## 0.16.1 — 2026-10-03

### Fixed

- A new content site's Frontend tests pass whatever its project is called.
  `src/routes.test.ts`, `src/entries.test.ts` and `src/settings.test.ts`
  expected page titles ending in "— Acme". The layout ends them with the
  project's name, so any project but `acme` failed 14 tests. They now expect
  `{{Project}}`.
  - **Existing sites:** the Frontend is site-owned, so syncing doesn't change
    it. In those three files, replace "— Acme</title>" with your project's
    name.

## 0.16.0 — 2026-10-03

### Added

- **Artifacts-only Sites** ([ADR 0012](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0012-keep-a-sites-code-in-artifacts-when-it-has-no-github-repository.md)).
  A Site whose `gq.ops.json` names no `github.repository` keeps its code in
  its Cloudflare Artifacts repository, and pushes there start CI without
  GitHub.
  - `gq git artifacts setup` adds the Artifacts repository as `origin` when
    there is none. It exits 1 when `origin` points elsewhere, and says how to
    fix it. Its credential helper mints one-hour write tokens for such a
    Site, so `git push` and `pnpm push` work.
  - `gq ci deploy` no longer requires `GITHUB_CI_TOKEN` and
    `GITHUB_WEBHOOK_SECRET` for such a Site. `gq github setup` says there is
    nothing to connect and exits 0.
  - The generated CI Worker skips GitHub commit statuses, and answers
    `/github/webhook` with a 404, when its `GITHUB_REPOSITORY` is empty.
    `gq sync` now renders an absent `github.repository` as empty, not as the
    `<github.repository>` placeholder.
  - `gq doctor` checks that such a Site's `origin` pushes to Artifacts
    through gq's credential helper. `gq new` prints the Artifacts-only step.
  - `gq offboard` still needs `github.repository`.
  - **Existing sites:** sites on GitHub are unchanged. `gq sync` updates the
    CI Worker files and `scripts/ci.test.mjs` (its push-event test now uses a
    fixed repository); redeploy with `pnpm ci:deploy`.

## 0.15.2 — 2026-10-03

### Fixed

- A new content site's Frontend serves its entries on a CMS whose permalinks
  point at the Frontend, as a GETQUICK CMS's do. WPGraphQL then gives every
  entry's `uri` as an absolute URL (`https://acme.example/team/`; only the
  front page is `/`), and the Frontend took it for a path: every entry looked
  moved to `/https://acme.example/team//`, and the list of published routes
  named routes that don't exist. `src/lib/wordpress.ts` now reduces each URI
  WordPress gives to its path (`uriPath`), keeping its percent-encoding and
  trailing slash, so refreshes, events, withdrawals and reconciliation see
  the routes visitors use.
  - **Existing sites:** the Frontend is site-owned, so syncing doesn't change
    it. To adopt, copy `uriPath` and its two uses (in `normalizePost` and
    `getPublishedEntries`) from a newly generated site's
    `src/lib/wordpress.ts`, keeping the site's own changes, then run
    `gq frontend refresh`. Without it, a CMS with absolute URIs has every
    entry stored as moved.
- `gq frontend refresh` reports every record the Frontend's refresh returns,
  not only the front page, chrome and design presets: a record a Site adds to
  its own refresh, such as its design patterns, is listed by its name with
  its outcome, and a kept one says why.
- `scripts/smoke/frontend-check.sh`, `frontend-runtime.sh` and
  `cms-events.sh` install `@getquick/site` from this checkout, packed with
  `pnpm pack` and set as a `pnpm-workspace.yaml` override, rather than from
  npm. CI no longer fails on a release push until npm serves the new
  version. The generated site's `package.json` is unchanged, and generation
  stays offline.
- `gq offboard --archive` now records the Site as archived in `gq.ops.json`
  before it archives the GitHub repository, and commits and pushes that
  record itself first. Until now the record was written after
  `gh repo archive`, and the read-only repository refused the push. gq
  pushes only from the default branch, with nothing else changed in the
  checkout, to the repository being archived, and as a fast-forward.
  Otherwise the plan says why, and the repository stays unarchived until
  you push `gq.ops.json` and run `gq offboard --archive` again. That rerun
  needs neither Cloudflare nor Ploi.
- `gq offboard --archive` no longer stops with
  `Ploi DELETE /system-users/<id> failed with 422` after deleting the Ploi
  site. Ploi deletes a site in the background and refuses to delete its
  system user meanwhile. gq now waits until Ploi no longer shows the site,
  and retries a refused system-user deletion: 2 s, doubling up to 10 s, for
  5 minutes at most each. Past that the run stops with Ploi's reasons.
- Ploi errors now show a refused request's validation `errors` (field by
  field, redacted), not only "The given data was invalid.". This covers both
  gq's Ploi clients, `gq ploi api` included.

## 0.15.1 — 2026-10-03

### Fixed

- `gq offboard --archive` no longer stops with
  `R2 listing <bucket> failed with 401` on the bucket keys it mints for the
  run. R2 rejects a new token's key for a while, so each key's requests are
  retried on 401 or 403 until R2 first accepts it: 2 s, doubling up to 10 s,
  for 90 s in all. After that a 401 or 403 fails at once. A key R2 still
  rejects after 90 s fails with an error that says the key was minted just
  now and how long gq waited. A presigned URL (the database dump Ploi's
  server uploads) is handed out only once R2 accepts its key.
- `gq cms stop` on macOS no longer fails with `kill EPERM` when the background
  DDEV startup's processes have exited but are not yet reaped. macOS answers
  EPERM to a signal sent to a process group whose members are all zombies or
  part-way through exit. gq now takes that group as exited, and still reports
  EPERM for a group that belongs to another user. `gq cms status` and
  `gq cms start` also no longer take such a startup for one still running.

## 0.15.0 — 2026-10-03

### Added

- `gq offboard` cuts a leaving client's Site off, deleting nothing
  ([ADR 0011](docs/adr/0011-offboard-a-site-by-cutting-access-before-archiving.md),
  [Offboarding a Site](docs/guides/offboarding.md)). It first records
  `offboarded` in `gq.ops.json` (new in the schema; commit it), so the guards
  hold even if a later step fails. Then: a final database backup, the GitHub
  push webhook and the CI Worker's workers.dev (so no push mid-cut deploys),
  the CMS's retry crontab and the Ploi site (suspended), the custom domains,
  workers.dev and preview URLs of the Frontend Worker and of its other stages
  (each a `<project>-fe-<stage>` Worker whose `PUBLICATION_DB` binding is
  `<project>-fe-publications-<stage>`), the media bucket's domain, and last
  every `GETQUICK <PROJECT> …` Cloudflare token (disabled), however many pages
  the account lists them on. A CI Worker or media bucket not named
  `<project>-ci` or `<project>-media` may be shared, so it is left for the
  operator. It notes each change in `offboarded.cut` once made. It prints the
  plan (`✓` done, `-` to cut, `!` by hand), needs `--yes` outside a terminal,
  supports `--dry-run`, and only cuts what is still exposed, so a failed run
  is finished by running it again. It refuses to start unless the managed
  deploy files are as `gq sync` writes them, when `ploi.siteId` names a Ploi
  site other than `domains.admin` or one not running as `ploi.systemUser`, or
  when the site's `.env` names another database than `ploi.database`. Run it
  from an up-to-date deploy branch with gh 2.48 or later, and push
  `gq.ops.json` straight after.
- `gq offboard --restore` reverses exactly what the cut recorded, in the
  reverse order: it re-enables the tokens the cut disabled (never creating
  them again; one disabled before stays so), the media domain, every detached
  Worker domain, each Worker's workers.dev and preview URLs as they were, the
  Ploi site, the retry crontab if the cut deleted one, and the webhook, and
  removes `offboarded`.
- While `offboarded` is set, every command that would expose the Site again
  refuses and names `gq offboard --restore`: `cloudflare media`,
  `deploy-token`, `ci`, `releases`, `github setup`, `ci deploy`,
  `ploi provision`, `events`, `media`, `release`, `ploi api` operations that
  write, `release push`, `release tag`, `frontend refresh` and `secrets`. So
  do the generated `infra/scripts/deploy-frontend.mjs` and
  `scripts/ci-release.mjs`, and `infra/frontend.run.ts` drops the domain and
  every workers.dev and preview URL. Checks, `gq db backup` and `ploi api`
  GETs keep working.
- `gq offboard --archive` archives an offboarded Site, then deletes it
  ([Offboarding a Site](docs/guides/offboarding.md#archive-a-site)). It
  refuses a Site whose cut isn't recorded. It asks for the project's name in a
  terminal (`--yes` elsewhere), and supports `--dry-run`. It archives to the
  private, shared R2 bucket `offboarded-clients` under
  `<project>/<UTC date>/`: `uploads.zip` (every object of the project's own
  media bucket, keys kept, streamed), `database.sql.gz` (a fresh dump),
  `publications.sql` (the D1 store's export, and one per other stage),
  `backups/` (the Site's own, or everything under `backups.prefix` when the
  backups bucket goes whole),
  `gq.ops.json` and `manifest.json` (each file's size and sha256, and the
  source resources). Each media object and backup must hold the bytes its
  bucket lists, or the run stops and says to move what it wrote aside. It
  reads every file back and stops before deleting anything
  if one differs, or if `uploads.zip` doesn't hold every media object. It
  won't start a new archive over objects already under its prefix, once a
  source is gone, without the cut's final backup, or when the Ploi site or
  its `.env` database isn't the Site's. Then, in gq-smoke-down's
  order, it deletes the Ploi site (forgetting `ploi.siteId`), database and
  system user (kept while another site runs as it), the Frontend Workers and
  their D1 stores (every stage), the CI Worker, Workflows and container
  application, the media domain, the media, releases and CI backup buckets
  (emptied with keys scoped to each), the Site's own backups (the backups
  bucket itself stays: other Sites may share it), the Artifacts repository,
  only the `A`, `AAAA` and `CNAME` records of the Site's own hosts on the
  shared zone (never at its apex), then the project's tokens. It deletes
  nothing not named exactly as gq names the project's own (`<project>-media`,
  `-releases`, `-ci-backups`, `-fe`, `-fe-publications`, `-ci`, `-mirror`,
  `-ci-cisandbox`, and the Artifacts repository `<project>`) or tied to it by
  a stage's binding, listing it for the operator instead, with a shared media
  bucket's domain and DNS records. It says something is deleted only once an
  exact lookup finds it gone. Last, it deletes the GitHub webhook and archives the
  repository. It records
  `offboarded: { phase: "archived", archive: { bucket, prefix, manifestSha256 } }`
  (new in the schema), and a rerun after a failure resumes without archiving
  again. `gq offboard --restore` refuses once the archive is recorded.
- The Cloudflare commands find their tokens across every page of the
  account's listing: `gq cloudflare deploy-token`, `ci` and `releases` no
  longer create a duplicate of a token that isn't among the first 50. A
  listing without page totals is read until an empty page, and Ploi listings
  past 50 pages fail instead of stopping silently.
- Managed `package.json` scripts `offboard`, `offboard:restore` and
  `offboard:archive`, through `gq sigillo run operations`. **Existing sites:**
  `gq sync` adds them and updates the three deploy files.

## 0.14.1 — 2026-10-03

### Fixed

- `gq ploi api` no longer prints credentials. Responses, `--dry-run` requests
  and the confirmation prompt replace with `"[redacted]"` the value of any URL
  query parameter named as a credential (token, key, secret, signature), such
  as the `token` in a site's `deploy_webhook_url` that `sites.get-site`,
  `sites.suspend-site` and `sites.resume-site` return, and the strings and
  numbers under any field named as a secret (token, password, secret, key,
  private), keeping the JSON's shape. The other `ploi` and `cloudflare`
  commands already print only selected, non-secret fields.
- `gq release push` refuses to run unless HEAD is on the default branch
  (`origin/HEAD`, else `main`), before bumping, committing or tagging, and
  names the branch it found. Run from a feature branch, it used to push that
  branch with the release commit while CI deployed the tag.

## 0.14.0 — 2026-10-03

### Added

- New content sites serve their published pages and posts (entries) from the
  publication store too
  ([ADR 0004](docs/adr/0004-serve-entries-from-the-store-with-a-cold-lookup.md)),
  with the stored menu, logo and icon and the design presets each was read
  with, through CMS outages of any length, restarts and redeploys. A stored
  entry is never read from the CMS on a visit. An entry the store has never
  held is looked up once (the cold lookup): stored and served if published, a
  404 if WordPress confirms nothing is there, a 503 if the CMS or the store
  fails, never a 404. Until the chrome is stored, entries are a 503 like the
  homepage.
- `gq frontend refresh` now prepares the whole Site: the front page, the
  chrome, and every page and post WordPress lists as published or the store
  already holds, so a changed menu or design preset reaches every entry and a
  removed entry becomes a 404. `--uri <path>` (repeatable) refreshes only
  those entries, such as a new publication. An entry found at a new route is
  stored there and its old routes redirect to it (301); a failed read keeps
  the stored entry; password-protected and unpublished entries are never
  stored. The report lists each entry's outcome and the moves.
- The Frontend skeleton's `src/entries.test.ts` renders entries through
  preparation, outages, restarts, the cold lookup, new, moved and removed
  publications, failed entry, chrome and list refreshes, shared-setting
  changes, excluded editorial content, ordering, invalid requests and Site
  isolation. `scripts/smoke/frontend-runtime.sh` covers entries in workerd.
- **Existing sites** that adopted the durable homepage: copy
  `migrations/0002_entries.sql`, `src/entries.test.ts`, and the updated
  `src/lib/delivery.ts`, `src/lib/publications.ts`, `src/lib/runtime.ts`,
  `src/lib/wordpress.ts` (and its test), `src/pages/[...slug].astro`,
  `src/pages/gq/refresh.ts`, `src/routes.test.ts` and `src/test/` from a newly
  generated site, deploy and run `pnpm frontend:refresh`. The entry query now
  asks WordPress for `status` and `isRestricted`.
- New content sites refresh a published page or post on the Frontend when an
  editor publishes or updates it, without a deploy
  ([ADR 0005](docs/adr/0005-refresh-publications-through-signed-cms-events.md)).
  The CMS skeleton's `web/app/mu-plugins/publication-events.php` sends a
  publication event to the Frontend's `/gq/events`. The event is signed with
  `PUBLICATION_EVENT_SECRET` (HMAC-SHA256, valid for five minutes), names the
  Site and carries an id, the time it happened and the entry's URI, plus the
  URI it left if it moved. It never carries content. The Frontend refreshes
  that route from WordPress anonymously, so only published, complete content
  is promoted. An event for the front page refreshes the homepage.
- The Frontend refuses unsigned, stale, tampered, wrong-Site, unsupported and
  malformed events without reading the CMS or changing anything. It accepts
  neither the refresh token nor a deploy token as the event key.
- Every accepted event is recorded (migration `0003_publication_events.sql`).
  A duplicate isn't processed twice. A delayed event older than one already
  refreshed for the same entry is superseded and never read. One whose
  refresh failed is recorded as failed for a retry, and the previous version
  stays served.
- Publishing never waits on the Frontend. The event is sent at the end of the
  request, after the editor's response under PHP-FPM, with a 15-second
  timeout. The entry records its delivery: `refreshed`, or `failed` with the
  reason (`network`, `refresh`, `rejected` or `not-configured`).
- `wp gq-events status`, `retry <post>` and `check` list pending and failed
  events, send one again, and prove the key against the Frontend.
- `gq ploi events` (`pnpm ploi:events`) sets `PUBLICATION_EVENT_SECRET` in
  the Ploi site's `.env` from Sigillo staging, without showing it.
  `gq frontend events check` (`pnpm frontend:events:check`) sends a signed
  check event that changes nothing, to prove the deployed Frontend has the
  key bound. `gq new` lists both after the Frontend's deploy and refresh.
- `pnpm deploy:frontend` binds `PUBLICATION_EVENT_SECRET` to the Worker next
  to `FRONTEND_REFRESH_TOKEN`. It refuses either if it is shorter than 32
  characters and warns when either is missing.
- Cloudflare CI releases now bind both secrets as well: `gq ci deploy` gives
  them to the CI Worker when Sigillo has them, and the release step passes
  them to the Frontend deploy only when the Worker has them.
  `scripts/ci-release.mjs` reports whether each is set, never its value.
- The Frontend skeleton's `src/events.test.ts` renders the event path:
  publications, updates, moves, the front page, duplicate and delayed events,
  each failed-refresh kind, a retry after a restart, excluded editorial
  content, refused and rejected events, disabled events, credential
  separation, Site isolation and an unreadable store.
- `scripts/smoke/frontend-runtime.sh` now checks the Worker's event key in
  workerd. `scripts/smoke/cms-events.sh` runs a real WordPress (the pinned
  version on SQLite, with WP-CLI) with the site's plugin against that Worker,
  covering drafts, publications, updates, renames, the Frontend being down,
  retries, failed refreshes, another key and a missing key.
- **Existing sites** that adopted durable entries can adopt events:
  - From a newly generated site, copy `migrations/0003_publication_events.sql`,
    `src/lib/events.ts`, `src/pages/gq/events.ts`, `src/events.test.ts` and
    the updated `src/lib/delivery.ts`, `src/lib/publications.ts` and
    `src/lib/runtime.ts`.
  - Copy the CMS's `web/app/mu-plugins/publication-events.php` and the
    `PUBLICATION_EVENT_SECRET` lines of `config/application.php` and
    `.env.production.example`.
  - Add `PUBLICATION_EVENT_SECRET` to Sigillo staging, rerun `pnpm ci:deploy`,
    deploy the Frontend, run `pnpm ploi:events` and release the CMS.
- **Not yet:** automated retries with editor-facing delay reports (#46).
- New content sites refresh their shared settings through events: a change to
  the menus, the logo, the site's identity (title, tagline, icon) or the
  design presets reaches the homepage and every entry without republishing
  them, and outlives later CMS outages
  ([ADR 0007](docs/adr/0007-refresh-shared-settings-through-settings-events.md)).
  - The CMS skeleton gains `web/app/mu-plugins/settings-events.php`. It sends
    a signed `settings` event, with the publication events' key and endpoint,
    when WordPress saves a menu shown at a theme location or the locations,
    `site_logo`, `blogname`, `blogdescription`, `site_icon`, the theme's
    global styles (GQ Design's palette) or the active theme. One event per
    setting per request is sent at the end of it, and each setting records its
    last event and delivery in `gq_settings_event_<setting>`.
    `wp gq-events settings status` and `wp gq-events settings retry <setting>`
    list and resend them.
  - The Frontend refreshes only the shared rows every page is served with,
    not each entry: the chrome, the front page (title and tagline) or the new
    shared `design` row, which the homepage and every entry are served with
    once stored. A whole-Site refresh stores it too, and `gq frontend refresh`
    reports it. A failed read keeps the stored menus, branding and design. A
    setting's events are recorded like an entry's (subject `setting:<name>`),
    so duplicates, delayed events and retries follow the same rules.
  - `src/settings.test.ts` covers each setting on the homepage and two
    entries, outages, each failed read kind, a partly failed identity refresh
    and its retry, duplicate, delayed and racing events, Sites prepared before
    the shared presets, and refused events. `scripts/smoke/cms-events.sh` now
    changes each setting through WordPress's own APIs, including a palette
    saved through the global-styles REST route.
  - **Existing sites** that adopted events: copy `settings-events.php`,
    `src/settings.test.ts` and the updated `src/lib/delivery.ts`,
    `src/lib/events.ts`, `src/lib/wordpress.ts`, `src/pages/gq/events.ts` and
    `src/test/wordpress-stub.ts` from a newly generated site.
- New content sites withdraw a page or post from the Frontend when an editor
  unpublishes it, makes it private, adds a password, trashes it or deletes it
  ([ADR 0006](docs/adr/0006-withdraw-publications-through-signed-cms-events.md)).
  The CMS plugin sends a signed `withdraw` event with the entry's id and the
  URI it had while published. The Frontend makes every route of that entry a
  404 at once, without reading the CMS, so the withdrawal holds through CMS
  outages and restarts. Other publications are untouched.
- The Frontend records each withdrawal (migration `0004_withdrawals.sql`) and
  applies it in one D1 transaction. While a withdrawal is in force, nothing
  promotes that entry again: not a refresh, a cold lookup, a CMS (or a cache
  in front of it) that still returns it, a duplicate, or an older read still
  in flight. Refresh reports show such a read as `withdrawn`.
- Ordering follows the CMS: a publication older than the withdrawal is
  superseded, a withdrawal older than a recorded publication changes
  nothing, and a later publication lifts the withdrawal and refreshes the
  entry as usual. A password-protected entry now sends a withdrawal rather
  than a publication.
- A deleted entry's withdrawal is kept in the option
  `gq_publication_events_deleted` until it is delivered.
  `wp gq-events status` lists it and `wp gq-events retry <post>` sends it.
- The homepage and entry pages answer with `Cache-Control: no-cache`, so no
  browser or proxy reuses a copy without asking the Worker.
- The Frontend skeleton's `src/withdrawals.test.ts` renders withdrawals
  through outages and restarts, stale CMS answers, refreshes and cold
  lookups racing them, delayed, duplicate and reordered events,
  republications, moved entries, the front page, refused events and Site
  isolation. `scripts/smoke/frontend-runtime.sh` checks a withdrawal in
  workerd with a local D1. `scripts/smoke/cms-events.sh` checks unpublishing,
  password-protecting, trashing and deleting (also while the Frontend is
  down) with a real WordPress.
- **Existing sites** that adopted events:
  - From a newly generated site, copy `migrations/0004_withdrawals.sql`,
    `src/withdrawals.test.ts` and the updated `src/lib/delivery.ts`,
    `src/lib/events.ts`, `src/lib/publications.ts`, `src/lib/wordpress.ts`,
    `src/pages/index.astro`, `src/pages/[...slug].astro` and
    `src/test/sqlite-d1.ts`.
  - Copy the CMS's updated `web/app/mu-plugins/publication-events.php`.
  - Deploy the Frontend before releasing the CMS: an older Frontend answers a
    withdraw event 422 (unsupported), which the CMS records as `rejected`.
- New content sites retry the events the Frontend didn't confirm, without
  visits or republishing, and report delayed public delivery
  ([ADR 0008](docs/adr/0008-retry-event-delivery-from-the-cms-on-a-server-cron.md)).
  - The CMS skeleton gains `web/app/mu-plugins/delivery-retries.php`. It
    reads the entries' and settings' delivery records as one list, whatever
    the event's action (publish, withdraw or settings; another kind joins
    through `gq_events_deliveries`).
    `wp gq-events retry-due` resends the same event once its delay has passed:
    1, 2, 5, 10 and 30 minutes, then hourly, up to 12 attempts. It also sends
    a pending event its own request never sent. A lock keeps runs from
    overlapping, and each run records itself.
  - `gq ploi events` now also adds the Ploi crontab that runs it every minute
    as the site's system user. Production disables WP-Cron, which isn't used.
  - Editors see public delivery apart from publication: a block-editor notice
    on opening an entry and after each save (pending, delayed with the reason
    and next retry, failed, or recovered), the same in the classic editor,
    "Public update pending/delayed/failed" in the page and post lists, and a
    summary on the Dashboard, the lists and the Menus, Themes and General
    Settings screens.
  - Operators get a Site Health test ("Public website delivery"), critical for
    a failed delivery or a scheduler that hasn't run in production, and
    `wp gq-events delays`. Neither shows the key or content. A refresh failure
    now records the Frontend's reason instead of only "HTTP 503".
  - `src/retries.test.ts` (rendered Frontend, controlled clock) covers retries
    hours on, settings retries, work interrupted by a Worker restart, a late
    retry that can't overwrite a newer publication, and replayed signatures.
    `scripts/smoke/cms-events.sh` drives the scheduler on a real WordPress:
    dispatch and refresh failures recovered by `retry-due`, backoff, an
    interrupted request, exhausted attempts, the lock, and, when the local
    `ddev/ddev-webserver` image is present, a real cron daemon running the
    crontab `gq ploi events` installs.
  - **Existing sites** that adopted events: copy `delivery-retries.php` and
    the updated `publication-events.php`, then run `pnpm ploi:events` to add
    the crontab.
- New content sites reconcile their Frontend with WordPress every minute, so a
  change whose event was never sent still reaches visitors within the
  five-minute target while the CMS is healthy. Examples are a hook that didn't
  fire, a plugin or script writing the database, or a request that died before
  recording its event
  ([ADR 0009](docs/adr/0009-reconcile-missed-changes-on-the-cms-scheduler.md)).
  - After its retries, each `wp gq-events retry-due` run (the existing crontab)
    sends the Frontend a signed `reconcile` event. `wp gq-events reconcile`
    sends one at once, and the `gq_events_reconcile` filter turns it off. No
    new crontab, secret or Cloudflare resource is needed.
  - The Frontend (`src/lib/reconciliation.ts`) compares the front page, the
    chrome and the design presets with what it stores, by content. It
    compares WordPress's list of published pages and posts (id, URI and
    `modifiedGmt`) with its stored entries. It refreshes a new, changed, moved
    or removed entry, and a withdrawn one WordPress modified after its
    withdrawal. It also re-reads two stored entries each run, so a change that
    kept its modification time is caught too, later.
  - The same rules as events apply. A changed entry is processed as a
    publication event dated by its modification time, with an id derived from
    the change, so it is ordered, superseded and retried like the CMS's own.
    A failed read keeps what is stored, an incomplete list removes nothing,
    and only WordPress confirming an entry missing makes it a 404. An older
    scan or a read in flight can't undo a withdrawal.
  - A run makes at most 40 CMS requests (Workers' Free plan allows 50
    subrequests) and leaves the rest for the next minute, reporting `behind`.
    A lease in D1 keeps runs from overlapping, and an interrupted run's lease
    expires.
  - Migration `0005_reconciliation.sql` adds `publications.modified_at` and the
    one-row `reconciliation` table: the lease, the last outcome, counts, the
    first failure, and when the store last matched WordPress. The entry query
    and the list of published routes now also ask WPGraphQL for `modifiedGmt`
    (and the list for `id`).
  - Diagnostics: the Frontend answers 200 when reconciled, behind or busy and
    503 with the first failure when a read failed. The signed `check` answer
    includes the last reconciliation, which `gq frontend events check`
    prints. The CMS keeps each run in `gq_reconciliation`; `wp gq-events
delays` shows it, and Site Health turns "recommended" after ten minutes
    without a match. None shows content or a secret.
  - `src/reconciliation.test.ts` covers, on a controlled clock with the
    scheduler every minute:
    - a lost publication, update, move, removal, republication and each
      shared setting, each public within five minutes without a visit
      reading the CMS;
    - outages of any length without lost pages or false withdrawals, then
      recovery;
    - a failed list or entry read;
    - withdrawals against older scans and reads in flight;
    - overlapping and interrupted runs;
    - 50 changes over several runs within the request budget;
    - refused requests.

    `scripts/smoke/frontend-runtime.sh` reconciles in workerd with a local D1,
    including 60 changes within 40 CMS requests per run.
    `scripts/smoke/cms-events.sh` makes changes with WordPress's hooks
    removed and checks that `retry-due` brings them to visitors, and that a
    failed run is reported. With the local `ddev/ddev-webserver` image, it
    checks that a real cron brings such a change to visitors within five
    minutes.

  - **Existing sites** that adopted retries: from a newly generated site, copy
    `migrations/0005_reconciliation.sql`, `src/lib/reconciliation.ts`,
    `src/reconciliation.test.ts` and the updated `src/lib/delivery.ts`,
    `src/lib/events.ts`, `src/lib/publications.ts`, `src/lib/wordpress.ts`,
    `src/events.test.ts` and `src/test/wordpress-stub.ts`. Copy the CMS's
    updated `delivery-retries.php` and `publication-events.php`. Deploy the
    Frontend before releasing the CMS: an older Frontend answers `reconcile`
    422, which the CMS records as a failed reconciliation. Stored entries
    have no modification time until read again, so the first runs re-read
    them, 18 per run.
- `gq site check` (`pnpm site:check`) is the one readiness gate for a new
  content Site's resilience guarantee
  ([ADR 0010](docs/adr/0010-declare-a-new-content-site-ready-through-one-readiness-gate.md)).
  It exits 1 until ready, and says per check what holds and what to run:
  - CMS: WordPress installed (a redirect to its installer is named),
    WPGraphQL active, and every field the Frontend reads present, validated
    by GraphQL itself with each field skipped, so nothing is read. Missing
    fields name gq-design, wpgraphql-blocks or getquick-theme.
  - Frontend: the signed check (event key and store bound), the refresh token
    (proven by a refresh of no routes, refused after authorisation), a
    prepared store, and a homepage served 200 with `Cache-Control: no-cache`
    and no edge cache hit.
  - Event delivery: a reconciliation that matched WordPress within ten
    minutes (proof that the CMS's cron runs and its events are accepted),
    failed events as delays, and the Ploi `.env` key and crontab.
  - Independent media: `gq media check --upload`, always.

  `gq site check --local` (`pnpm site:check:local`) checks this machine's
  DDEV CMS the same way: a running DDEV isn't a ready CMS.

- The Frontend's signed `check` answer reports the store: the front page's,
  the chrome's and the design presets' states, entries by state, withdrawals
  in force and failed events. States and counts only, never content.
- `gq frontend secrets` (`pnpm frontend:secrets`) generates
  `FRONTEND_REFRESH_TOKEN` and `PUBLICATION_EVENT_SECRET` into Sigillo
  staging when missing or shorter than 32 characters, never printing them.
- `gq new` prints the whole flow in an order that works: `frontend:secrets`
  before `ci:deploy`, `ploi:events` with the provisioning, then the releases,
  `frontend:refresh`, `media:check:upload` and `site:check`. The managed root
  scripts gain `frontend:secrets`, `site:check` and `site:check:local`.
- Proofs: `scripts/smoke/cms-events.sh` installs the public WPGraphQL plugin
  and walks `gq site check`'s transitions (uninstalled, without WPGraphQL,
  without the GETQUICK fields; a Worker unprepared, then unreconciled, then
  ready) on the real WordPress and workerd. `scripts/smoke/frontend-runtime.sh`
  serves a store aged by a year and refuses another Site's, malformed,
  unsupported and stale events. `scripts/smoke/acceptance.sh` runs the local
  gate in order. CI also runs `frontend-check.sh` and `frontend-runtime.sh`.
- The gq-smoke wizard provisions the Frontend's secrets and the CMS's events,
  prepares the store, passes `gq site check`, and drives the live
  editor-to-visitor acceptance (`scripts/smoke/live-acceptance.mjs`): a
  publication with an uploaded image, a tagline change, a change with no
  event, a 15-minute CMS outage, a withdrawal and a redeploy. Teardown deletes
  the retained D1 store.
- **Existing sites:** nothing changes until they adopt. A Frontend from before
  this release is reported by `gq site check` as predating it; copy the
  updated `src/lib/events.ts`, `src/lib/publications.ts` and
  `src/events.test.ts` from a newly generated site and deploy.

### Fixed

- The Frontend's deploy token ("Staging Alchemy") can create and migrate the
  publication store: it gains D1 Read and D1 Write. `pnpm cf:deploy-token`
  adds a missing permission to an existing token, keeping its value; run it
  once before the next Frontend deploy.

## 0.13.5 — 2026-10-02

### Fixed

- Generated site formatting and lint hooks exclude imported agent skills so
  commits preserve their exact upstream contents and lockfile hashes.

### Added

- `gq skills update` installs and updates registered upstream agent skills in
  `.agents/skills` without needing `gq.ops.json`. Registrations live in
  `.agents/skills.json`, `skills-lock.json` records the installed commit,
  per-file hashes and modes, `--check` is read-only, GitHub tokens are read
  from `GITHUB_TOKEN`/`GH_TOKEN`, unregistered local skills are untouched, and
  drift, unsafe paths, symlink anchors and concurrent writers are refused.
- `gq media check` reports whether a site's WordPress uploads are hosted
  independently of its CMS, with an actionable step for each check that
  isn't ready and exit 1 until they are. Through `gq sigillo run staging`
  it checks the `media` configuration, that the media domain is neither the
  CMS's nor the Frontend's host, that the deploy activates `s3-uploads`, the
  Ploi `.env`'s `S3_UPLOADS_*` lines (compared, never shown), the bucket
  credentials, the public domain and the Frontend's rendered homepage
  (`configured`). `--upload` proves the upload path: it uploads a probe
  image through the CMS's REST API as `CMS_CHECK_USER` with the application
  password `CMS_CHECK_APP_PASSWORD`, requires its URL on the media domain,
  compares the bucket's object with what the media domain serves, and
  deletes the probe (`ready`). `--local` checks local development offline:
  uploads stay on disk unless `apps/cms/.env` holds R2 credentials.
  `--json` prints the result for other tooling.
- New sites get the `media:check`, `media:check:upload` and
  `media:check:local` scripts. `gq new`'s provisioning sequence now includes
  `ploi:media` after `cf:media`, and ends with `media:check:upload`.
- `gq doctor` reports local media, and fails when `apps/cms/.env` holds R2
  credentials, which would make the local CMS write to the live bucket.
- The gq-smoke wizard proves independent media on its disposable site
  (stage 17).
- New Frontends test their routes: `src/routes.test.ts` renders the home and
  entry pages through Astro's Container API (`vitest.config.ts`) against a
  stubbed CMS and checks their content and HTTP status.
  `scripts/smoke/frontend-check.sh` runs a disposable generated site's
  Frontend tests, `astro check`, lint and format check.
- **Existing sites:** the Frontend is site-owned, so syncing doesn't change
  it. To adopt, copy `src/lib/wordpress.ts`, its test, `src/routes.test.ts`,
  the two pages, `src/layouts/Layout.astro` and `vitest.config.ts` from a
  newly generated site (and add `vitest.config.ts` to `tsconfig.json`),
  keeping the site's own changes.
- New content sites serve a durable last-known-good homepage
  ([ADR 0003](docs/adr/0003-serve-published-content-from-a-durable-store.md)).
  The Frontend serves the front page and its menu, logo, site identity and
  design presets from its publication store, a D1 database of its own
  (`<project>-fe-publications`, retained in production) that
  `infra/frontend.run.ts` declares, migrates from `apps/frontend/migrations`
  and binds as `PUBLICATION_DB`. Visits never read the CMS, so the homepage
  outlives CMS outages of any length, Worker restarts and redeploys. Until a
  refresh has stored it, the homepage is a 503, never a placeholder or a 404.
- `gq frontend refresh` (`pnpm frontend:refresh`) is the trusted refresh: it
  posts to the Frontend's `/gq/refresh` with `FRONTEND_REFRESH_TOKEN` (a
  per-site secret in Sigillo staging, bound to the Worker by
  `pnpm deploy:frontend`). The Frontend reads the CMS anonymously and promotes
  each complete, valid read; a timeout, network, HTTP or GraphQL error,
  missing required data or a front page without its blocks keeps the stored
  version, a failed chrome read doesn't touch the stored front page, and an
  older read never overwrites a newer one. The report says what was kept and
  why; the command exits 1 until the homepage is ready and refreshed. Without
  the token bound, the Frontend refuses every refresh. `gq new` lists the
  deploy and refresh after media.
- The Frontend skeleton's `src/homepage.test.ts` renders the homepage through
  refreshes, outages, time far beyond any cache expiry, restarts, refused
  refreshes and unreadable or incompatible stored state, with the store on
  SQLite and the same migrations. `scripts/smoke/frontend-runtime.sh` proves
  it on a disposable generated site without Cloudflare: Alchemy's Astro
  build served in workerd with a local D1 store, through a CMS outage, a
  Worker restart and a rebuilt redeploy.
- **Existing sites:** `infra/frontend.run.ts` only creates the store when
  `apps/frontend/migrations` exists, so syncing changes nothing for a
  site-owned Frontend that doesn't have it. To adopt, copy `migrations/`,
  `src/lib/delivery.ts`, `src/lib/publications.ts`, `src/lib/runtime.ts`,
  `src/pages/gq/refresh.ts`, `src/test/`, `src/homepage.test.ts`, the updated
  `src/pages/index.astro`, `src/layouts/Layout.astro`, `src/env.d.ts` and
  `src/routes.test.ts` from a newly generated site, add
  `FRONTEND_REFRESH_TOKEN` to Sigillo staging, deploy and run
  `pnpm frontend:refresh`.
- **Not yet:** Cloudflare CI releases don't pass `FRONTEND_REFRESH_TOKEN`, so
  a CI release disables refresh (stored content is still served) until the
  next `pnpm deploy:frontend`; entries still read the CMS live; refresh is
  manual until WordPress events arrive.

### Fixed

- New content sites' Frontends no longer present a CMS failure as a missing
  page. `src/lib/wordpress.ts` returns `found`, `missing` (WordPress confirms
  nothing is published there) or `unavailable` with the reason (`timeout`,
  `network`, `http`, `graphql` or `schema`), and logs each unavailable read.
  A missing entry is a 404; a timeout, HTTP or GraphQL error (even next to
  partial data) or an answer without the required GETQUICK fields is a 503.
  Outside `astro dev`, an unreadable front page is a 503 instead of the
  "Content is on its way" placeholder, which local development without a CMS
  keeps; a site with no front page set is a 404 that still says how to set
  one. A failed menu/logo/icon read is `unavailable` rather than an empty menu,
  and the page is still served without them.
- The front page retries without blocks after a CMS 5xx, like entries do; a
  timeout isn't retried, and a failed retry is unavailable, never missing.

## 0.13.4 — 2026-10-02

### Changed

- Clarified CLI and provider source ownership and role-based filenames while
  preserving the package's public exports and command behavior.
- Made the README an entry point to focused site guides, command references
  and contributor documentation, all included in the published package.
- Distinguished blueprint section and managed-key fragments from whole-file
  sources without changing generated site paths or ownership rules.
- Organized tests by module and subject, clarified shared helper roles and
  documented fixture provenance. Test discovery still excludes extracted site
  scripts, and existing fixture contents are preserved.

## 0.13.3 — 2026-10-02

### Fixed

- Local Design overrides support `gq-design.php` and the `gq-design` plugin
  slug while preserving legacy checkouts and the `getquickDesign` config key
  (`gqDesign` is also accepted). The exact dangling link from a sibling
  checkout rename is migrated under the existing operation lock, with separate
  registry backups for each package, regenerated DDEV mounts/hooks, and
  protection for both slugs when no override is active. Composer failures and
  package rollback retain registry fallback copies and relink before autoload
  refresh; unsafe or ambiguous local state is refused without overwriting it.
  An interrupted backup copy is discarded rather than replacing the intact
  release with a partial copy.
- New-site scaffolds require `getquick/gq-design ^0.3.1` and parent theme
  `^0.5.0`, and activate the renamed `gq-design` plugin.

## 0.13.2 — 2026-10-02

### Changed

- The repository is renamed `Quick-Release/gq-site` (was
  `getquick-site`); the package stays `@getquick/site`. The published
  `repository` URL, the managed `AGENTS.md` section's link and the links in
  new sites' `README.md` and `GLOSSARY.md` point at the new name; old links
  keep working through GitHub's redirect.
- Ploi requests identify as `gq-site/<version>` instead of
  `getquick-site/<version>`.

## 0.13.1 — 2026-10-02

### Fixed

- `scripts/ci.test.mjs` no longer writes into the site's own repository when
  a Git hook runs it (a worktree's `pre-push` → `pnpm verify`). Git exports
  `GIT_DIR`, `GIT_INDEX_FILE` and the like to hooks, and the mirror test
  passed them on to its throwaway repositories: each push set
  `core.bare = true` on the site's repository and left empty commits and a
  local `v1.0.0` tag behind. The test now drops every `GIT_*` variable before
  running `git`. **Existing sites:** after syncing, check for a stray
  `v1.0.0` tag (`git tag -d v1.0.0`), commits by `t <t@t>`, and
  `core.bare = true` (`git config --unset core.bare`) left by earlier pushes.

## 0.13.0 — 2026-10-02

### Changed

- The site glossary is `GLOSSARY.md`, not `CONTEXT.md`: `gq new` writes
  `GLOSSARY.md`, and the generated `AGENTS.md` section, `docs/agents/domain.md`
  and the README and `docs/adr/README.md` templates point at it. `gq` doesn't
  rename the file in an existing site, since a create-once file is the
  site's: synced without renaming, the site gets a fresh `GLOSSARY.md` next
  to its `CONTEXT.md`.
- **Existing sites:** run `git mv CONTEXT.md GLOSSARY.md` before syncing to
  this version, and update the site's own links to the old name. The lock
  then records `GLOSSARY.md` as created and drops `CONTEXT.md`.

## 0.12.0 — 2026-10-02

### Added

- The managed files that need no site values, extracted from an existing
  content site: the
  Git hooks (`.vite-hooks/pre-commit` and `pre-push`, written executable),
  the Node version file (`.nvmrc`), the staged lint/format config
  (`vite.config.ts`), the docs skeleton's READMEs (`docs/adr`, `docs/plans`,
  `docs/research`, `docs/agents`), the agent reference docs (issue tracker,
  triage labels, domain) and the agent-skills symlink
  (`.claude/skills` → `../.agents/skills`). A site's own ADRs, plans and
  research next to them stay site-owned.
- Generated sections: `AGENTS.md` gets the blueprint's base guidance and
  `.gitignore` its ignore rules, each between `BEGIN gq` and
  `END gq` lines. Content outside the markers is the site's.
- Managed keys in the root `package.json`: the `packageManager` and
  `engines.node` pins, the hook install (`prepare`) and the root scripts
  that wrap `gq`. `package.json` is edited as text, so
  every other key is left byte for byte. A managed key the blueprint
  retires is removed unless the site has changed it.
- Create-once files: the glossary (`CONTEXT.md`) and `README.md`, written by
  `gq new` (or `gq sync`) when absent and recorded in the lock as created
  once present, so they are never rewritten or restored after.
  `gq sync --recreate <path>` writes one again.
- The site's deploy wiring, fully generated from `gq.ops.json` and
  extracted from an existing content site: the Cloudflare CI Worker (`infra/ci`: Wrangler
  config, CI and mirror Workflows, webhook, release check, sandbox image),
  the Frontend deploy configuration and script (`infra/frontend.run.ts`,
  `infra/scripts/deploy-frontend.mjs`, `infra/package.json`), the CI release
  step (`scripts/ci-release.mjs`) and their tests (`scripts/ci.test.mjs`).
  Worker, Workflow, namespace, bucket, account and repository names come
  from `ci`, `artifacts`, `cloudflare` and `github`, the rest from
  `project`; a value the manifest doesn't have yet is written as a
  placeholder naming its key (`<ci.worker>`). The content-site fixture's
  manifest renders that site's files byte for byte.
- Managed root scripts for the deploy wiring: `deploy:frontend`,
  `deploy:frontend:raw` (the release step's Frontend deploy),
  `plan:frontend`, `infra:check`, `ci:check` and `test:scripts` (checks the
  content variant's `gq verify` runs).
- The CMS deploy script Ploi runs (`deploy/ploi/admin.sh`), fully generated
  and extracted from an existing content site: release download, Composer with the registry
  login, the copy-back of shipped plugins and themes, maintenance mode, the
  PHP-FPM reload and the `<PROJECT>_DEPLOY_STATUS` line. It activates the
  plugins `wordpress.plugins` lists, in order, then runs the site's deploy
  extensions (`deploy/ploi/admin.d/*.sh`, created once with a README) in
  lexical order; one that exits non-zero fails the deploy. The content-site
  fixture's manifest renders that site's script without its own steps (its
  theme, the plugin retirements and the clean-up of its git-based deploys),
  which belong in an extension.
- `gq new` writes a complete content site: create-once CMS and Frontend
  skeletons extracted from an existing content site without its plugins,
  child theme and pages (the CMS installs the GETQUICK plugins and `getquick-theme` from the
  registry, a `10-theme.sh` deploy extension activates the theme, and the
  Frontend renders GETQUICK blocks over WPGraphQL with its own copy of
  the block renderer), env templates holding public configuration and
  placeholders only, the workspace config (`pnpm-workspace.yaml`),
  `VERSION`, and a root `package.json` started with the site's own scripts
  and dependencies (`@getquick/site` pinned to the installed version). Its
  `gq.ops.json` lists the skeleton's plugins in `wordpress.plugins`. A
  generated site passes `pnpm verify`.
- `gq new` asks for the directory, project or variant it is missing when
  run in a terminal, and names them otherwise. It then prints the
  provisioning sequence (`ploi provision`, `cloudflare …`, `github setup`,
  `ci deploy`), running none of it.
- An app skeleton's create-once files are written only with their app:
  `gq sync` creates them while the app's directory (`apps/cms`,
  `apps/frontend`) is missing, never into an app the site already has.

### Changed

- `gq new` refuses a project name that isn't lowercase letters, digits and
  hyphens starting with a letter, since it names packages, Workers and the
  DDEV project, and an unknown `--variant`.
- `wordpress.plugins` in `gq.ops.json` takes plugin slugs only (letters,
  digits, `-`, `_` and `.`, starting with a letter or digit), since the
  deploy script activates each one.
- `gq.lock.json` also records a hash for each generated section
  (`sections`) and managed key (`keys`), and the create-once files it has
  created (`created`). A lock from 0.11.0 is upgraded on the next sync. An
  edit inside a section, or to a managed key, stops `gq sync` with a diff of
  the whole file, like an edited managed file.
- `gq sync` manages symlinks and executable files. A retargeted symlink, or
  anything else standing in its place, is a local edit, shown as a diff of
  the targets. A managed file that lost its executable bit is made
  executable again rather than taken for an edit.

## 0.11.0 — 2026-10-01

### Added

- `gq new <dir> --project <name> --variant content`, which writes a v1
  `gq.ops.json`, the blueprint's managed files and `gq.lock.json`, then runs
  `git init`. It uses no network and no secrets; `--variant commerce` is
  refused until phase 4.
- The blueprint's ownership manifest, `blueprint/ownership.json`, published
  with the package: fully generated files, generated sections, managed keys
  and create-once files. Its one managed file so far is the toolchain pins
  (`.mise.toml`).

### Changed

- `gq sync` regenerates the managed files after migrating `gq.ops.json` and
  records their hashes in `gq.lock.json`. A managed file that differs from
  the lock is a local edit: sync prints a diff and writes nothing.
  `gq sync --check` reports every pending change, and `--manifest` still
  limits sync to the manifest.

## 0.10.0 — 2026-10-01

### Added

- `gq.ops.json` v1 `release` (`jsonFiles`, `textFiles`, `paths`), `verify`
  (`checks`) and `doctor` (`requiredFiles`): additions appended to the
  blueprint's defaults for the site's variant, validated like every other
  key. The `content` defaults are a content site's release config; `commerce`
  has none. A text-file pattern is `{ regexp, flags?, replacement }`, with
  `{version}` in the replacement.
- `gq sync --manifest` folds a site's `shop-devtools.config.mjs` into
  `gq.ops.json` (with the v0 → v1 migration, or into a manifest gq 0.9.0
  already migrated) and removes it, keeping only what differs from the
  variant's defaults. It warns about `releaseBranch` (dropped), each default
  the module left out (now added) and each check it moves after the
  defaults, and refuses `composer`, `deploys`,
  `docsChangelogPath`, another `versionFile` or `changelogPath`, and
  replacements that aren't fixed text around the version. `--check` reports
  the fold as pending.

### Changed

- `gq release`, `gq version`, `gq verify` and `gq doctor` read their settings
  from `gq.ops.json` and the variant's defaults. While
  `shop-devtools.config.mjs` is still beside it, the release commands and
  `gq verify` refuse to run and `gq doctor` fails.
- `version sync` and `release prepare` end with the same "All project
  packages are synced" line as `version check`.

### Removed

- `gq release push --no-deploy` and the release config's `deploys`:
  Cloudflare CI deploys the pushed `v*` tag.
- The release config's `composer` packages pinned to the release version.

## 0.9.0 — 2026-10-01

### Added

- `gq.ops.json` schema v1, validated before any command runs: an integer
  `schemaVersion`, `project`, `variant` (`content` or `commerce`), `domains`
  with the roles `admin`, `frontend` and an optional `docs`, a
  `wordpress.plugins` list, and the blocks commands already read. Unknown
  keys fail by their path. The JSON Schema editors load through `$schema`
  ships as `schema/gq.ops.schema.json`, generated from the zod schema.
- `gq sync [--manifest] [--check] [--variant <content|commerce>]`, which
  applies pending manifest migrations and writes `gq.ops.json` back, or with
  `--check` reports them and exits 1 without writing. The v0 → v1 migration
  takes the variant from `--variant`, and drops and names `credentials`,
  `github.environment`, `github.secrets` and `github.variables`.

### Changed

- Every command refuses a manifest without `schemaVersion` (v0), pointing at
  `gq sync --manifest`, and one newer than the installed `gq` reads. Sites
  migrate with `gq sync --manifest --variant <content|commerce>`.
- `gq ploi provision` records a new site ID through the validated manifest
  writer, so it also works when `ploi.siteId` is absent.

### Removed

- `gq github actions sync`: its `github.secrets`/`github.variables` are not
  part of v1, and no site deploys from GitHub Actions.

## 0.8.0 — 2026-10-01

### Added

- The workspace runners as `gq setup [--no-ddev]`, `gq doctor` and
  `gq verify [--ci]` (`scripts/setup.mjs`, `doctor.mjs` and `verify.mjs`).
  The site still supplies what they check: `verify` runs the release config's
  `checks`, and `doctor` reads the required app files from its new
  `doctor.requiredFiles`, the Node minimum from `engines.node`, the toolchain
  pins from `packageManager` and `.mise.toml`/`.nvmrc`, and the DDEV project
  from `apps/cms/.ddev/config.yaml`.
- A check can declare `requires: ["php" | "ddev"]`; locally `verify` skips
  (and reports) a check whose requirement is missing. Without it, a
  `composer` check needs PHP, as before.
- `doctor` reports the running `@getquick/site` version, warning when it
  differs from the site's pin, and the Node pin from `.mise.toml`/`.nvmrc`.

### Changed

- `setup`'s next steps name `pnpm deploy:frontend` (not the missing
  `deploy:fe`).
- `verify`'s summary counts the checks it skipped.

## 0.7.0 — 2026-10-01

### Added

- The local CMS commands as `gq cms start [--foreground]`, `status`,
  `stop` and `describe` (`scripts/ddev.mjs`, with
  `scripts/lib/ddev-background.mjs` and `cms-dev-links.mjs`): background DDEV
  startup by a detached `gq` worker whose phase and log stay in
  `apps/cms/.local-plugins/`, foreground waiting, and `apps/cms/.env` wiring.
  The startup panel's title comes from `gq.ops.json` `project`.
- `gq cms composer install|update|reinstall|test|lint|lint:fix`
  (`scripts/cms-composer.mjs`), and `gq cms design [refresh]`
  (`scripts/cms-local-design.mjs`), which the Design override's DDEV hooks run.
- `exec` takes `timeout`, and `background: { log }` for a detached child that
  it doesn't wait for (resolving with its `pid`).

### Changed

- The local Design override's generated DDEV hooks run
  `../../node_modules/.bin/gq cms design [refresh]` instead of the site's
  `scripts/cms-local-design.mjs`; the next `gq cms start` rewrites them.

## 0.6.0 — 2026-10-01

### Added

- The Cloudflare provisioning as `gq cloudflare deploy-token`,
  `releases`, `media` and `ci` (each `[--dry-run]`;
  `scripts/cloudflare-deploy-token.mjs`, `cloudflare-releases.mjs`,
  `cloudflare-media.mjs` and `cloudflare-ci.mjs`), with their account-scoped
  Cloudflare and Artifacts clients. Token names derive from `gq.ops.json`
  `project`; account, zone, buckets, domain and Artifacts repository come
  from `cloudflare`, `releases`, `media`, `artifacts` and `ci`. What they mint
  goes to the `staging` Sigillo environment over stdin.
- The CI Worker commands as `gq ci deploy` and `gq ci runs`
  (`scripts/ci-deploy.mjs`), `gq github setup [--dry-run]`
  (`scripts/github-setup.mjs`) and `gq git artifacts setup|get|store|erase`
  (`scripts/git-artifacts.mjs`). The Worker lives in the new
  `gq.ops.json` `ci.directory` (default `infra/ci`); the GitHub repository is
  `github.repository`. The credential helper `setup` registers is the site's
  own `gq` under `gq sigillo run staging`, so existing clones re-run
  `git artifacts setup`.
- `run()` takes `stdin`, the readable stream `git artifacts get` reads git's
  credential request from; `bin/gq.mjs` passes `process.stdin`.
- `artifactsRemoteUrl({ accountId, namespace, repo })`, the Artifacts git
  remote, for a site's health check.

## 0.5.0 — 2026-10-01

### Added

- The database sync as `gq db sync [--yes]` (`scripts/db-sync.mjs`
  with `db-sync-run.mjs`'s relaunch under mkcert's CA) and `gq db backup`
  (`db-sync.mjs --backup-only`). It stays live → local only, and the
  export-only guard still refuses, before Ploi receives it, any server script
  that could write to a database. Site values come from `gq.ops.json`
  `backups`, `domains`, `ploi` and `cloudflare`, plus the new `local`:
  `local.adminEmail` (required by `sync`) is the local `dev` administrator's
  address, and `local.frontendUrl` (default `http://localhost:4321`) the
  local frontend the live one is replaced with.
- The modules `db sync` needs from the local CMS tooling, as is: the
  local Design source override (`scripts/lib/cms-local-design.mjs`, with an
  async `withDesignRegistryInstall` and `runDesignCommand` through `exec`),
  the host Composer install around it (`cms-composer.mjs`'s
  `composerInstall`), DDEV status and `apps/cms/.env` wiring
  (`scripts/lib/ddev.mjs`, `cms-env.mjs`; `S3_UPLOADS_BUCKET_URL` defaults
  from `media.domain`). They have no commands of their own yet, and the
  override's generated DDEV hooks run the site's
  `scripts/cms-local-design.mjs` until its DDEV startup moves into `gq`.

### Changed

- The export marker is named after `gq.ops.json` `project`:
  `<PROJECT>_DB_EXPORT`, so an existing site's marker is unchanged.

## 0.4.0 — 2026-10-01

### Added

- The Ploi workflows as `gq ploi provision [--dry-run | --yes]`
  (`scripts/ploi-provision.mjs`), `gq ploi release [--ref <ref>]
[--git-dir <dir>]` (`scripts/ploi-release.mjs`) and `gq ploi media
[--dry-run]` (`scripts/cloudflare-media.mjs --ploi-env`), with their
  server-scoped Ploi client, R2 client and `.env` editing. Site values come
  from `gq.ops.json` `ploi`, `domains`, `releases`, `media` and `cloudflare`;
  a missing key is a configuration error naming it. `release` still syncs
  Ploi's stored deploy script from the release commit before every deploy and
  hands `COMPOSER_AUTH` over as the `composer_auth` deploy variable, failing
  before any upload when it is missing.
- `run()` takes `lookup` (node:dns/promises' signature) for the DNS check
  behind `ploi provision`'s certificate step; `bin/gq.mjs` passes the real
  one.
- `ploiReleaseShippedPaths`, the paths a release archive ships, for a site's
  test of its deploy script.

### Changed

- The deploy status line `ploi release` waits for is named after
  `gq.ops.json` `project`: `<PROJECT>_DEPLOY_STATUS` (upper-cased, other
  characters as `_`), so an existing site's status line is unchanged.
- Outside a terminal the workflows print plain progress lines instead of
  Clack's spinners; the plan and results are the same.
- Hints name `gq` commands rather than a site's `pnpm` scripts.

## 0.3.0 — 2026-10-01

### Added

- The Sigillo wrapper (`scripts/sigillo/sigillo-run.mjs` and
  `sigillo-cli.mjs`) as `gq sigillo`: `run <environment> -- <command>`,
  `login`, `setup <environment>` and `secrets <environment> [arguments...]`.
  The project, API URL and environments come from `gq.ops.json` `sigillo`; a
  missing or placeholder value is a configuration error. The argv-safe form,
  per-command injection, bootstrap scrubbing and re-entry guard carry over;
  the guard variable is now the site-neutral `GQ_SIGILLO_REENTRY`. `setup`
  and `secrets` refuse `download` and `--mount` (also as `--mount=<path>`).
- `exec` accepts `stdio: "inherit"` for children that need the terminal; a
  child killed by a signal then exits 128 + the signal number.

### Changed

- `run()` resolves to a wrapped command's own exit code.

### Not carried over

- The wrapper's Windows `sigillo.cmd`/`npx.cmd` lookup, which could not run:
  `exec` spawns without a shell, and Node refuses `.cmd` files then.

## 0.2.0 — 2026-10-01

### Added

- The release and version commands of the vendored `shop-devtools`
  under `gq`, still reading the site's
  `shop-devtools.config.mjs`: `gq version check|sync [version]`,
  `gq release prepare [version]`, `gq release tag [version]`, and
  `gq release push <major|minor|fix> [--no-deploy]`. They replace
  `shop-devtools check|sync`, `prepare`/`release`, `tag` and `push`. Every git,
  check and deploy command runs through `run()`'s `exec`.
- `exec` forwards a child's output to `stdout`/`stderr` streams passed in its
  options as it arrives, so a release's checks and pushes stream as before.

### Changed

- `release prepare` covers both `shop-devtools prepare` and
  `shop-devtools release`, which differed only in the closing hint; it always
  prints it, naming `gq release tag`.
- File paths in the release config resolve from the site root (the directory
  with `gq.ops.json`), not the current directory.

### Fixed

- `release push` leaves a blank line between the new changelog entry and the
  previous one.

### Not carried over

- `docsChangelogPath` (the Starlight docs changelog page) and the legacy
  `wrangler` deploys, which the content site didn't use. A release config that
  still sets `docsChangelogPath` is an error rather than silently ignored.

## 0.1.1 — 2026-10-01

### Fixed

- The README describes the published package: install, configuration,
  commands, `run()`, and releasing.
- `exec` no longer crashes the process when a child exits without reading
  its input, and decodes output as UTF-8 so multibyte characters survive
  chunk boundaries.
- `run()` rejects a call without `stdout` and `stderr` up front instead of
  failing while reporting another error.
- `release:publish` stops with a clear message when a `git` check fails,
  instead of reading a failed `git status` as a clean tree.

## 0.1.0 — 2026-09-30

First release: `gq-ops` 0.1.0 (`Quick-Release/gq-ops@d972d12`) as the `gq` bin
of `@getquick/site`.

### Added

- `run(argv, { cwd, env, fetch, exec, stdout, stderr })`, the in-process entry
  point behind `gq`. It resolves to the exit code; commands read no
  `process.env` or `process.cwd()`, and every provider request and child
  process goes through the injected `fetch` and `exec`.
- A fixture-site test harness (`test/support/fixture-site.mjs`): a temporary
  Git repository with a `gq.ops.json`, and recording `fetch` and `exec` fakes.
- `pnpm release:publish`, which publishes a tagged version with `NPM_TOKEN`
  from Sigillo.

### Carried over from gq-ops, unchanged

- `gq context show`, `gq ploi …` (including all 225 `ploi api` operations),
  `gq cloudflare …`, and `gq github actions sync`, with the same forms, output,
  and `gq.ops.json` discovery.

### Changed

- Without `XDG_CONFIG_HOME` or `HOME` in `env`, no machine `gq/ops.env` is read.
- Ploi requests identify as `getquick-site/<version>` instead of
  `gq-ops/<version>`.

### Removed

- `gq credentials configure`, which wrote provider tokens to `.env`; sites
  inject them per command from Sigillo instead.
- `gq test post-deploy`, which only ran a site's own `pnpm gq test post-deploy`
  script.
