// The media library: every photo and video in the "NomadGao Media Library"
// Drive folder (shared with the robot as an Editor; it moves, never deletes).
// The robot lists it, takes a few stills from each file that needs a look,
// and asks Claude what is in them, for picking clips and for the clip rules:
// smoking (never in a reel), drinking, faces and children.
// Read only: nothing in Drive is ever moved, renamed or changed.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { isMedia } from "./drive.mjs";
import { DEFAULT_PLACES, mapForPrompt } from "./keywords.mjs";

const run = promisify(execFile);
const API = "https://www.googleapis.com/drive/v3";
export const LIBRARY_NAME = "NomadGao Media Library";
const FIELDS = "nextPageToken,files(id,name,mimeType,size,createdTime,imageMediaMetadata(time,location),videoMediaMetadata(durationMillis),thumbnailLink)";

async function drive(token, params) {
  const url = new URL(`${API}/files`);
  url.search = new URLSearchParams({ supportsAllDrives: "true", includeItemsFromAllDrives: "true", pageSize: "500", ...params }).toString();
  // Google sometimes answers 500/503 or 429 for a moment (17 Dec 2026: one
  // part of a run stopped on "HTTP 500"). Wait and ask again, up to 4 times.
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    if (res?.ok) return res.json();
    const passing = !res || res.status === 429 || res.status >= 500;
    if (!passing || attempt >= 4) throw new Error(`Drive said ${res?.status ?? "nothing (fetch failed)"} while reading the library.`);
    await new Promise((r) => setTimeout(r, 3000 * 2 ** attempt));
  }
}

/** The library folder's id: LIBRARY_FOLDER_ID if set, else the shared folder by its name. */
export async function findLibrary(token, env = process.env) {
  if (env.LIBRARY_FOLDER_ID) return env.LIBRARY_FOLDER_ID;
  const q = `name = '${LIBRARY_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const { files = [] } = await drive(token, { q, fields: "files(id,name,owners(emailAddress))" });
  if (files.length === 0) {
    throw new Error(`The robot can't see a folder called "${LIBRARY_NAME}". Share it with the robot account as an Editor (it moves new uploads into folders; it never deletes).`);
  }
  return files[0].id;
}

/** Every folder seen while listing: path ("01 Dharamkot / Food") → Drive id; "" is the library itself. */
export const FOLDERS = new Map();

/** Every photo and video in the library, with its folder path ("Goa / Vila Nova 2023"), up to 8 levels deep. */
export async function listLibrary(token, folderId, path = "", depth = 0) {
  if (depth === 0) FOLDERS.set("", folderId);
  const out = [];
  let pageToken;
  do {
    const body = await drive(token, {
      q: `'${folderId}' in parents and trashed = false`,
      fields: FIELDS,
      ...(pageToken ? { pageToken } : {}),
    });
    for (const f of body.files ?? []) {
      if (f.mimeType === "application/vnd.google-apps.folder") {
        const sub = path ? `${path} / ${f.name}` : f.name;
        FOLDERS.set(sub, f.id);
        if (depth < 8) out.push(...(await listLibrary(token, f.id, sub, depth + 1)));
      } else if (isMedia(f)) {
        out.push({ ...f, path: path || null, parentId: folderId });
      }
    }
    pageToken = body.nextPageToken;
  } while (pageToken);
  return out;
}

/** The day a file was filmed: the photo's own time, else a date in its name (IMG_20240428_…), else null. */
export function filmedOn(file) {
  const t = file.imageMediaMetadata?.time;
  const fromMeta = typeof t === "string" ? t.match(/^(\d{4})[:-](\d{2})[:-](\d{2})/) : null;
  const fromName = String(file.name ?? "").match(/(20\d{2})[-_]?([01]\d)[-_]?([0-3]\d)/);
  const m = fromMeta ?? fromName;
  if (!m) return null;
  const [, y, mo, d] = m;
  const day = `${y}-${mo}-${d}`;
  return Number(mo) >= 1 && Number(mo) <= 12 && Number(d) >= 1 && Number(d) <= 31 ? day : null;
}

/**
 * A few stills spread over the file, and a 640-pixel preview, straight from
 * Drive: ffmpeg reads just the parts it needs, so big files are not
 * downloaded whole when Drive allows it.
 */
/**
 * Drive's own preview of a photo, as a still for Claude and a thumbnail
 * (Mayur, 14 Dec 2026: tag photos while Drive refuses downloads). Previews
 * come from Drive's preview server, not a download of the file. Returns
 * { stills, thumb, refused } like stillsOf; refused says why when there is none.
 */
export function previewUrl(link, px = 768) {
  if (!link) return null;
  return /=s\d+(-[a-z0-9-]+)?$/i.test(link) ? link.replace(/=s\d+(-[a-z0-9-]+)?$/i, `=s${px}`) : `${link}=s${px}`;
}

export async function previewOf(token, file) {
  const url = previewUrl(file.thumbnailLink);
  if (!url) return { stills: [], thumb: null, refused: "no preview" };
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) return { stills: [], thumb: null, refused: `preview ${r.status}` };
  const buf = Buffer.from(await r.arrayBuffer());
  const dir = await mkdtemp(join(tmpdir(), "pre-"));
  try {
    await writeFile(join(dir, "p.img"), buf);
    // Claude gets 768 px (one picture, like ~2 of the 512 px video stills);
    // the thumbnail is 640 px, made here, not fetched again.
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", join(dir, "p.img"), "-frames:v", "1", "-vf", "scale=768:768:force_original_aspect_ratio=decrease", "-q:v", "5", join(dir, "s.jpg")], { timeout: 60_000 });
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", join(dir, "s.jpg"), "-vf", "scale=640:640:force_original_aspect_ratio=decrease", "-q:v", "6", join(dir, "t.jpg")], { timeout: 60_000 });
    const still = await readFile(join(dir, "s.jpg"));
    const thumb = await readFile(join(dir, "t.jpg"));
    return { stills: [still], thumb: thumb.length <= 190_000 ? thumb : null, refused: null };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function stillsOf(token, file, count = 4) {
  const dir = await mkdtemp(join(tmpdir(), "lib-"));
  const src = `${API}/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`;
  const auth = ["-headers", `Authorization: Bearer ${token}\r\n`];
  const isVideo = file.mimeType.startsWith("video/");
  const seconds = Number(file.videoMediaMetadata?.durationMillis ?? 0) / 1000;
  const grab = async (at, out, scale, q) => {
    const seek = isVideo ? ["-ss", at.toFixed(2)] : [];
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...seek, ...auth, "-i", src, "-frames:v", "1", "-vf", scale, "-q:v", q, out], {
      timeout: 180_000,
    });
    return readFile(out);
  };
  // Shrinks a still already on disk: no download (Google Drive limits how
  // much the robot may download a day; 14 Dec 2026).
  const shrink = async (from, out) => {
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", from, "-vf", "scale=512:512:force_original_aspect_ratio=decrease", "-q:v", "5", out], { timeout: 60_000 });
    return readFile(out);
  };
  try {
    const stills = [];
    let thumb = null;
    const n = isVideo ? count : 1;
    // The thumbnail comes from one of the stills (the second of four, near the
    // middle) instead of a fifth download. Claude still gets 512 px stills, so
    // the Claude cost is the same.
    const thumbAt = isVideo ? Math.min(1, n - 1) : 0;
    for (let i = 0; i < n; i++) {
      const at = isVideo && seconds > 0 ? ((i + 0.5) / n) * seconds : 0;
      if (i === thumbAt) {
        const big = join(dir, `b${i}.jpg`);
        const bigBuf = await grab(at, big, "scale=640:640:force_original_aspect_ratio=decrease", "6").catch(() => null);
        if (!bigBuf) continue;
        thumb = bigBuf.length <= 190_000 ? bigBuf : null;
        const buf = await shrink(big, join(dir, `s${i}.jpg`)).catch(() => null);
        if (buf) stills.push(buf);
        continue;
      }
      const buf = await grab(at, join(dir, `s${i}.jpg`), "scale=512:512:force_original_aspect_ratio=decrease", "5").catch(() => null);
      if (buf) stills.push(buf);
    }
    return { stills, thumb };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Why Drive won't hand over a file, in its own words (e.g. "403
 * downloadQuotaExceeded"), or null when it will. ffmpeg only says "403".
 */
export async function driveRefusal(token, file) {
  const src = `${API}/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`;
  try {
    const r = await fetch(src, { headers: { Authorization: `Bearer ${token}`, Range: "bytes=0-0" } });
    if (r.ok) return null;
    const body = await r.json().catch(() => ({}));
    const reason = body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? "";
    return `${r.status} ${reason}`.trim();
  } catch (error) {
    return `no answer (${error.message})`;
  }
}

/** The brands and houses the robot knows, by slug (from Settings, or the fallback). */
export const contextsOf = (places) => places.map((p) => p.slug);
export const CONTEXTS = contextsOf(DEFAULT_PLACES);

/** The answer Claude must give about one library file. */
/**
 * What sort of file it is (Mayur, 13 Dec 2026: "a lot of personal pictures are
 * also there"). Anything not "business" is kept out of reels and sorted into a
 * review folder for him: personal, documents, screenshots, junk.
 */
export const KINDS = ["business", "personal", "document", "screenshot", "junk"];

/** The answer Claude must give, with the places as they are in Settings. */
export function librarySchema(places = DEFAULT_PLACES) {
  return {
  type: "object",
  additionalProperties: false,
  required: ["description", "tags", "faces", "child", "smoking", "alcohol", "context", "kind", "quality"],
  properties: {
    description: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    faces: { type: ["string", "null"] },
    child: { type: "boolean" },
    smoking: { type: "boolean" },
    alcohol: { type: "boolean" },
    // A list of places or null, written as anyOf: Claude's JSON format refuses
    // an enum on a ["string", "null"] type (batch error, 14 Dec 2026).
    context: { anyOf: [{ type: "string", enum: contextsOf(places) }, { type: "null" }] },
    kind: { type: "string", enum: KINDS },
    quality: { type: "integer", enum: [1, 2, 3, 4, 5] },
  },
  };
}
export const LIBRARY_SCHEMA = librarySchema();

/**
 * Claude's instructions, built from the brands and houses in Settings: each
 * place's description and its own words, then the shared map (13 Dec 2026).
 */
export function librarySystem(places = DEFAULT_PLACES) {
  const brands = places.filter((p) => p.kind === "brand");
  const placeLines = places
    .map((p) => `- "${p.slug}": ${p.name}${p.area ? ` (${p.area})` : ""}${p.parent ? `, a house of ${p.parent}` : ""}. ${p.about ?? ""}${p.words?.length ? `\n  Its own words: ${p.words.join(", ")}` : ""}`)
    .join("\n");
  return `You catalogue the photo and video library of ${brands.length === 1 ? "a small business" : `${brands.length} small businesses`} in India, so the right clips can be found for Instagram Reels later. The brands and their places:
${placeLines}

You see a few still frames of one file, its name and the folders it sits in. Be literal and careful: say only what you can see.

Answer:
- description: one plain sentence a person searching for clips would use, e.g. "Close-up of chilli oil poured into a bubbling red broth, steam rising, evening light."
- tags: 10 to 20 lowercase words, from the keyword map below wherever one fits, and from the place's own words when you can tell where it is: place, nearby, landscape, sky, getting around, culture, outdoors, stay, food, kitchen, event or festival, work, people, content type, shot, mood. Add a content type when the clip shows one (someone showing how to do something is "how-to"; a nearby cafe, shop or studio is "nearby-cafe", "things-to-do" and so on). Tag everything a reel maker might search for: who is in it (couple, friends, group, family-with-kids), what happens, where, when, and what it shows around it. At the Hotpot House, tag the pot itself "hotpot-dish". Any party also gets "party" (with its kind when you can tell: "birthday-party", "pool-party" and so on); so does anything that clearly is one (people dancing or celebrating together at night, a DJ, a crowd with drinks or music), even when "celebratory" or "festive" fits too. Any birthday gets "birthday": a birthday cake, candles, cake cutting, people singing happy birthday, birthday decorations or balloons, and every birthday party (which also gets "birthday-party" and "party"). Anyone playing or watching a sport gets "sports" with the sport itself ("cricket", "football", "volleyball", "badminton", "table-tennis", "frisbee", "futsal", "swimming", "surfing", "cycling", "run", "workout"); guests watching a match together on a screen also get "watch-party". Add a word that is not on the map only when nothing on it fits (at most 3, lowercase, hyphens for spaces). Words starting "old-" in a place's own words mark things that no longer exist (use them when you see that thing); "closed-property" is for any property that has closed (Secret Garden Goa, Lonavala).
- faces: null if no person's face can be recognised; otherwise a few words on who can be seen, e.g. "two guests, faces clear" or "one person, back to camera". Never guess names.
- child: true if any child (under about 16) can be seen.
- smoking: true if anyone is smoking or holding a cigarette, joint, cigar, vape or hookah, or if smoke clearly comes from one. Cooking steam is not smoke. When unsure, true.
- alcohol: true if beer, wine, spirits, cocktails, bottles of them, a bar counter with drinks, or a drinking game can be seen. Tea, coffee, juice, water and soft drinks are not alcohol. When unsure, true.
- context: which brand or house the file belongs to (one of the quoted names above). What you see beats the folder name when it clearly shows the place (Mayur, 14 Dec 2026: Himachal photos sit in his Goa folder):
  - Himachal (the Dharamkot house and the Hotpot House are there): snow-capped peaks, high mountains, pine or deodar forests, prayer flags, Tibetan monks, temples or script, slate roofs, the Dhauladhar range. People in warm layers, long pants, jackets and closed shoes are a hint (never enough on its own).
  - Goa: palm and coconut trees, beaches and sea, Portuguese-style houses, red laterite stone, paddy with low green hills and no snow. People in shorts, light cotton and slippers are a hint (never enough on its own).
  Goa has hills but never snow-capped or high mountains. A Himachal file not at the Dharamkot house or the Hotpot House (a trip to Naggar, Manali or Kasol) gets "nomadgao" or null, with the tag "himachal" and the place's name when you can tell. Otherwise use the folders, then what you see; a brand when its house is unclear; null if you can't tell.
- kind: "business" if it could belong in the brands' social media (the stays, the restaurant, food, guests, events, the places around them, travel and workation content); "personal" if it is family or private life with nothing of the businesses in it (family at home, relatives, private trips, selfies, the founder's children); "document" for a photo of a paper, ID, bill, receipt, menu draft, whiteboard or a page of text; "screenshot" for a phone or computer screen capture; "junk" for an accidental shot (pocket, black or blurred frame, floor, finger over the lens). When unsure between business and personal, "personal".
- quality: how good it looks as a shot for a reel, 1 to 5 (Mayur, 18 Dec 2026: the reel maker picks 5s first). Judge only the picture, not whether it fits a brand.
  5: sharp, well lit, steady, a clear subject, a real moment (people laughing, food being served, a view at its best), works cropped to a tall 9:16 frame, nothing to cut away.
  4: good and usable, one small flaw (a bit dark, a slightly busy frame, the subject a little off-centre).
  3: usable but ordinary (flat light, nothing much happening, an average snapshot).
  2: weak: soft focus, very dark or blown out, shaky, awkward crop, the subject hard to see.
  1: not usable: blurred, black, pocket or floor shot, finger over the lens, an accident.
  Documents, screenshots and junk are 1 or 2. Most good phone footage is 3 or 4; keep 5 for shots that stand out.

The keyword map (group: words):
${mapForPrompt()}`;
}
export const LIBRARY_SYSTEM = librarySystem();

export function libraryPrompt(file) {
  return `File: ${file.name}\nFolders: ${file.path ?? "(top of the library)"}\nType: ${file.mimeType.startsWith("video/") ? "video" : "photo"}\n\nDescribe it as asked.`;
}

/** Claude's answer, checked; null if it can't be used. */
const SPORTS = /^(cricket|football|volleyball|badminton|table-tennis|frisbee|futsal|swimming|surfing|cycling|run|running|workout|gym|basketball|tennis|watch-party)([- ](match|game))?$/;

export function parseLibraryLook(text, contexts = CONTEXTS) {
  let raw;
  try {
    raw = JSON.parse(String(text).replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || typeof raw.description !== "string" || !raw.description.trim()) return null;
  if (typeof raw.smoking !== "boolean" || typeof raw.alcohol !== "boolean") return null;
  const tags = Array.isArray(raw.tags) ? raw.tags.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim().toLowerCase()) : [];
  let faces = typeof raw.faces === "string" && raw.faces.trim() ? raw.faces.trim() : null;
  // Not business: say so first, so the tag survives the cut to 15.
  const kind = KINDS.includes(raw.kind) ? raw.kind : null;
  if (kind && kind !== "business") tags.unshift(`kind-${kind}`);
  // Every kind of party is also a "party" (Mayur, 14 Dec 2026).
  if (!tags.includes("party") && tags.some((t) => /(^|[- ])party$/.test(t))) tags.push("party");
  // …every sport is "sports" (Mayur, 14 Dec 2026: "Sports?")…
  if (!tags.includes("sports") && tags.some((t) => SPORTS.test(t))) tags.push("sports");
  // …and every birthday party or cake cutting is a "birthday".
  if (!tags.includes("birthday") && tags.some((t) => /^(birthday-party|cake[- ]cutting)$/.test(t))) tags.push("birthday");
  if (raw.child === true) {
    tags.push("child");
    faces = faces ? `${faces}; a child` : "a child";
  }
  return {
    description: raw.description.trim(),
    tags: [...new Set(tags)].slice(0, 22),
    faces,
    smoking: raw.smoking,
    alcohol: raw.alcohol,
    context: contexts.includes(raw.context) ? raw.context : null,
    quality: Number.isInteger(raw.quality) && raw.quality >= 1 && raw.quality <= 5 ? raw.quality : null,
  };
}

// ------------------------------------------------------------------ where it was filmed (GPS)
// Mayur, 12 Dec 2026: "do you get location tags for each photo?" Phones put
// the place in most photos (and many videos) when the camera's location
// setting is on; WhatsApp and Instagram strip it. When it is there, it says
// which house a clip is from better than a guess from the picture.

/** The places with a map pin, for the GPS check (from Settings → Brands → Place). */
export const housesOf = (places) =>
  places.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Number(p.radiusKm) > 0).map((p) => ({ context: p.slug, lat: p.lat, lon: p.lon, km: Number(p.radiusKm) }));
export const HOUSES = housesOf(DEFAULT_PLACES);

/** Distance in km between two points on the earth. */
export function km(a, b) {
  const r = (d) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** "+15.5860+073.7410+012.000/" (a video's ISO 6709 tag) → { lat, lon }. */
export function iso6709(tag) {
  const m = String(tag ?? "").match(/^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/);
  return m ? { lat: Number(m[1]), lon: Number(m[2]) } : null;
}

/** The house near where it was filmed, or null (no GPS, or somewhere else). */
export function houseFromGps(point, houses = HOUSES) {
  return housesNear(point, houses)[0] ?? null;
}

/** Every place whose circle holds the point, nearest first (two places can share a spot: the Hotpot House on the NomadGao roof). */
export function housesNear(point, houses = HOUSES) {
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lon) || (point.lat === 0 && point.lon === 0)) return [];
  return houses
    .map((h) => ({ h, d: km(point, h) }))
    .filter(({ h, d }) => d <= h.km)
    .sort((a, b) => a.d - b.d || b.h.km - a.h.km)
    .map(({ h }) => h.context);
}

/**
 * Claude's guess, corrected by GPS: when Claude's place is one of the places
 * at that spot (the Hotpot House shares NomadGao Dharamkot's), it stays;
 * otherwise the nearest place at that spot wins.
 */
export function contextWithGps(claudeContext, gps) {
  const near = Array.isArray(gps) ? gps : gps ? [gps] : [];
  if (near.length === 0 || near.includes(claudeContext)) return claudeContext;
  return near[0];
}

/** A video's GPS tag, read from Drive without downloading it; null if none. */
export async function videoGps(token, file) {
  const src = `${API}/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`;
  try {
    const { stdout } = await run(
      "ffprobe",
      ["-v", "error", "-headers", `Authorization: Bearer ${token}\r\n`, "-show_entries", "format_tags=location,com.apple.quicktime.location.ISO6709", "-of", "json", src],
      { timeout: 60_000 },
    );
    const tags = JSON.parse(stdout)?.format?.tags ?? {};
    return iso6709(tags["com.apple.quicktime.location.ISO6709"] ?? tags.location);
  } catch {
    return null;
  }
}

/** Where a library file was filmed, if its GPS says: { lat, lon } or null. */
export async function gpsOf(token, file) {
  const loc = file.imageMediaMetadata?.location;
  if (loc && typeof loc.latitude === "number" && typeof loc.longitude === "number") return { lat: loc.latitude, lon: loc.longitude };
  return String(file.mimeType ?? "").startsWith("video/") ? videoGps(token, file) : null;
}
