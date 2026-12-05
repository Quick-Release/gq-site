// The fleet's Plugin telemetry settings, kept once in GQ Platform `ops` beside
// the CI App and the registry logins: gq-telemetry's Site registry address
// and Access service token, and the receiver's public origin. gq reads them
// per command, into memory, through the Site's Sigillo CLI and the operator's
// own login, by the fleet registry credentials' precedence (gq-platform
// ADR 0013, sigillo/registry-credentials.mjs).

import { isPublicSettingName, registerSecret } from "../cli/secret-output.mjs";
import { PLATFORM_LOCATION, PLATFORM_NAME } from "../sigillo/platform.mjs";
import { readPlatformValues } from "../sigillo/registry-credentials.mjs";

// The receiver's public HTTPS origin, which the CMS sends snapshots to.
export const RECEIVER_URL = "GQ_TELEMETRY_RECEIVER_URL";

// `names`, one unit (an address and the token sent to it), → their values,
// by gq-platform ADR 0013's precedence: GQ Platform `ops` wins. A Site's own
// copy (in its Sigillo environment, or the shell) is used only while `ops`
// can't give the whole unit, with a warning on stderr naming it, never its
// values. The unit always comes whole from one source, so the fleet's token is
// never sent to a Site's address. Throws naming the unit when neither has all
// of it, and why `ops` didn't.
export async function readFleetSettings({ context, env, exec, io }, names) {
  const platform = await readPlatformValues({ context, env, exec }, names);
  if (names.every((name) => platform.values[name])) {
    return Object.fromEntries(names.map((name) => [name, platform.values[name]]));
  }
  const copy = Object.fromEntries(
    names.map((name) => [name, (context.env?.[name] ?? env[name])?.trim()]),
  );
  const many = names.length > 1;
  if (!names.every((name) => copy[name])) {
    throw new Error(
      `${names.join(", ")} ${many ? "are" : "is"} missing: gq reads ${many ? "them" : "it"} from ` +
        `${PLATFORM_LOCATION}${many ? ", all together" : ""}, and ${platform.problem}.`,
    );
  }
  for (const [name, value] of Object.entries(copy)) {
    if (!isPublicSettingName(name)) registerSecret(value);
  }
  io.err(
    `gq: using this Site's own ${listOf(names)} instead of the fleet's in ${PLATFORM_NAME}: ` +
      `${platform.problem}. Once gq can read ${many ? "them" : "it"} there, delete the Site's copy.`,
  );
  return copy;
}

function listOf(names) {
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

// The HTTPS origin setting `name` holds; anything with credentials or a path is
// refused, never trimmed.
export function httpsOrigin(name, value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  if (
    url?.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(`${name} must be an HTTPS origin, with no path or credentials (https://host).`);
  }
  return url.origin;
}
