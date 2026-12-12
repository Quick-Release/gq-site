// gq-telemetry's Site registry (gq-telemetry docs/site-registry.md): which
// Sites and stages may send Plugin telemetry, with their public key and
// status. Each stage's registry is on that stage's host, behind a Cloudflare
// Access application that admits that stage's operator service token, whose
// Client ID and Secret gq sends on every request.
//
// A client is bound to one stage: its host, its token and its records. The
// stage's host and token are the fleet's (fleet.mjs).

import { readRegistryToken, telemetryOrigin } from "./fleet.mjs";

// gq-telemetry docs/site-registry.md's error codes.
const CONTRACT_ERRORS = new Set([
  "invalid_site_id",
  "invalid_stage",
  "invalid_public_key",
  "invalid_status",
  "malformed_request",
  "access_denied",
  "unknown_site",
  "key_already_used",
]);

// A client for one Site's record on one stage: `read`, `registerKey`,
// `revokeKey` and `setStatus`, each resolving to the registry's Site record
// ({ site_id, stage, status, key_id, updated_at }). `read` resolves to null for
// a Site and stage never registered.
export async function connectRegistry({ context, env, exec, fetch }, siteId, stage) {
  const origin = telemetryOrigin(stage);
  const token = await readRegistryToken({ context, env, exec }, stage);
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "CF-Access-Client-Id": token.id,
    "CF-Access-Client-Secret": token.secret,
  };

  // Never follows a redirect: fetch would send the Access headers on to
  // wherever it points. Each path segment is encoded, so no Site ID or stage
  // can reach another Site's route.
  async function request(method, segments, body, { allowUnknown = false } = {}) {
    const path = [stage, ...segments].map(encodeURIComponent).join("/");
    let response;
    try {
      response = await fetch(`${origin}/v1/registry/sites/${encodeURIComponent(siteId)}/${path}`, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Error(
        `The ${stage} telemetry registry couldn't be reached for ${method} ${path} (a network error or a redirect, which gq never follows).`,
      );
    }
    const payload = await response.json().catch(() => ({}));
    if (allowUnknown && response.status === 404 && payload.error === "unknown_site") return null;
    if (!response.ok) {
      // Only the contract's own error codes are shown, never other text.
      const code = CONTRACT_ERRORS.has(payload.error) ? `: ${payload.error}` : "";
      throw new Error(
        `The ${stage} telemetry registry refused ${method} ${path} (${response.status}${code}).`,
      );
    }
    return payload;
  }

  return {
    read: () => request("GET", [], undefined, { allowUnknown: true }),
    registerKey: (publicKey) => request("PUT", ["key"], { public_key: publicKey }),
    revokeKey: () => request("DELETE", ["key"]),
    setStatus: (status) => request("PUT", ["status"], { status }),
  };
}
