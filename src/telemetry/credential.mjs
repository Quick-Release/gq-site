// A Site's Plugin telemetry credential (gq-platform ADR 0016): an Ed25519 key
// pair used for telemetry only, one per Site and stage. The CMS signs its
// daily snapshot with the private key; gq-telemetry's Site registry holds the
// public key (gq-telemetry docs/signing.md).

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";

// The names the credential has in the CMS's .env, where gq-config's collector
// reads it (gq-config#45). The key ID is optional to the collector, which
// sends nothing when it doesn't match the key. The Site's Sigillo environment
// for the stage keeps only the private key: its key ID is always derived from
// it, so the two can never disagree.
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

// gq-telemetry's Site ID pattern (its src/snapshot.ts SITE_ID): lowercase
// letters, digits and hyphens, 1–63 characters, starting and ending with a
// letter or digit. The Site ID is gq.ops.json `project`, which the manifest
// allows to be any name, so it is checked before it reaches a registry path.
const SITE_ID = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

export function telemetrySiteId(project) {
  if (typeof project === "string" && SITE_ID.test(project)) return project;
  throw new Error(
    `gq.ops.json project ${JSON.stringify(project)} isn't a telemetry Site ID: lowercase letters, digits and hyphens, ` +
      "1–63 characters, starting and ending with a letter or digit.",
  );
}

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
    keyId: keyIdOfPublicKey(rawPublic),
  };
}

// The key ID of the key pair a stored private key (the base64 seed) belongs
// to, or null when it isn't a 32-byte seed.
export function keyIdOfPrivateKey(privateKey) {
  const seed = Buffer.from(String(privateKey ?? ""), "base64");
  if (seed.length !== 32 || seed.toString("base64") !== String(privateKey).trim()) return null;
  const key = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  return keyIdOfPublicKey(
    Buffer.from(createPublicKey(key).export({ format: "jwk" }).x, "base64url"),
  );
}

// An Ed25519 PKCS#8 private key is this prefix and the 32-byte seed.
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

function keyIdOfPublicKey(rawPublic) {
  return createHash("sha256").update(rawPublic).digest("hex");
}
