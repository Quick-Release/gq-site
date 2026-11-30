// gq-telemetry's Site registry (gq-telemetry docs/site-registry.md): which
// Sites and stages may send Plugin telemetry, with their public key and
// status. It sits behind a Cloudflare Access application that admits one
// service token, whose Client ID and Secret gq sends on every request.
//
// The registry's address and service token are the fleet's, kept once in GQ
// Platform `ops` beside the CI App and the registry logins. gq reads them per
// command, into memory, through the Site's Sigillo CLI and the operator's own
// login; values already in the command's environment win.

import { PLATFORM_LOCATION, PLATFORM_SIGILLO, platformSecrets } from "../sigillo/platform.mjs";

export const REGISTRY_URL = "GQ_TELEMETRY_REGISTRY_URL";
export const REGISTRY_CLIENT_ID = "GQ_TELEMETRY_REGISTRY_CLIENT_ID";
export const REGISTRY_CLIENT_SECRET = "GQ_TELEMETRY_REGISTRY_CLIENT_SECRET";
const SETTINGS = [REGISTRY_URL, REGISTRY_CLIENT_ID, REGISTRY_CLIENT_SECRET];

// A client for one Site's records: `read`, `registerKey`, `revokeKey` and
// `setStatus`, each for one stage, each resolving to the registry's Site
// record ({ site_id, stage, status, key_id, updated_at }). `read` resolves to
// null for a Site and stage never registered.
export async function connectRegistry({ context, env, exec, fetch }, siteId) {
  const settings = await readSettings({ context, env, exec });
  const origin = registryOrigin(settings[REGISTRY_URL]);
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "CF-Access-Client-Id": settings[REGISTRY_CLIENT_ID],
    "CF-Access-Client-Secret": settings[REGISTRY_CLIENT_SECRET],
  };

  async function request(method, path, body, { allowUnknown = false } = {}) {
    const response = await fetch(`${origin}/v1/registry/sites/${siteId}/${path}`, {
      method,
      signal: AbortSignal.timeout(30_000),
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (allowUnknown && response.status === 404 && payload.error === "unknown_site") return null;
    if (!response.ok) {
      const code = typeof payload.error === "string" ? `: ${payload.error}` : "";
      throw new Error(
        `The telemetry registry refused ${method} ${path} (${response.status}${code}).`,
      );
    }
    return payload;
  }

  return {
    read: (stage) => request("GET", stage, undefined, { allowUnknown: true }),
    registerKey: (stage, publicKey) => request("PUT", `${stage}/key`, { public_key: publicKey }),
    revokeKey: (stage) => request("DELETE", `${stage}/key`),
    setStatus: (stage, status) => request("PUT", `${stage}/status`, { status }),
  };
}

async function readSettings({ context, env, exec }) {
  const given = (name) => (context.env?.[name] ?? env[name])?.trim();
  const settings = Object.fromEntries(SETTINGS.map((name) => [name, given(name)]));
  const missing = SETTINGS.filter((name) => !settings[name]);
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
  const unread = SETTINGS.filter((name) => !settings[name]);
  if (unread.length > 0) {
    // Never repeats Sigillo's stderr (untrusted output).
    throw new Error(
      `${unread.join(", ")} couldn't be read from ${PLATFORM_LOCATION}: check your Sigillo login can read it ` +
        `(npx sigillo secrets --project ${PLATFORM_SIGILLO.projectId} --env ${PLATFORM_SIGILLO.environment}).`,
    );
  }
  return settings;
}

function registryOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  if (url?.protocol !== "https:") throw new Error(`${REGISTRY_URL} must be an HTTPS URL.`);
  return url.origin;
}
