#!/usr/bin/env node
// The library catalogue (20 Dec 2026): every clip Reel Studio knows, with its
// tags, description and where it was used, copied once a day into the tab
// "Library catalogue" of Mayur's sheet (the same sheet as his missing-shots
// list, 21 Dec 2026). He asked for it so he can find things without Reel
// Studio. Same sheet and link every day; only that one tab is rewritten.
//
//   node catalogue.mjs          make or refresh the sheet
//   node catalogue.mjs --dry    write catalogue.csv here, touch no Drive file
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { googleToken } from "./lib/drive.mjs";
import { log, logError } from "./lib/log.mjs";
import { studio } from "./lib/reelstudio.mjs";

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

// The sheet Mayur keeps in his Drive (21 Dec 2026: one sheet, two tabs). The
// tab "Missing shots" belongs to the daily shot check; the robot only ever
// writes the tab "Library catalogue". The sheet is shared with the robot
// account as an Editor; its id is not a secret (the sheet itself is private).
export const SHEET_ID = process.env.CATALOGUE_SHEET_ID || "1sg4YmiDvEK74nE64Udbg-aXw_l-qFmsrFyOHLwhgGqk";
export const TAB = "Library catalogue";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";

/** Rows of cells as the Sheets API wants them: plain text and numbers, nothing read as a formula. */
export function sheetValues(rows) {
  return rows.map((r) => r.map((v) => (typeof v === "number" ? v : String(v ?? ""))));
}

/**
 * Replace the "Library catalogue" tab with the whole library, in pieces of
 * 4,000 rows. Makes the tab the first time. Never touches any other tab.
 */
async function writeTab(token, values) {
  const meta = await drive(token, `${SHEETS}/${SHEET_ID}?fields=sheets.properties`).catch((error) => {
    if (/\b(403|404)\b/.test(error.message)) {
      log("Catalogue: Google won't let the robot open the sheet. Share it with the robot account as an Editor.");
    }
    throw error;
  });
  let tab = meta.sheets?.find((t) => t.properties?.title === TAB)?.properties;
  const rowsNeeded = values.length + 500;
  const cols = values[0].length;
  if (!tab) {
    const r = await drive(token, `${SHEETS}/${SHEET_ID}:batchUpdate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requests: [{ addSheet: { properties: { title: TAB, gridProperties: { rowCount: rowsNeeded, columnCount: cols, frozenRowCount: 1 } } } }] }),
    });
    tab = r.replies[0].addSheet.properties;
  } else if ((tab.gridProperties?.rowCount ?? 0) < rowsNeeded) {
    await drive(token, `${SHEETS}/${SHEET_ID}:batchUpdate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requests: [{ updateSheetProperties: { properties: { sheetId: tab.sheetId, gridProperties: { rowCount: rowsNeeded } }, fields: "gridProperties.rowCount" } }] }),
    });
  }
  const range = (from, to) => encodeURIComponent(`'${TAB}'!A${from}:${String.fromCharCode(64 + cols)}${to}`);
  await drive(token, `${SHEETS}/${SHEET_ID}/values/${encodeURIComponent(`'${TAB}'`)}:clear`, { method: "POST" });
  for (let i = 0; i < values.length; i += 4000) {
    const part = values.slice(i, i + 4000);
    await drive(token, `${SHEETS}/${SHEET_ID}/values/${range(i + 1, i + part.length)}?valueInputOption=RAW`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values: part }),
    });
  }
  return tab.sheetId;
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
  await writeTab(token, sheetValues([HEADER, ...rows.map(cells)]));
  log(`Refreshed the sheet tab "${TAB}" (same link).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    logError(error);
    process.exit(1);
  });
}
