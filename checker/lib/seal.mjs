// Locks what the robot keeps between runs as a GitHub artifact (batch details
// with thumbnails of guests), so in a public repo nobody can read it
// (17 Dec 2026). AES-256-GCM with a key made from the robot's own secret
// (REEL_STUDIO_KEY), so no new secret is needed. Without that secret the file
// is written as before (private repo, tests).
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const keyFrom = (secret) => createHash("sha256").update(`nomadgao-robot-artifact:${secret}`).digest();

export function seal(value, secret = process.env.REEL_STUDIO_KEY) {
  const text = JSON.stringify(value);
  if (!secret) return text;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyFrom(secret), iv);
  const data = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return JSON.stringify({ sealed: 1, iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") });
}

export function unseal(text, secret = process.env.REEL_STUDIO_KEY) {
  const v = JSON.parse(text);
  if (!v || v.sealed !== 1) return v;
  if (!secret) throw new Error("This file is locked and the robot's key is missing.");
  const d = createDecipheriv("aes-256-gcm", keyFrom(secret), Buffer.from(v.iv, "base64"));
  d.setAuthTag(Buffer.from(v.tag, "base64"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(v.data, "base64")), d.final()]).toString("utf8"));
}
