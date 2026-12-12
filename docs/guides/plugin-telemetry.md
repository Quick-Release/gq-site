# Plugin telemetry credential

[Documentation](../README.md)

Every fleet Site's CMS sends one aggregated Plugin telemetry snapshot a day to
`gq-telemetry`, signed with a credential used for telemetry only
([gq-platform ADR 0016](https://github.com/Quick-Release/gq-platform/blob/main/docs/adr/0016-plugin-telemetry-aggregated-personal-data-free-snapshots.md)).
`gq telemetry` gives a Site that credential, one per stage, and changes it in
`gq-telemetry`'s Site registry. It changes only the Site it runs in, and only
the stage you name.

```sh
gq telemetry provision <staging|production>
gq telemetry rotate <staging|production>
gq telemetry revoke <staging|production>
gq telemetry off <staging|production>
gq telemetry on <staging|production>
gq telemetry status <staging|production> [--json]
gq telemetry ploi <staging|production> [--dry-run]
```

The stage is `staging` or `production`. Local and dev never get a credential,
so they can never send, and `gq telemetry` refuses `local`, `dev` and
`development` before it reads or changes anything.

Production keys can be issued now, but the receiver rejects production
snapshots until its production gate opens, after the legal review in
[gq-platform #313](https://github.com/Quick-Release/gq-platform/issues/313).
Staging sends first.

## The credential

An Ed25519 key pair, new every time: the registry never accepts a key twice.
The Site ID is the Site's `gq.ops.json` `project`, which must match the
registry's Site ID pattern: lowercase letters, digits and hyphens, 1–63
characters, starting and ending with a letter or digit. `gq telemetry` refuses
any other `project` before it reads or changes anything.

| Where                                                 | What                                                                                                                                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Site's Sigillo environment named after the stage  | `GQ_TELEMETRY_PRIVATE_KEY`: the 32-byte private key seed, standard base64. Only that: its key ID (lowercase hex SHA-256 of the public key) is always derived from it |
| The Ploi site's `.env`, then the CMS, after a release | the private key and its derived key ID, beside the collector's other settings (see [Deliver it to the CMS](#deliver-it-to-the-cms))                                  |
| `gq-telemetry`'s Site registry                        | the public key, for the Site ID and stage                                                                                                                            |

The stage's Sigillo environment is the one `gq.ops.json`
`sigillo.environments` maps `staging` or `production` to. Map it first; `gq`
names the missing mapping otherwise. The private key goes to Sigillo over
stdin. It is never in argv, never printed, and never written to a file in
the Site's repository. The key ID isn't secret and is printed.

## Provision, rotate and revoke

`provision` creates the key pair, stores the private key in the stage's
Sigillo, then registers the public key. If Sigillo doesn't store it, nothing
is registered, and the message gives Sigillo's exit code, never its output.
It refuses a stage that already has a key. Rotate that one instead.

`rotate` does the same for a stage that has a key. Registering the new key
revokes the old one at once, for this Site and stage only. Until the new key
reaches the CMS, its sends get `401` and stay buffered for up to 7 days, so
deliver it straight away. The old key is replaced only once the new one is
stored: if registering fails, the old key and the CMS that has it keep
working, `status` reports the stored key as unregistered, and rotating again
recovers.

```sh
gq telemetry rotate production
gq sigillo run staging -- gq telemetry ploi production
pnpm ploi:release
```

`revoke` revokes the stage's key and leaves it with none. The receiver then
rejects the Site's snapshots until `provision` issues a new key. The revoked
key stays in Sigillo, where it is useless. `ploi` empties it from the CMS.

## Deliver it to the CMS

`gq telemetry ploi <stage>` sets the lines gq-config's collector reads
([gq-config#45](https://github.com/Quick-Release/gq-config/pull/45)) in the
Ploi site's `.env`, leaving every other line as it is:

| Line                       | Value                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GQ_TELEMETRY_PRIVATE_KEY` | the stage's private key, from its Sigillo environment; emptied while the CMS is switched off                                                            |
| `GQ_TELEMETRY_KEY_ID`      | its key ID, derived from it. The collector sends nothing when it doesn't match the key; emptied with the key                                            |
| `GQ_TELEMETRY_SITE_ID`     | `gq.ops.json` `project`. Required: the CMS has no other source for it. Set when the credential is delivered, left as it is when the CMS is switched off |
| `GQ_TELEMETRY_URL`         | the stage's gq-telemetry host (see [The registry's access](#the-registrys-access)). Set with the credential, like the Site ID                           |
| `GQ_TELEMETRY_DISABLED`    | `1` while the CMS is switched off (see below); emptied once it may send again; else absent                                                              |

`ploi` switches the CMS off whenever it mustn't send: the stage is off in the
registry, has no registered key (after `revoke`), or the Site is offboarded.
It then sets `GQ_TELEMETRY_DISABLED='1'` and empties every assignment of the
credential, exported, spaced or repeated, and reads neither a seed nor the
receiver, so nothing missing there can stop it. Otherwise it delivers the
credential, and refuses, changing nothing, unless the key ID of the private
key in Sigillo is the registered key, so it never delivers a stale key.

The collector takes the stage from WordPress's environment type. The names
are defined once, in `src/telemetry/credential.mjs`. The next CMS release
copies the `.env` into the CMS. It needs the Ploi token, so run it through
`gq sigillo run staging`. It always reads the stage's credential from
Sigillo, never from the command's environment, which under
`gq sigillo run staging` holds whatever that environment has. `--dry-run` shows which lines
would change, never their values. If Ploi refuses the update, the message
gives its HTTP status, never its answer, which may repeat the `.env`.

`gq.ops.json` names one Ploi site, and its CMS is one stage: `ploi.stage`,
`staging` or `production`, production when left out. `ploi` delivers that
stage only, and refuses any other before it reads or changes anything. A Site
whose only Ploi CMS is its staging CMS says so:

```json
"ploi": { "serverId": "…", "siteId": "…", "stage": "staging" }
```

and delivers with `gq sigillo run staging -- gq telemetry ploi staging`.

A key is bound to its stage, and the receiver rejects a snapshot whose stage
isn't the key's (`400 site_mismatch`). gq-config signs with
`wp_get_environment_type()`, so before delivering a key `ploi` reads the CMS's
WordPress stage from the `.env` as Bedrock does (`WP_ENVIRONMENT_TYPE`, else
`WP_ENV`, else production) and refuses, changing nothing, unless it is the
stage. gq never sets it: the CMS's stage is the Site's decision, with side
effects of its own (Bedrock's `config/environments/staging.php`, plugins that
key off it). Set it in the Ploi `.env` first, then deliver. Switching the CMS
off isn't checked, since it then sends nothing.

`ploi` edits the `.env` only in a strict form: blank lines, `#` comments and
`NAME=value` lines (`NAME` in capitals, digits and `_`, optionally
`export`ed, no space around `=`; a value unquoted without spaces, or quoted
and closed). A `.env` with any other line is left as it is, with a message
to fix it by hand in Ploi. After editing, `ploi` reads its result back and
writes it only if each line it set holds exactly its value.

`gq ploi api` never shows a `.env`: `environment.get-env-from-site` prints
only how many assignments it has, `environment.update-env-from-site` only that
it succeeded, a dry run only the method and path, and both refuse `--all` and
`--query`. View the `.env` in the Ploi dashboard.

## Switch a Site off or on

`off` and `on` set the stage's status in the registry. The receiver rejects
snapshots from a stage that is off, and the key is kept, so `on` needs no new
credential. To switch a Site off completely, switch off both stages.

That is the receiver's half of the per-Site off switch. The Site's own half,
which stops collection and sending on the CMS (ADR 0016, decision 9), is
`GQ_TELEMETRY_DISABLED`. `gq telemetry ploi` sets it from the registry's
record, so the registry stays the one place a stage is switched:

```sh
gq telemetry off production
gq sigillo run staging -- gq telemetry ploi production
pnpm ploi:release
```

Switching back on is the same with `on`: `ploi` then delivers the credential
again from Sigillo and empties `GQ_TELEMETRY_DISABLED`. Until the release lands, the CMS keeps sending and
the receiver rejects it, so nothing is stored either way.

## Check

`gq telemetry status <stage>` reads the registry's record and the private key
in the stage's Sigillo, and derives its key ID. It passes (exit 0) when the
registered key is the one Sigillo keeps, and says so when the stage is switched off. It fails when the stage
isn't registered, has no key, or Sigillo keeps a different key. Rotate to
repair that. `--json` prints `siteId`, `stage`, `registered`, `status`,
`keyId`, `sigilloKeyId` and `ok`.

## The registry's access

gq-telemetry runs each stage as its own deployment, on its own host, which
serves both the receiver (`/v1/snapshots`) and the Site registry
(`/v1/registry/…`). Each stage's registry is behind its own Cloudflare Access
application, which admits only that stage's operator service token. `gq`
sends its Client ID and Secret as `CF-Access-Client-Id` and
`CF-Access-Client-Secret` on every request.

| Stage        | Host                               | Operator service token             | Its Client ID and Secret, in GQ Platform `ops`                                                 |
| ------------ | ---------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| `staging`    | `https://telemetry-staging.bnq.pt` | `gq-telemetry-staging-registry`    | `GQ_TELEMETRY_STAGING_REGISTRY_CLIENT_ID`, `GQ_TELEMETRY_STAGING_REGISTRY_CLIENT_SECRET`       |
| `production` | `https://telemetry.bnq.pt`         | `gq-telemetry-production-registry` | `GQ_TELEMETRY_PRODUCTION_REGISTRY_CLIENT_ID`, `GQ_TELEMETRY_PRODUCTION_REGISTRY_CLIENT_SECRET` |

The hosts aren't secret and are fixed in `gq` (`src/telemetry/fleet.mjs`).
`gq telemetry <stage>` reads only that stage's token, sends it only to that
stage's host, and `ploi` gives the CMS that same host as `GQ_TELEMETRY_URL`.
A staging command can never use production's token or host, nor the reverse.

`gq` reads the token per command, with your own Sigillo login, from GQ
Platform `ops` only
([gq-platform ADR 0013](https://github.com/Quick-Release/gq-platform/blob/main/docs/adr/0013-fleet-registry-credentials-read-at-use-from-gq-platform-ops.md)):
never from a Site's Sigillo, the shell or a `.env`, so the read-only agent
tokens (GQ Platform `agent`) never reach a registry write through `gq`. The
staging secret is passkey-protected: each `gq telemetry` command that reads
it waits for a human to approve the read. Without the token, the command
stops before any request and names the two secrets, never their values.
`gq` never follows a redirect from the registry, so the token can't be
forwarded either. A refusal is reported by the registry's error code
(`access_denied`, `key_already_used`, …), never with the token.

While a Site is offboarded, `provision`, `rotate` and `on` refuse. `revoke`,
`off` and `status` still work, and so does `ploi` once the stage is off or
revoked: it then only clears the CMS, setting `GQ_TELEMETRY_DISABLED` and
emptying the credential, and never delivers a key.

## Bruaa staging pilot: operator steps

The steps a human operator runs for Bruaa's staging key
([gq-platform#321](https://github.com/Quick-Release/gq-platform/issues/321)).
A human runs them because the registry write needs the passkey-protected
staging token: approve Sigillo's passkey prompt whenever a command asks.
Bruaa's only Ploi CMS is its staging CMS (`gq.ops.json` `ploi.stage` is
`staging`), and its Sigillo maps `staging`. Run everything from a Bruaa
checkout on a `@getquick/site` release that has the per-stage registry (the
first after 0.46.0), after `pnpm install`.

1. Sign in to Sigillo with a login that can read GQ Platform `ops`:

   ```sh
   pnpm sigillo:login
   ```

2. In the Ploi dashboard, check that the Bruaa CMS's `.env` sets
   `WP_ENVIRONMENT_TYPE=staging` (Bruaa's template says `production`).
   `ploi` refuses to deliver a key otherwise, and never sets it itself.
3. Create the key pair, store its private key in Bruaa's Sigillo `staging` and
   register its public key with the staging registry:

   ```sh
   pnpm exec gq telemetry provision staging
   ```

4. Check the registered key is the one Sigillo keeps (exit 0):

   ```sh
   pnpm exec gq telemetry status staging
   ```

5. Preview, then write the CMS's `.env` lines: the key, its key ID, the Site
   ID `bruaa`, `GQ_TELEMETRY_URL='https://telemetry-staging.bnq.pt'` and an
   emptied off switch:

   ```sh
   pnpm exec gq sigillo run staging -- gq telemetry ploi staging --dry-run
   pnpm exec gq sigillo run staging -- gq telemetry ploi staging
   ```

6. Release the CMS, which copies the `.env` into it:

   ```sh
   pnpm ploi:release
   ```

7. Check again, then follow gq-telemetry's staging acceptance
   ([`docs/deploying-staging.md`](https://github.com/Quick-Release/gq-telemetry/blob/main/docs/deploying-staging.md))
   for the first accepted snapshot after a real WordPress cron run:

   ```sh
   pnpm exec gq telemetry status staging
   ```

To exercise the off switch afterwards, `pnpm exec gq telemetry off staging`,
then steps 5 and 6 again; `on` reverses it the same way.
