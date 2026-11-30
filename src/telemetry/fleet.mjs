// The fleet's Plugin telemetry settings, kept once in GQ Platform `ops` beside
// the CI App and the registry logins: gq-telemetry's Site registry address
// and Access service token, and the receiver's public origin. gq reads them
// per command, into memory, through the Site's Sigillo CLI and the operator's
// own login, by the fleet registry credentials' precedence (gq-platform
// ADR 0013, sigillo/registry-credentials.mjs).

import { PLATFORM_LOCATION, PLATFORM_NAME } from "../sigillo/platform.mjs";
import { readPlatformValues } from "../sigillo/registry-credentials.mjs";

// The receiver's public HTTPS origin, which the CMS sends snapshots to.
export const RECEIVER_URL = "GQ_TELEMETRY_RECEIVER_URL";

// `names` → their values, by gq-platform ADR 0013's precedence: GQ Platform
// `ops` wins. A Site's own copy (in its Sigillo environment, or the shell) is
// used only while `ops` can't give the name, with a warning on stderr naming
// it, never its value. Throws naming every one neither has, and why `ops`
// gave none.
export async function readFleetSettings({ context, env, exec, io }, names) {
  const platform = await readPlatformValues({ context, env, exec }, names);
  const settings = {};
  const fallbacks = [];
  for (const name of names) {
    const copy = (context.env?.[name] ?? env[name])?.trim();
    if (platform.values[name]) settings[name] = platform.values[name];
    else if (copy) {
      settings[name] = copy;
      fallbacks.push(name);
    }
  }
  const missing = names.filter((name) => !settings[name]);
  if (missing.length > 0) {
    throw new Error(
      `${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing: gq reads ` +
        `${missing.length === 1 ? "it" : "them"} from ${PLATFORM_LOCATION}, and ${platform.problem}.`,
    );
  }
  if (fallbacks.length > 0) {
    io.err(
      `gq: using this Site's own ${listOf(fallbacks)} instead of the fleet's in ${PLATFORM_NAME}: ` +
        `${platform.problem}. Once gq can read ${fallbacks.length === 1 ? "it" : "them"} there, ` +
        "delete the Site's copy.",
    );
  }
  return settings;
}

function listOf(names) {
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

// The HTTPS origin setting `name` holds; anything with a path is refused, never
// trimmed.
export function httpsOrigin(name, value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  if (url?.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`${name} must be an HTTPS origin, with no path (https://host).`);
  }
  return url.origin;
}
