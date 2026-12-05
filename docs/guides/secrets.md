# Sigillo secrets

[Documentation](../README.md)

`gq sigillo` runs the [Sigillo](https://www.npmjs.com/package/sigillo) CLI
against the project and environments in the site's `gq.ops.json`, so the
project ID lives in one place:

```json
{
  "sigillo": {
    "apiUrl": "https://secrets.example.com",
    "projectId": "01ABCDEFGHJKMNPQRSTVWXYZ00",
    "environments": { "local": "dev", "staging": "staging" }
  }
}
```

`environments` maps the names scripts use to Sigillo environments.
`gq sigillo run <environment> -- <command>` runs one command with that
environment's secrets: `sigillo run` starts `gq` again, which drops Sigillo's
own bootstrap variables (`SIGILLO_TOKEN`, `SIGILLO_API_URL`,
`SIGILLO_PROJECT`, `SIGILLO_ENVIRONMENT`) before running the command in the
site root. The inner step runs only when `SIGILLO=1` and the wrapper's guard
variable, `GQ_SIGILLO_REENTRY=1`, are both set. Everything after `--` is
passed on as-is, never through a shell.

Secrets are only ever injected per command: the wrapper never passes
`--mount`, and `setup`/`secrets` refuse `download` and `--mount`. `login` is
per checkout (`--scope .`). The site's installed `sigillo` bin is used, or
before the first install, the version the site pins in `devDependencies`, via
`npx`. Each of these commands hands the terminal to the child and exits with
its code.

```json
{
  "scripts": {
    "deploy": "gq sigillo run staging -- node ./scripts/deploy.mjs",
    "sigillo:login": "gq sigillo login"
  }
}
```

For provider token precedence, see the [manifest and environment reference](../reference/manifest.md).
For the optional, separate CMS GraphQL and automation identities, see
[Cloudflare Access for the CMS](cms-access.md). A Site with headless forms
that chose Turnstile keeps `TURNSTILE_SECRET_KEY` and `TURNSTILE_SITE_KEY` in
staging; see [Headless Gravity Forms](forms.md#turnstile).
`gq cloudflare cms-edge` stores `CLOUDFLARE_EDGE_CHECK_API_TOKEN` in staging:
a read-only token (Zone Read, DNS Read and Zone WAF Read on the Site's zone)
`gq site check` reads the CMS hostname's DNS records and the zone's
rate-limiting rules with, and `pnpm ci:deploy` binds to the CI Worker for
its daily security check; see [Cloudflare provisioning](provisioning.md#cloudflare-provisioning-and-ci).

## GQ Platform `ops`: the GETQUICK CI App

The GETQUICK CI GitHub App and its token broker
([gq-platform ADR 0012](https://github.com/Quick-Release/gq-platform/blob/main/docs/adr/0012-fleet-ci-credentials-through-a-github-app-and-token-broker.md))
are fleet-wide, so their secrets live in the GQ Platform Sigillo project
(`01M5Z0QYDH1PPN7N3C4A7KZAXJ`), environment `ops`, not in any Site:

| Secret                                              | Written by                              | Read by                                                                                                |
| --------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GQ_CI_GITHUB_APP_ID`                               | `gq github app create`                  | `gq ci broker deploy`, `gq github setup --app`                                                         |
| `GQ_CI_GITHUB_APP_SLUG`                             | `gq github app create`                  | `gq ci broker deploy`                                                                                  |
| `GQ_CI_GITHUB_APP_PRIVATE_KEY` (PKCS#8, base64 DER) | `gq github app create`                  | `gq ci broker deploy` (into the broker), `gq github setup --app` (in memory, to read the installation) |
| `GQ_CI_GITHUB_APP_INSTALLATION_ID`                  | `gq github app create`                  | `gq github setup --app`, `gq ci broker deploy`                                                         |
| `GQ_CI_BROKER_KEY`                                  | `gq github app create` (generated once) | `gq ci broker deploy`, `gq github setup --app`                                                         |

`gq` reads them per command through the Site's Sigillo CLI on the same
server (`sigillo.apiUrl`), so the person running the command needs access to
the GQ Platform project as well as the Site's. A Site's staging holds only
its own `GQ_CI_BROKER_TOKEN` (good for its repository alone) and
`GQ_CI_BROKER_URL`. Never copy the App key or the broker key into a Site.

## GQ Platform `ops`: the registry credentials

Every Site installs from the same two private registries, so their logins are
the fleet's, not a Site's
([gq-platform ADR 0013](https://github.com/Quick-Release/gq-platform/blob/main/docs/adr/0013-fleet-registry-credentials-read-at-use-from-gq-platform-ops.md)).
They live once in GQ Platform `ops`, beside the App:

| Secret                  | What it is                                                                                                                                               | Read by                                                                              |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `COMPOSER_AUTH`         | Composer's JSON login (`http-basic`) for the GETQUICK registry, `proxy.composer.getquick.io`                                                             | every `gq sigillo run`                                                               |
| `GITHUB_PACKAGES_TOKEN` | a classic personal token with only `read:packages`, from a Quick-Release machine account, for GitHub Packages (`npm.pkg.github.com`, `@quick-release/*`) | every `gq sigillo run`, and `gq setup`'s install on a Site that uses GitHub Packages |

GitHub App tokens don't authenticate to GitHub Packages' npm registry, so the
packages token stays a classic personal token.

`gq sigillo run <environment>` reads both from GQ Platform `ops` before it
starts the command, with your own Sigillo login, and puts them in the
command's environment. pnpm also gets the packages token as
`npm_config_//npm.pkg.github.com/:_authToken`, so
`gq sigillo run local -- pnpm install` needs no `~/.npmrc` token. Everything
that needs them gets them there: `pnpm cms:composer`, `pnpm db:sync`,
`pnpm ploi:release` and `pnpm release:package` (the Ploi deploy's
`composer_auth`), `pnpm ci:deploy` (into the CI Worker's secrets), package
discovery and `pnpm site:check`. `gq setup` installs a Site whose `.npmrc`
names `npm.pkg.github.com` (a commerce Site) with the packages token in pnpm's
environment, never a file. In CI the Worker holds what `pnpm ci:deploy` gave
it.

**Precedence:** GQ Platform `ops` wins. A Site's own copy (in its Sigillo
environment, or your shell) is used only while GQ Platform `ops` can't be
read or doesn't hold the name, and `gq sigillo run` then warns on stderr,
naming the secret, never its value. So a Site that still holds copies keeps
working while its operators get access.

**Rotating** either one is one change in GQ Platform `ops`: local commands
use the new value at once, and each Site's CI after its next
`pnpm ci:deploy`.

**Access.** You need read access to GQ Platform `ops` on the Site's Sigillo
server. Without it a command that needs a registry login says so: `gq`
names the project and the remedy (ask a GQ Platform admin, then check with
`npx sigillo secrets --project 01M5Z0QYDH1PPN7N3C4A7KZAXJ --env ops`).
`gq doctor` reports it, a name GQ Platform `ops` lacks, and every copy a
Site's own environments still hold, with the command that deletes it:

```sh
gq sigillo secrets staging delete COMPOSER_AUTH
gq sigillo secrets staging delete GITHUB_PACKAGES_TOKEN
gq sigillo secrets local delete COMPOSER_AUTH
```

Never copy either into a Site's Sigillo, `.env` or `~/.config/gq/ops.env`.

## GQ Platform `ops`: the telemetry registry

`gq telemetry` changes `gq-telemetry`'s Site registry through a Cloudflare
Access service token that's the fleet's, not a Site's. The token and the
receiver's origin live once in GQ Platform `ops`:

| Secret                                | What it is                                                                | Read by                                              |
| ------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------- |
| `GQ_TELEMETRY_REGISTRY_URL`           | the registry's HTTPS origin                                               | `gq telemetry`                                       |
| `GQ_TELEMETRY_REGISTRY_CLIENT_ID`     | the Access service token's Client ID                                      | `gq telemetry`                                       |
| `GQ_TELEMETRY_REGISTRY_CLIENT_SECRET` | the Access service token's Client Secret                                  | `gq telemetry`                                       |
| `GQ_TELEMETRY_RECEIVER_URL`           | the receiver's public HTTPS origin (not a secret, kept beside the others) | `gq telemetry ploi`, as the CMS's `GQ_TELEMETRY_URL` |

`gq` reads them per command, with your own Sigillo login, by the same
precedence as the registry credentials above: GQ Platform `ops` wins, and a
Site's own copy is used only while `ops` can't give them, with a warning on
stderr naming them, never their values. The registry's address and its token
are one unit, always taken whole from one source. Never copy them into a
Site. A Site's own Plugin telemetry credential, `GQ_TELEMETRY_PRIVATE_KEY`,
lives in the Site's Sigillo environment for that stage (`staging` or
`production`); its key ID is derived from it. See [Plugin telemetry credential](plugin-telemetry.md).

## GQ Platform `ops`: the security alert webhook

`GQ_SECURITY_DISCORD_WEBHOOK_URL` is the Discord webhook the fleet's security
alerts go to. It lives once in GQ Platform `ops`, read at use like the
registry credentials, and never in a Site, the repository, argv or output.
`gq sigillo run staging -- gq site check --alert` reads it, with your own
Sigillo login, only when a check in its Security area
fails, and posts the failed checks' names and details (names and lengths,
never a secret's value) to the channel, pinging nobody. When it can't be read
or Discord refuses the post, the command says so on stderr, without the URL,
and still exits 1. The CI Worker's daily security check holds the one copy
outside GQ Platform `ops`: `pnpm ci:deploy` reads it there and binds it as a
Worker secret, as it does `COMPOSER_AUTH`
([Scheduled security check](provisioning.md#scheduled-security-check)).
Under `gq sigillo run`, gq never takes the webhook from the command's
environment, only from GQ Platform `ops`. Rotating it is one change in GQ
Platform `ops`, then `pnpm ci:deploy` on every Site.

## A Site's own Composer logins

A registry only one Site installs from, such as Gravity Forms'
`composer.gravity.io`, needs that Site's own login, not the fleet's. The Site
keeps the login's secret parts in its own Sigillo environments and declares
the login in `gq.ops.json` `composer.logins`, by registry host:

```json
{
  "composer": {
    "logins": {
      "composer.gravity.io": {
        "usernameSecret": "GRAVITY_FORMS_LICENSE_KEY",
        "password": "https://cms.example.com"
      }
    }
  }
}
```

Each part is either a literal (`username`, `password`) or the name of a
secret (`usernameSecret`, `passwordSecret`), and at least one part is a
secret, so no credential lives in `gq.ops.json`. The fleet's registry,
`proxy.composer.getquick.io`, and the fleet's credential names can't be
declared.

`gq sigillo run <environment>` reads the fleet's `COMPOSER_AUTH` as above,
then adds each declared login to its `http-basic` from the secrets of the
environment the command runs under, beside the fleet's login. So each
environment that installs from the registry needs the secret: `local` for
`pnpm cms:composer`, and `staging` for `pnpm ploi:release` and
`pnpm ci:deploy`, which gives the CI Worker the merged `COMPOSER_AUTH` for CI
releases. A command whose environment lacks a declared secret still runs,
with a warning on stderr naming the secret, not its value; `gq ploi release`
and `gq ci deploy` refuse to run without every declared login. Values are
never printed or put in argv.

`gq doctor` checks each declared secret by name in every mapped environment:
missing from `staging` fails, missing elsewhere warns. After adding or
rotating one in `staging`, run `pnpm ci:deploy` so CI releases use it. See
[Installing Gravity Forms](forms.md#installing-gravity-forms) for the whole
recipe.

## GETQUICK Registry `prod`: the Google Fonts key

GQ Design imports and updates Google font families on the server with one
GETQUICK Google Fonts Developer API key, restricted to the Web Fonts
Developer API
([gq-design ADR 0006](https://github.com/Quick-Release/gq-design/blob/main/docs/adr/0006-self-hosted-google-fonts.md)).
It is the fleet's, kept once in the GETQUICK Registry Sigillo project
(`01M3AZV1P6VE2QV0Q8QPS3YPHN`), environment `prod`, as
`GETQUICK_GOOGLE_FONTS_API_KEY`, never in a Site's Sigillo project.

Every Site's CMS reads it from its `.env`. `pnpm ploi:fonts` (`gq ploi
fonts`) reads it at use, through the Site's Sigillo CLI and your own login,
and sets that one line of the Ploi site's `.env`; the next CMS release copies
the `.env` into the CMS. It never prints the value or puts it in argv. A
value already in the command's environment wins, so a rotation can be pushed
by someone without access to GETQUICK Registry. Rotating it is one change in
GETQUICK Registry `prod`, then `pnpm ploi:fonts` and a CMS release per Site.
Without the key, GQ Design's import and update are off and nothing else
breaks; `gq site check` warns (`google-fonts-key`).
