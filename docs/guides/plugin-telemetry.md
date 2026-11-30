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
The Site ID is the Site's `gq.ops.json` `project`.

| Where                                                 | What                                                                                                                                           |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| The Site's Sigillo environment named after the stage  | `GQ_TELEMETRY_PRIVATE_KEY` (the 32-byte private key seed, standard base64) and `GQ_TELEMETRY_KEY_ID` (lowercase hex SHA-256 of the public key) |
| The Ploi site's `.env`, then the CMS, after a release | the same two lines, where gq-config's collector reads them                                                                                     |
| `gq-telemetry`'s Site registry                        | the public key, for the Site ID and stage                                                                                                      |

These two names are **placeholders** until gq-config's collector
([gq-platform #319](https://github.com/Quick-Release/gq-platform/issues/319))
settles its own. They are defined once, in `src/telemetry/credential.mjs`.

The stage's Sigillo environment is the one `gq.ops.json`
`sigillo.environments` maps `staging` or `production` to. Map it first; `gq`
names the missing mapping otherwise. The private key goes to Sigillo over
stdin. It is never in argv, never printed, and never written to a file in
the Site's repository. The key ID isn't secret and is printed.

## Provision, rotate and revoke

`provision` creates the key pair, stores both secrets in the stage's Sigillo,
then registers the public key. It refuses a stage that already has a key.
Rotate that one instead.

`rotate` does the same for a stage that has a key. Registering the new key
revokes the old one at once, for this Site and stage only. Until the new key
reaches the CMS, its sends get `401` and stay buffered for up to 7 days, so
deliver it straight away:

```sh
gq telemetry rotate production
gq sigillo run staging -- gq telemetry ploi production
pnpm ploi:release
```

`revoke` revokes the stage's key and leaves it with none. The receiver then
rejects the Site's snapshots until `provision` issues a new key. The
revoked key stays in Sigillo and in the CMS, where it is useless.

## Deliver it to the CMS

`gq telemetry ploi <stage>` reads the stage's credential from Sigillo and
sets those two lines of the Ploi site's `.env`, leaving every other line as it
is. The next CMS release copies the `.env` into the CMS. It needs the Ploi
token, so run it through `gq sigillo run staging`. It always reads the named
stage's credential from Sigillo, never from the command's environment, which
under `gq sigillo run staging` holds staging's. `--dry-run` shows which lines
would change, never their values.

`gq.ops.json` names one Ploi site, the Site's one CMS, so it holds one stage's
credential at a time. Deliver the stage that CMS is: `production` once the
Site is live. A key is bound to its stage, and the receiver rejects a
snapshot whose stage isn't the key's (`400 site_mismatch`).

## Switch a Site off or on

`off` and `on` set the stage's status in the registry. The receiver rejects
snapshots from a stage that is off, and the key is kept, so `on` needs no new
credential. To switch a Site off completely, switch off both stages. This is
the receiver's half of the per-Site off switch. The setting that stops the
collector on the Site itself belongs to gq-config.

## Check

`gq telemetry status <stage>` reads the registry's record and the key ID in the
stage's Sigillo. It passes (exit 0) when the registered key is the one Sigillo
keeps, and says so when the stage is switched off. It fails when the stage
isn't registered, has no key, or Sigillo keeps a different key. Rotate to
repair that. `--json` prints `siteId`, `stage`, `registered`, `status`,
`keyId`, `sigilloKeyId` and `ok`.

## The registry's access

The registry is behind a Cloudflare Access application that admits one
service token. `gq` sends its Client ID and Secret as `CF-Access-Client-Id`
and `CF-Access-Client-Secret` on every request. The registry's address and
token are the fleet's, kept once in GQ Platform `ops` (see
[Sigillo secrets](secrets.md#gq-platform-ops-the-telemetry-registry)):

| Secret                                | What it is                               |
| ------------------------------------- | ---------------------------------------- |
| `GQ_TELEMETRY_REGISTRY_URL`           | the registry's HTTPS origin              |
| `GQ_TELEMETRY_REGISTRY_CLIENT_ID`     | the Access service token's Client ID     |
| `GQ_TELEMETRY_REGISTRY_CLIENT_SECRET` | the Access service token's Client Secret |

`gq` reads them per command with your own Sigillo login. A value already in
the command's environment wins. A refusal is reported by the registry's error
code (`access_denied`, `key_already_used`, …), never with the token.

While a Site is offboarded, `provision`, `rotate`, `on` and `ploi` refuse.
`revoke`, `off` and `status` still work.
