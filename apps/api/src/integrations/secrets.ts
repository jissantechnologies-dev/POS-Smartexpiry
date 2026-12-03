import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { API_KEY_PREFIX_LEN } from "@smartexpiry/shared";

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** Random base62 text (no modulo bias: bytes ≥ 248 are skipped). */
function base62(n: number): string {
  let out = "";
  while (out.length < n) {
    for (const b of randomBytes(n * 2)) {
      if (b < 248 && out.length < n) out += B62[b % 62];
    }
  }
  return out;
}

export const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

/** A new connection's credentials. The key identifies the POS; the secret signs its requests and our webhooks. */
export function newCredentials() {
  const apiKey = `sk_live_${base62(32)}`;
  const secret = `whsec_${base62(40)}`;
  return { apiKey, secret, keyPrefix: apiKey.slice(0, API_KEY_PREFIX_LEN), apiKeyHash: sha256(apiKey) };
}

/**
 * Signing secrets at rest: AES-256-GCM with a key derived from the server secret. The database
 * alone doesn't reveal them. Changing JWT_SECRET means re-issuing every connection's secret.
 */
export class SecretBox {
  private readonly key: Buffer;
  constructor(serverSecret: Uint8Array) {
    this.key = Buffer.from(hkdfSync("sha256", Buffer.from(serverSecret), "smartexpiry", "integration-secrets-v1", 32));
  }
  seal(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return `v1.${iv.toString("base64url")}.${body.toString("base64url")}.${c.getAuthTag().toString("base64url")}`;
  }
  /** Seeded demo connections have no secret until someone rotates the key. */
  static readonly UNSET = "unset";
  static isUnset(sealed: string) { return sealed === SecretBox.UNSET; }

  open(sealed: string): string {
    if (SecretBox.isUnset(sealed)) throw new Error("This connection has no signing secret yet. Rotate its key to issue one.");
    const [v, iv, body, tag] = sealed.split(".");
    if (v !== "v1" || !iv || !body || !tag) throw new Error("Unreadable sealed secret");
    const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
  }
}

/**
 * The signature both directions use: HMAC-SHA256 over "<unix seconds>.<raw body>", sent as
 * "sha256=<hex>". Binding the timestamp stops an old request being replayed with a new time.
 */
export function signature(secret: string, timestamp: string, body: string | Buffer): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex")}`;
}

export function signatureMatches(secret: string, timestamp: string, body: string | Buffer, given: string): boolean {
  const want = Buffer.from(signature(secret, timestamp, body));
  const got = Buffer.from(given.trim());
  return got.length === want.length && timingSafeEqual(got, want);
}
