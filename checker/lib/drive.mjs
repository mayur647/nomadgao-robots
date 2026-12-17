// Google Drive, read only, as the robot's own Google service account (a
// "robot account" Mayur makes; he shares the upload folders with it as a
// viewer). It never moves, renames or deletes anything.
//
// On GitHub there is no key file: the workflow signs in to Google as the robot
// account with GitHub's own short-lived identity (Workload Identity
// Federation) and passes a one-hour, read-only Drive token as
// GOOGLE_ACCESS_TOKEN. GOOGLE_SERVICE_ACCOUNT_JSON (a key file) still works
// for running the robot by hand.
import { createSign } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const API = "https://www.googleapis.com/drive/v3";
const SCOPE = "https://www.googleapis.com/auth/drive.readonly";

const b64url = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

/** A signed JWT asking Google for a read-only Drive token. */
export function serviceJwt(account, now = Math.floor(Date.now() / 1000)) {
  const head = b64url({ alg: "RS256", typ: "JWT" });
  const claims = b64url({
    iss: account.client_email,
    scope: SCOPE,
    aud: account.token_uri || "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  });
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${claims}`);
  return `${head}.${claims}.${signer.sign(account.private_key, "base64url")}`;
}

export async function driveToken(accountJson) {
  const account = typeof accountJson === "string" ? JSON.parse(accountJson) : accountJson;
  if (!account?.client_email || !account?.private_key) throw new Error("The Google robot account's key is missing or incomplete.");
  const res = await fetch(account.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: serviceJwt(account) }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new Error(`Google refused the robot account (${res.status}).`);
  return body.access_token;
}

/**
 * A read-only Drive token from whichever sign-in is set, or null if none is.
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<string | null>}
 */
export async function googleToken(env) {
  if (env.GOOGLE_ACCESS_TOKEN) return env.GOOGLE_ACCESS_TOKEN;
  if (env.GOOGLE_SERVICE_ACCOUNT_JSON) return driveToken(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  return null;
}

const FIELDS =
  "nextPageToken,files(id,name,mimeType,size,createdTime,modifiedTime,owners(emailAddress,displayName),lastModifyingUser(emailAddress,displayName),videoMediaMetadata,thumbnailLink)";

/** Is this a file the robot should look at (a video or a photo)? */
export const isMedia = (f) => /^(video|image)\//.test(f?.mimeType ?? "");

/**
 * Every photo and video in a folder and the folders inside it (up to 3 levels
 * deep), created after `since` (an ISO time).
 */
export async function listMedia(token, folderId, since, depth = 0) {
  const out = [];
  let pageToken;
  do {
    const q = `'${folderId}' in parents and trashed = false and (mimeType = 'application/vnd.google-apps.folder' or createdTime > '${since}')`;
    const url = new URL(`${API}/files`);
    url.search = new URLSearchParams({
      q,
      fields: FIELDS,
      pageSize: "200",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
      ...(pageToken ? { pageToken } : {}),
    }).toString();
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Drive would not list folder ${folderId} (${res.status}). Is it shared with the robot account?`);
    const body = await res.json();
    for (const f of body.files ?? []) {
      if (f.mimeType === "application/vnd.google-apps.folder") {
        if (depth < 3) out.push(...(await listMedia(token, f.id, since, depth + 1)).map((x) => ({ ...x, folderId: x.folderId ?? folderId })));
      } else if (isMedia(f) && f.createdTime > since) {
        out.push({ ...f, folderId });
      }
    }
    pageToken = body.nextPageToken;
  } while (pageToken);
  return out;
}

/** Who uploaded a file: the last person to change it, else its owner (lower-case email). */
export function uploaderEmail(file) {
  return (file?.lastModifyingUser?.emailAddress ?? file?.owners?.[0]?.emailAddress ?? "").toLowerCase() || null;
}

/** Saves a file to disk. Refuses files bigger than maxBytes. */
export async function download(token, file, path, maxBytes = 1.5e9) {
  if (Number(file.size ?? 0) > maxBytes) throw new Error(`${file.name} is too big to check (${Math.round(Number(file.size) / 1e6)} MB).`);
  const res = await fetch(`${API}/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok || !res.body) throw new Error(`Drive would not hand over ${file.name} (${res.status}).`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(path));
  return path;
}
