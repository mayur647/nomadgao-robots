#!/usr/bin/env node
// The library catalogue (20 Dec 2026): every clip Reel Studio knows, with its
// tags, description and where it was used, copied once a day into a Google
// Sheet in the NomadGao Media Library folder. Mayur asked for it so he can find
// things without Reel Studio. The sheet keeps the same link: the robot finds it
// by name and replaces its contents; it never deletes anything else.
//
//   node catalogue.mjs          make or refresh the sheet
//   node catalogue.mjs --dry    write catalogue.csv here, touch no Drive file
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { googleToken } from "./lib/drive.mjs";
import { findLibrary } from "./lib/library.mjs";
import { log, logError } from "./lib/log.mjs";
import { studio } from "./lib/reelstudio.mjs";

export const SHEET_NAME = "NomadGao Library catalogue";

export const HEADER = [
  "File name",
  "Type",
  "Place",
  "Folder",
  "Date taken",
  "Description",
  "Tags",
  "Quality (1-5)",
  "Faces",
  "Faces OK to use",
  "Drinks",
  "Smoking",
  "Used in",
  "Last used",
  "Added",
  "Tagged on",
  "Open in Drive",
  "Moment of video",
];

const mmss = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;

/** One catalogue row from Reel Studio, as the sheet's cells. */
export function cells(r) {
  const link = r.driveId ? `https://drive.google.com/file/d/${r.driveId}/view` : "";
  const moment =
    r.fromVideo && typeof r.startMs === "number"
      ? `${mmss(r.startMs)}–${mmss(r.endMs ?? r.startMs)} of https://drive.google.com/file/d/${r.fromVideo}/view`
      : "";
  const consent = r.consent === "ok" ? "Yes" : r.consent === "blocked" ? "Blocked" : "Not yet";
  return [
    r.fileName,
    r.type,
    r.place,
    r.folder,
    r.date ?? "",
    r.description,
    (r.tags ?? []).filter((t) => !/^consent-by-/.test(t)).join(", "),
    r.quality ?? "",
    r.faces,
    consent,
    r.alcohol ? "Yes" : "",
    r.smoking ? "Yes" : "",
    r.usedIn,
    r.lastUsed ?? "",
    r.added ?? "",
    r.tagged ?? "",
    link,
    moment,
  ];
}

/**
 * CSV for Google Sheets. Text that Sheets would read as a formula (starting
 * with = + - @) gets a leading apostrophe so it stays text.
 */
export function toCsv(rows) {
  const cell = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

async function allRows(api) {
  const out = [];
  let after = null;
  for (;;) {
    const page = await api.libraryCatalogue(after, 2000);
    if (!page.rows?.length) break;
    out.push(...page.rows);
    after = page.next;
  }
  return out;
}

async function drive(token, url, init = {}) {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = body?.error?.errors?.[0]?.reason ?? "";
    throw new Error(`Drive said ${res.status} ${reason}: ${body?.error?.message ?? "no reason"}`);
  }
  return body;
}

/** Make the sheet, or replace the contents of the one already there (same link). */
async function saveSheet(token, folderId, csv) {
  const q = new URLSearchParams({
    q: `name = '${SHEET_NAME}' and '${folderId}' in parents and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`,
    fields: "files(id,name)",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  });
  const found = await drive(token, `https://www.googleapis.com/drive/v3/files?${q}`);
  const existing = found.files?.[0]?.id;
  if (existing) {
    const r = await drive(token, `https://www.googleapis.com/upload/drive/v3/files/${existing}?uploadType=media&supportsAllDrives=true&fields=id,webViewLink`, {
      method: "PATCH",
      headers: { "Content-Type": "text/csv" },
      body: csv,
    });
    return { id: r.id, link: r.webViewLink, made: false };
  }
  const boundary = "catalogue" + Date.now();
  const meta = { name: SHEET_NAME, parents: [folderId], mimeType: "application/vnd.google-apps.spreadsheet" };
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\nContent-Type: text/csv\r\n\r\n${csv}\r\n--${boundary}--`;
  const r = await drive(token, `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink`, {
    method: "POST",
    headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
    body,
  }).catch((error) => {
    // A robot account has no Drive space of its own, so Google may refuse to
    // let it own a new file. Then Mayur makes the empty sheet once, and the
    // robot only refreshes it from then on.
    if (/storageQuotaExceeded|403/.test(error.message)) {
      log(`Catalogue: Google won't let the robot make the sheet. Make an empty Google Sheet called "${SHEET_NAME}" in the library folder; the robot fills it.`);
    }
    throw error;
  });
  return { id: r.id, link: r.webViewLink, made: true };
}

async function main() {
  const dry = process.argv.includes("--dry");
  const api = studio();
  if (!api) throw new Error("REEL_STUDIO_URL and REEL_STUDIO_KEY are needed.");
  const rows = await allRows(api);
  const csv = toCsv([HEADER, ...rows.map(cells)]);
  log(`Catalogue: ${rows.length} clips, ${Math.round(csv.length / 1024)} KB.`);
  if (dry) {
    await writeFile("catalogue.csv", csv);
    log("Dry run: wrote catalogue.csv.");
    return;
  }
  const token = await googleToken(process.env);
  if (!token) throw new Error("No Google sign-in for the robot.");
  const folderId = await findLibrary(token, process.env);
  const saved = await saveSheet(token, folderId, csv);
  log(saved.made ? `Made the sheet "${SHEET_NAME}".` : `Refreshed the sheet "${SHEET_NAME}" (same link).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    logError(error);
    process.exit(1);
  });
}
