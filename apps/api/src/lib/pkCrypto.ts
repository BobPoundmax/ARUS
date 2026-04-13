import crypto from "node:crypto";

const IV_LEN = 12;
const TAG_LEN = 16;

function keyFromEnv(envKey: string): Buffer {
  return crypto.createHash("sha256").update(envKey, "utf8").digest();
}

export function encryptPrivateKey(plaintext: string, envKey: string): string {
  const key = keyFromEnv(envKey);
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64url");
}

export function decryptPrivateKey(payload: string, envKey: string): string {
  const buf = Buffer.from(payload, "base64url");
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const data = buf.subarray(IV_LEN + TAG_LEN);
  const key = keyFromEnv(envKey);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}
