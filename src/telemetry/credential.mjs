// A Site's Plugin telemetry credential (gq-platform ADR 0016): an Ed25519 key
// pair used for telemetry only, one per Site and stage. The CMS signs its
// daily snapshot with the private key; gq-telemetry's Site registry holds the
// public key (gq-telemetry docs/signing.md).

import { createHash, generateKeyPairSync } from "node:crypto";

// The names the credential has in the Site's Sigillo environment for its
// stage and in the CMS's .env, where gq-config's collector reads it
// (gq-config#45). The key ID is optional to the collector, which sends
// nothing when it doesn't match the key.
export const TELEMETRY_PRIVATE_KEY = "GQ_TELEMETRY_PRIVATE_KEY";
export const TELEMETRY_KEY_ID = "GQ_TELEMETRY_KEY_ID";

// The collector's other settings in the CMS's .env: the Site ID (gq.ops.json
// `project`, required: the Site has no other source for it), the receiver's
// origin (the collector adds /v1/snapshots) and the Site's own off switch
// (any truthy value). The stage is WordPress's environment type.
export const TELEMETRY_SITE_ID = "GQ_TELEMETRY_SITE_ID";
export const TELEMETRY_URL = "GQ_TELEMETRY_URL";
export const TELEMETRY_DISABLED = "GQ_TELEMETRY_DISABLED";

// The stages that get a credential. Local and dev never do, so they can never
// send.
export const TELEMETRY_STAGES = Object.freeze(["staging", "production"]);

// A fresh key pair, never one registered before (the registry refuses a key
// twice). `privateKey` is the 32-byte Ed25519 seed and `publicKey` the raw
// 32-byte public key, both in standard base64; `keyId` is the lowercase hex
// SHA-256 of the raw public key.
export function generateCredential() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const rawPublic = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const seed = Buffer.from(privateKey.export({ format: "jwk" }).d, "base64url");
  return {
    privateKey: seed.toString("base64"),
    publicKey: rawPublic.toString("base64"),
    keyId: createHash("sha256").update(rawPublic).digest("hex"),
  };
}
