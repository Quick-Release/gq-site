// gq-telemetry's Site registry (gq-telemetry docs/site-registry.md): which
// Sites and stages may send Plugin telemetry, with their public key and
// status. It sits behind a Cloudflare Access application that admits one
// service token, whose Client ID and Secret gq sends on every request.
//
// The registry's address and service token are the fleet's (fleet.mjs).

import { httpsOrigin, readFleetSettings } from "./fleet.mjs";

const REGISTRY_URL = "GQ_TELEMETRY_REGISTRY_URL";
const REGISTRY_CLIENT_ID = "GQ_TELEMETRY_REGISTRY_CLIENT_ID";
const REGISTRY_CLIENT_SECRET = "GQ_TELEMETRY_REGISTRY_CLIENT_SECRET";
const SETTINGS = [REGISTRY_URL, REGISTRY_CLIENT_ID, REGISTRY_CLIENT_SECRET];

// A client for one Site's records: `read`, `registerKey`, `revokeKey` and
// `setStatus`, each for one stage, each resolving to the registry's Site
// record ({ site_id, stage, status, key_id, updated_at }). `read` resolves to
// null for a Site and stage never registered.
export async function connectRegistry({ context, env, exec, fetch, io }, siteId) {
  const settings = await readFleetSettings({ context, env, exec, io }, SETTINGS);
  const origin = httpsOrigin(REGISTRY_URL, settings[REGISTRY_URL]);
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
