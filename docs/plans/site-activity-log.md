# Site activity log: gq-site handoff

- Date: 2026-12-08.
- Status: not started. Blocked on the gq-platform ADR for implementation; the
  inventory and design below can start now.

Coordination: [gq-platform handoff](https://github.com/Quick-Release/gq-platform/blob/main/docs/adoption/site-activity-log/README.md).

This file is a handoff for a new agent session in this repository. It is
self-contained: read it, then the research.

## The feature

The user asked (2026-12-08): "record all WordPress actions in a database per
client, just like the plugin Simple History does, on the client's Banquinha
account, so both of us can review history. This should record user activity
and WooCommerce client activity, as well as WordPress events."

Working name: **Site activity log**. Read the research before anything else:
[`docs/research/wordpress-activity-log.md`](https://github.com/Quick-Release/gq-platform/blob/main/docs/research/wordpress-activity-log.md) in gq-platform. It
covers the hooks, Simple History's data model, storage limits, Banquinha's
access model and the GDPR roles, with primary sources.

## What the research recommends (the ADR decides)

- A **separate capability** from Plugin telemetry. ADR 0016 and `gq-telemetry`
  stay personal-data-free and staff-only. An activity log breaks ADR 0016
  decisions 3, 4, 6 and 7, so it gets its own gq-platform ADR.
- **Capture already exists.** gq-site installs Simple History (pinned 5.37.0 on
  2026-12-08) on every new Site, and gq-config already writes audit entries into it. Keep
  Simple History as the on-Site capture layer.
- **Gaps:** WooCommerce coverage, an off-Site copy, and a review surface.
- **Shape:** a forwarder in gq-config listens to `simple_history/log/inserted`
  and sends minimised, signed batches every few minutes (not daily) with its
  own credential, to EU-jurisdiction storage. Banquinha shows the history to
  Client Members and GETQUICK Operators.

## Answered by the user (2026-12-08): inputs to the ADR

- **Physical isolation:** each client's log in its own database, not a shared
  one with a tenant column. Per client or per Site is still open.
- **Purposes include GETQUICK's own** (fleet security, support), not only the
  client's. GETQUICK is then likely a controller or joint controller for that
  use. The DPA or client contract must say so. Legal review is required.
- **Customer data: as much as we can,** including guest checkouts. Every field
  still needs a data-minimisation check in legal review.
- **Retention: 24 months,** matching Banquinha's audit policy. What happens
  when a client leaves is open.

## Gates (apply in every repo)

1. **ADR first.** No implementation merges until the gq-platform ADR for the
   Site activity log is accepted and its adoption plan is approved under ADR 0002. Research, design, specs, tickets and local prototypes may start now.
2. **Legal before production.** No production Site sends activity data until
   legal review and the client contract or DPA changes are done. Staging may
   go earlier if the ADR allows it.
3. **Human approval for operations.** Deploying, creating Cloudflare
   resources, provisioning credentials and enabling sending each need explicit
   human approval. Approval to implement isn't approval to deploy.
4. **Cross-repo decisions go to gq-platform.** If this repo's work needs a
   decision another repo depends on (a field list, a Contract, an owner),
   raise it in gq-platform instead of deciding it here.

## All handoffs

| Repo                    | Handoff                                                                                                                                         | Scope                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| gq-platform             | [`docs/adoption/site-activity-log/README.md`](https://github.com/Quick-Release/gq-platform/blob/main/docs/adoption/site-activity-log/README.md) | ADR, ownership and adoption plan (start here)                      |
| **gq-site** (this repo) | [`docs/plans/site-activity-log.md`](./site-activity-log.md)                                                                                     | Simple History on every Site, per-Site credential, Site ID mapping |
| gq-config               | [`docs/plans/site-activity-log.md`](https://github.com/Quick-Release/gq-config/blob/main/docs/plans/site-activity-log.md)                       | On-Site forwarder                                                  |
| gq-ecommerce            | [`docs/plans/site-activity-log.md`](https://github.com/Quick-Release/gq-ecommerce/blob/main/docs/plans/site-activity-log.md)                    | WooCommerce order, customer and store loggers                      |
| gq-payments             | [`docs/plans/site-activity-log.md`](https://github.com/Quick-Release/gq-payments/blob/main/docs/plans/site-activity-log.md)                     | Payment and refund loggers                                         |
| banquinha               | [`docs/plans/site-activity-log/README.md`](https://github.com/Quick-Release/banquinha/blob/main/docs/plans/site-activity-log/README.md)         | Per-client store and the history view                              |

## This repo's part

gq-site's Blueprint already installs and pins Simple History (`src/sync/new.mjs`
and `blueprint/templates/apps/cms/composer.json`, version 5.37.0 on 2026-12-08) and
provisions per-Site secrets. The research proposes it owns:

- **Fleet coverage.** Only new Sites get Simple History from the Blueprint.
  Inventory which existing fleet Sites run it, at which version, and with which
  retention setting, then plan the rollout to the rest.
- **On-Site retention.** Once an off-Site copy exists, the on-Site log is a
  short buffer. Set Simple History's retention to match the ADR.
- **A per-Site activity-log credential**, separate from the Plugin telemetry
  credential. ADR 0016 forbids reusing telemetry credentials for other
  purposes. Provisioning needs human approval.
- **The Site ID to Client Organization mapping** with Banquinha. The Site ID
  is the `gq.ops.json` `project` name. This needs a Contract between the two
  repos; agree on it through gq-platform.
- Optionally, **deploy events** (who deployed what, when) as log entries.

## Can start now

- The fleet inventory: read-only, no Site changes.
- A design for the credential and the mapping Contract, to feed the ADR.

Don't change the Blueprint's Simple History pin or settings until the ADR is
accepted.
