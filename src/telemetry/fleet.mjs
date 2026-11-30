// The fleet's Plugin telemetry settings, kept once in GQ Platform `ops` beside
// the CI App and the registry logins: gq-telemetry's Site registry address
// and Access service token, and the receiver's public origin. gq reads them
// per command, into memory, through the Site's Sigillo CLI and the operator's
// own login; values already in the command's environment win.

import { PLATFORM_LOCATION, PLATFORM_SIGILLO, platformSecrets } from "../sigillo/platform.mjs";

// The receiver's public HTTPS origin, which the CMS sends snapshots to.
export const RECEIVER_URL = "GQ_TELEMETRY_RECEIVER_URL";

// `names` → their values, each from the command's environment or GQ Platform
// `ops`. Throws naming every one neither has.
export async function readFleetSettings({ context, env, exec }, names) {
  const given = (name) => (context.env?.[name] ?? env[name])?.trim();
  const settings = Object.fromEntries(names.map((name) => [name, given(name)]));
  const missing = names.filter((name) => !settings[name]);
  if (missing.length === 0) return settings;

  let platform;
  try {
    platform = await platformSecrets({ context, env, exec });
  } catch {
    platform = null;
  }
  for (const name of missing) {
    try {
      settings[name] = platform ? await platform.get(name) : "";
    } catch {
      settings[name] = "";
    }
  }
  const unread = names.filter((name) => !settings[name]);
  if (unread.length > 0) {
    // Never repeats Sigillo's stderr (untrusted output).
    throw new Error(
      `${unread.join(", ")} couldn't be read from ${PLATFORM_LOCATION}: check your Sigillo login can read it ` +
        `(npx sigillo secrets --project ${PLATFORM_SIGILLO.projectId} --env ${PLATFORM_SIGILLO.environment}).`,
    );
  }
  return settings;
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
