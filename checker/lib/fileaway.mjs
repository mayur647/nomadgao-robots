// Files new uploads into the right folders after tagging (Mayur, 14 Dec 2026:
// "If I keep adding new content, it should also reorganize that into the right
// folders after tagging… no deletion, only moving in the right folders").
//
// Only from the upload folders (Mayur, 14 Dec 2026): one per person, "Bipasha
// content", "Saal content", "Mayur content", "Joy content", and "Guest content"
// for what guests shoot (tagged and filed like the rest, but nobody is emailed
// about it; it is only counted). Plus the Inbox ("00 …") and files left loose
// at the top of the library. His own sorted folders are never touched.
// The robot only ever moves a file (new parent folder) or makes a folder; it
// never deletes, trashes or overwrites anything.
const API = "https://www.googleapis.com/drive/v3";

export const UPLOAD_FOLDERS = { "Bipasha content": "bipasha", "Saal content": "saal", "Mayur content": "mayur", "Joy content": "joy", "Guest content": "guest" };
// Any spelling or case of an upload folder: "Joy Content", "Sal content", "Guests content".
const UPLOAD = /^(bipasha|saal|sal|mayur|joy|guests?)\s+content$/i;
const WHO = { sal: "saal", guests: "guest" };
export const REVIEW = "99 For Mayur to review";

const top = (path) => String(path ?? "").split(" / ")[0].trim();

/** Who put a file in the library, from its upload folder ("bipasha"), or null. */
export function uploaderOf(path) {
  const m = UPLOAD.exec(top(path));
  if (!m) return null;
  const who = m[1].toLowerCase();
  return WHO[who] ?? who;
}

/** May the robot move this file? Only from the upload folders, the Inbox, or loose at the top. */
export function mayFileAway(path) {
  if (!path) return true;
  const t = top(path);
  return UPLOAD.test(t) || /^00\b/.test(t);
}

const FOOD = /hotpot|broth|food|kitchen|chef|cook|sushi|drink|beverage|plating|salad|noodle|dip|ingredient|chopping|tofu|bowl|coffee|dumpling|summer-roll|dessert|cake/;
const PEOPLE = /karaoke|event|guest|music|birthday|community|group|friends|party|game|dance|open-mic|microphone|singing|celebrat|meetup|interview|watch|hike|trek|trail|walk|sports|yoga|workout|festival|holi|diwali|christmas/;

const HIMACHAL = /\b(himachal|naggar|manali|kasol|dharamkot|mcleod|snow|snow peaks|deodar|dhauladhar|triund|bir billing)\b/;
const GOA = /\b(goa|anjuna|panjim|vagator|assagao|mapusa|beach|sea|coconut trees|palm trees)\b/;

/**
 * A file in his own place folders that clearly belongs to the other place
 * (14 Dec 2026: Himachal photos in 02 Goa). Strong signs only: in "02 Goa",
 * a Dharamkot label or Himachal words without Goa words; in "01 Dharamkot",
 * a Goa label or Goa words without Himachal words. Everything else in his
 * folders stays put.
 */
export function misplaced(path, look) {
  const t = top(path);
  const words = (look?.tags ?? []).map((x) => String(x).toLowerCase().replace(/-/g, " ")).join(" ");
  const hi = HIMACHAL.test(words);
  const go = GOA.test(words);
  if (/^02\b/.test(t)) return (look?.context === "nomadgao-dharamkot" || hi) && !go;
  if (/^01\b/.test(t)) return (look?.context === "nomadgao-goa" || go) && !hi;
  return false;
}

/**
 * May an already-tagged file be filed again from its saved labels? From the
 * upload folders, the Inbox or the top (the Takeout backfill), and from "99 For
 * Mayur to review" once its labels say it isn't personal, a document, a
 * screenshot or junk any more (he corrected it: 14 Dec 2026, the Serendipity
 * Arts Festival orchestra photos).
 */
export function mayRefile(path, tags, context = null) {
  if (mayFileAway(path)) return true;
  if (misplaced(path, { tags, context })) return true;
  if (!/^99\b/.test(top(path))) return false;
  return !(tags ?? []).some((t) => /^kind-(personal|document|screenshot|junk)$/.test(String(t)));
}

/**
 * Where a tagged file belongs, as a folder path from the library's top
 * ("01 Dharamkot / Food"), or null to leave it where it is (place unknown).
 */
export function destinationFor(look) {
  const tags = (look?.tags ?? []).map((t) => String(t).toLowerCase());
  const has = (t) => tags.includes(t);
  if (has("kind-personal")) return `${REVIEW} / Personal`;
  if (has("kind-document")) return `${REVIEW} / Documents`;
  if (has("kind-screenshot")) return `${REVIEW} / Screenshots`;
  if (has("kind-junk")) return `${REVIEW} / Junk (blurred or accidental)`;
  const all = tags.join(" ");
  const goaWords = /\b(goa|anjuna|panjim|vagator|assagao|mapusa)\b/.test(all.replace(/-/g, " "));
  const words = all.replace(/-/g, " ");
  let place = null;
  if (look?.context === "nomadgao-goa") place = "02 Goa";
  else if (look?.context === "nomadgao-dharamkot") place = "01 Dharamkot";
  else if (look?.context === "hotpot-house") place = goaWords ? "02 Goa" : "01 Dharamkot";
  // Himachal away from the houses (Naggar, Manali…): its own folder.
  if (!place && HIMACHAL.test(words) && !GOA.test(words)) return "03 Other places / Himachal";
  if (!place) return null;
  const kind = FOOD.test(all) ? "Food" : PEOPLE.test(all) ? "People & events" : "Spaces & views";
  return `${place} / ${kind}`;
}

async function driveCall(token, url, init = {}) {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`Drive ${res.status} ${body?.error?.errors?.[0]?.reason ?? body?.error?.message ?? ""}`.trim());
  }
  return res.json();
}

/**
 * The folder at a path under the library (folders: Map path → id, "" = the
 * library), made if missing, but only when make is true. The robot runs in
 * three parts at once; only part 0 makes folders, or each part makes its own
 * copy (14 Dec 2026: two or three of each upload folder). Other parts get
 * null and leave the file where it is until a later run.
 */
export async function folderAt(token, folders, path, make = true) {
  if (folders.has(path)) return folders.get(path);
  if (!make) return null;
  const parts = path.split(" / ");
  const parentPath = parts.slice(0, -1).join(" / ");
  const parent = await folderAt(token, folders, parentPath, make);
  const made = await driveCall(token, `${API}/files?supportsAllDrives=true&fields=id`, {
    method: "POST",
    body: JSON.stringify({ name: parts.at(-1), mimeType: "application/vnd.google-apps.folder", parents: [parent] }),
  });
  folders.set(path, made.id);
  return made.id;
}

/** Moves one file to a new folder: a change of parent only. Never deletes. */
export async function moveFile(token, fileId, fromFolderId, toFolderId) {
  const q = new URLSearchParams({ addParents: toFolderId, removeParents: fromFolderId, supportsAllDrives: "true", fields: "id,parents" });
  return driveCall(token, `${API}/files/${encodeURIComponent(fileId)}?${q}`, { method: "PATCH", body: "{}" });
}

/** Makes the upload folders at the top of the library if missing (an existing "Joy Content" counts as Joy's). */
export async function ensureUploadFolders(token, folders) {
  const tops = [...folders.keys()].filter((p) => p && !p.includes(" / "));
  for (const [name, who] of Object.entries(UPLOAD_FOLDERS)) {
    if (tops.some((t) => uploaderOf(t) === who)) continue;
    await folderAt(token, folders, name);
  }
}
