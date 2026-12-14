# Documentation

[Package overview and quick start](../README.md)

## Site guides

| Document                                                              | Use it for                                                                                                                                                            |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Generate and sync a site](guides/sites.md)                           | New content sites, managed-file ownership, locks, sync conflicts and create-once files.                                                                               |
| [Commerce sites](guides/commerce-sites.md)                            | New commerce sites: what the variant generates, rate-limit namespaces, private packages and adopting from a foundation.                                               |
| [Add the storefront Runtime](guides/storefront-runtime.md)            | Mounting `@quick-release/storefront` in a commerce Site generated before 0.29.0, and what its deploy then needs.                                                      |
| [Local site development](guides/local-development.md)                 | Setup, doctor, verify, DDEV, Composer and a local design-plugin checkout.                                                                                             |
| [Sigillo secrets](guides/secrets.md)                                  | Per-command secret injection and checkout login without downloading environments.                                                                                     |
| [Provisioning and deployment](guides/provisioning.md)                 | The new content Site flow and readiness, Ploi provisioning/releases/media, database backup and live-to-local sync, Cloudflare tokens/buckets, CI and GitHub wiring.   |
| [Move a Site onto the content pair](guides/content-pair-migration.md) | Moving a Site generated before 0.20.0 off its copied content runtime onto `getquick/gq-content` and `@getquick/content`.                                              |
| [Consent and legal pages](guides/consent.md)                          | The consent database (in the EU), its secrets and purge, the doctor and readiness checks, wiring the consent Runtime, and adopting it on an existing Site.            |
| [Headless Gravity Forms](guides/forms.md)                             | Declaring `forms`, the managed `/gq/forms/` route, rendering the block, Turnstile keys, Access, and the doctor and readiness checks.                                  |
| [Agent access to production CMS content](guides/cms-content.md)       | An agent's REST route to a page's block markup behind Access: the `GQ_CMS_AGENT_*` credentials, `gq content` get/diff/validate/put, rollback and break-glass `gq wp`. |
| [Plugin telemetry credential](guides/plugin-telemetry.md)             | A Site's telemetry-only key pair per stage: `gq telemetry` provision, rotate, revoke, off/on, status, and delivering it to the CMS.                                   |
| [Offboarding a Site](guides/offboarding.md)                           | Cutting a leaving client's public URLs and credentials, the guards while it is offboarded, restoring it, and archiving it before deleting its infrastructure.         |
| [Agent skills](guides/skills.md)                                      | Register, update, lock and safely check upstream agent skills under `.agents/skills`.                                                                                 |
| [Agent scope](guides/agent-scope.md)                                  | The hooks that keep an agent session in its own repository: the router and the write fence.                                                                           |

[CMS dependency patches](guides/dependency-patches.md) covers the wpgraphql-blocks
warning fix, existing-Site adoption and Nomia extension retirement.

## Reference

| Document                                                    | Use it for                                                                                       |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [Site manifest and environment](reference/manifest.md)      | Site discovery, schema v1, manifest migrations and provider token/ID precedence.                 |
| [Frontend frameworks](reference/frontend-frameworks.md)     | Framework selection, Start skeleton, deployment proof and adoption boundaries.                   |
| [Commands](reference/commands.md)                           | Command syntax, output and mutation confirmation.                                                |
| [Release and version commands](reference/release.md)        | Variant defaults, release/verify/doctor additions and release-config migration.                  |
| [Blueprint packages](reference/packages.md)                 | The package catalogue, `gq packages check` and `propose`, and the deferred fleet rollout.        |
| [Programmatic use](reference/programmatic-use.md)           | The existing `run()` interface and injected adapters.                                            |
| [Reference Site](reference/reference-site.md)               | Cooldown Gaming, the live content Site the blueprint is tested against: its repository and URLs. |
| [Rate-limit namespaces](reference/rate-limit-namespaces.md) | The fleet's register of commerce Sites' rate-limit namespace IDs, by Cloudflare account.         |

## Contributors

[Develop and publish gq-site](development.md) covers the toolchain, checks,
test naming and fixture-site seam, schema generation, and npm publishing.

## Design and records

The glossary, ADRs, plans, research and agent guidance live in the
repository, not the npm package. These links point to the repository so they
also work from the installed package; decisions are linked, not copied into
guides.

- [Glossary](https://github.com/Quick-Release/gq-site/blob/main/GLOSSARY.md): domain terminology.
- [ADR 0001: The GETQUICK site blueprint](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0001-the-getquick-site-blueprint.md): the blueprint decision.
- [ADR 0002: Generate sites from one versioned manifest](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0002-generate-sites-from-a-versioned-manifest.md): manifest and ownership decisions.
- [ADR 0003: Serve published content from a durable store](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0003-serve-published-content-from-a-durable-store.md): the Frontend's publication store.
- [ADR 0004: Serve entries from the store, with a cold lookup](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0004-serve-entries-from-the-store-with-a-cold-lookup.md): stored pages and posts.
- [ADR 0005: Refresh publications through signed CMS events](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0005-refresh-publications-through-signed-cms-events.md): publication events.
- [ADR 0006: Withdraw publications through signed CMS events](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0006-withdraw-publications-through-signed-cms-events.md): withdrawals.
- [ADR 0007: Refresh shared settings through settings events](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0007-refresh-shared-settings-through-settings-events.md): settings events.
- [ADR 0008: Retry event delivery from the CMS on a server cron](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0008-retry-event-delivery-from-the-cms-on-a-server-cron.md): delivery retries and delay reporting.
- [ADR 0009: Reconcile missed changes on the CMS's scheduler](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0009-reconcile-missed-changes-on-the-cms-scheduler.md): reconciliation every minute.
- [ADR 0010: Declare a new content Site ready through one readiness gate](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0010-declare-a-new-content-site-ready-through-one-readiness-gate.md): `gq site check`, the new-Site flow and its acceptance gates.
- [ADR 0011: Offboard a Site by cutting its access before archiving it](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0011-offboard-a-site-by-cutting-access-before-archiving.md): `gq offboard`, its guards, `--restore` and `--archive`.
- [ADR 0012: Keep a Site's code in Artifacts when it has no GitHub repository](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0012-keep-a-sites-code-in-artifacts-when-it-has-no-github-repository.md): Artifacts-only Sites.
- [ADR 0013: Serve each language from its own shared rows](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0013-serve-each-language-from-its-own-shared-rows.md): bilingual Sites' rows, events, reconciliation and readiness.
- [ADR 0014: Keep a Site's code in the EU unless it opts out](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0014-keep-a-sites-code-in-the-eu-unless-it-opts-out.md): Artifacts namespace jurisdictions.
- [ADR 0015: Hold only the blueprint in this repository](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0015-hold-only-the-blueprint-in-this-repository.md): what belongs in gq-site and what moved out.
- [ADR 0016: Activate CMS releases from kept builds, and roll back code only](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0016-activate-cms-releases-from-kept-builds-and-roll-back-code-only.md): the CMS release layout, rollback and partial releases.
- [ADR 0017: Generate commerce Sites from the variant alone](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0017-generate-commerce-sites-from-the-variant-alone.md): what the commerce variant generates and manages, and what waits on package releases.
- [ADR 0021: Declare a commerce Site ready through the same gate](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0021-declare-a-commerce-site-ready-through-the-same-gate.md): `gq site check` on a commerce Site, and what it leaves out.
- [ADR 0022: Run WordPress's scheduled events from a server cron](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0022-run-wordpress-scheduled-events-from-a-server-cron.md): the WP-Cron crontab `gq ploi provision` adds to every Site's CMS.
- [ADR 0023: Move a Site's Alchemy pins with the managed infra](https://github.com/Quick-Release/gq-site/blob/main/docs/adr/0023-move-sites-alchemy-pins-with-the-managed-infra.md): the workspace catalog's Alchemy and Effect pins as managed keys, beta.84 as the first hop, and no pin younger than pnpm's `minimumReleaseAge`.
- [Rollout plan and evidence](https://github.com/Quick-Release/gq-site/blob/main/docs/plans/getquick-blueprint-rollout.md): accepted gates, passed phases and adoption checklist.
- [Research](https://github.com/Quick-Release/gq-site/tree/main/docs/research): dated inventories and implementation research.
- [Agent guidance](https://github.com/Quick-Release/gq-site/tree/main/docs/agents): issue tracking, triage and domain-document use.

The [Ploi API endpoint inventory](research/ploi-api.md), researched on
2026-09-18, is included in the package. Its logical CLI names are descriptive,
not commands; the [command reference](reference/commands.md) is the CLI
contract.
