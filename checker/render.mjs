#!/usr/bin/env node
// Spark's robot editor: every 10 minutes on GitHub's computers (and by hand
// from GitHub → Actions → "Spark render" → Run workflow). It asks Reel Studio
// for Spark videos and covers to make, fetches the clips from the media
// library in Drive and the voice and music from Reel Studio, cuts with ffmpeg
// and saves the results to the "Spark output" folder in Mayur's own Drive,
// with a one-hour token Reel Studio hands over (Spark → More → Drive for
// Spark). It only reads the library; it only writes new files.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { download, googleToken } from "./lib/drive.mjs";
import {
  MARKS,
  coverArgs,
  driveName,
  bigWords,
  chunkTimes,
  chunkWords,
  unbracket,
  fontFor,
  markFor,
  markImageArgs,
  markPlace,
  markVideoArgs,
  mixArgs,
  momentArgs,
  segmentArgs,
  segmentSeconds,
  size,
  slideArgs,
  stretch,
  wrap,
} from "./lib/render.mjs";
import { studio } from "./lib/reelstudio.mjs";
import { askClaude, claudeFrom } from "./lib/ai.mjs";
import { CHOOSE_SCHEMA, CHOOSE_SYSTEM, LETTERS, REEL_CHECK_MODEL, REEL_CHECK_SCHEMA, REEL_CHECK_SYSTEM, chooseVerdict, reelCheckVerdict, stillsFromFile } from "./lib/reelcheck.mjs";

const run = promisify(execFile);
import { log, logError } from "./lib/log.mjs";
/** Runs ffmpeg, first writing any subtitle files its arguments need (Hindi words). */
const ffmpeg = async (args) => {
  for (const [path, contents] of args.files ?? []) await writeFile(path, contents);
  return run("ffmpeg", args, { maxBuffer: 64 * 1024 * 1024 });
};

async function seconds(file) {
  try {
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
    return Number(stdout.trim()) || 0;
  } catch {
    return 0;
  }
}

const DRIVE = "https://www.googleapis.com/drive/v3";

async function driveFile(token, id) {
  const res = await fetch(`${DRIVE}/files/${encodeURIComponent(id)}?fields=id,name,size,mimeType&supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Drive would not show clip ${id} (${res.status}).`);
  return res.json();
}

/** Uploads a file into the output folder (a Shared Drive) and returns its id and link. */
export async function upload(token, folderId, path, name, mimeType) {
  const bytes = await readFile(path);
  const init = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,webViewLink", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": mimeType,
      "X-Upload-Content-Length": String(bytes.length),
    },
    body: JSON.stringify({ name, parents: [folderId], mimeType }),
  });
  const where = init.headers.get("location");
  if (!init.ok || !where) {
    const why = await init.text().catch(() => "");
    throw new Error(
      /storageQuota|do not have storage/i.test(why)
        ? "Drive refused: it says there is no storage left. Free some space in the library's Drive account."
        : `Drive would not take the upload (${init.status}).`,
    );
  }
  const put = await fetch(where, { method: "PUT", headers: { "Content-Type": mimeType, "Content-Length": String(bytes.length) }, body: bytes });
  if (!put.ok) throw new Error(`Drive did not finish the upload (${put.status}).`);
  const file = await put.json();
  return { id: file.id, link: file.webViewLink ?? `https://drive.google.com/file/d/${file.id}/view` };
}

async function audio(base, key, id, part, path) {
  const res = await fetch(`${base}/api/checker/render/${id}/audio?part=${part}`, { headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error(`Reel Studio didn't hand over the ${part} (${res.status}).`);
  await writeFile(path, Buffer.from(await res.arrayBuffer()));
  return path;
}

/**
 * The brand's mark for this job (a one-colour PNG from Reel Studio's own
 * files), or null: personal pieces carry none, and a missing file never stops a job.
 */
export async function fetchMark(job, base, dir) {
  const brand = markFor(job.account);
  if (!brand || !base) return null;
  try {
    const res = await fetch(`${base}/brand/${MARKS[brand].file}`);
    if (!res.ok) return null;
    const path = join(dir, "mark.png");
    await writeFile(path, Buffer.from(await res.arrayBuffer()));
    return { path, size: MARKS[brand] };
  } catch {
    return null;
  }
}

/** Signs a still in place (cover or slide). */
async function signImage(file, mark, width, place) {
  const out = file.replace(/\.jpg$/, "-signed.jpg");
  await ffmpeg(markImageArgs({ image: file, mark: mark.path, width, place, out }));
  return out;
}

/** One frame from inside a moment of a long video, without downloading the video. */
async function grabFrame(token, clip, dir) {
  const path = join(dir, "frame.jpg");
  const url = `${DRIVE}/files/${encodeURIComponent(clip.driveId)}?alt=media&supportsAllDrives=true`;
  await ffmpeg(["-y", "-v", "error", "-ss", ((clip.startMs + 2000) / 1000).toFixed(2), "-headers", `Authorization: Bearer ${token}\r\n`, "-i", url, "-frames:v", "1", "-q:v", "2", path]);
  return { path, isVideo: false };
}

/** One clip from the library, downloaded once per job. */
/**
 * Where to start a video clip. A scene's best second when there is one
 * (21 Dec 2026: reels used the first second of every file, wherever the good
 * moment was), moved back if the line needs more than is left; otherwise a
 * little after the start, as before.
 * @param {number} have seconds the clip has
 * @param {number} need seconds the line needs
 * @param {number | null} [cutFromMs] the scene's best second, in ms
 */
export function cutIn(have, need, cutFromMs = null) {
  if (!(have > 0)) return 0;
  if (typeof cutFromMs === "number" && cutFromMs >= 0) {
    const want = cutFromMs / 1000;
    return Math.max(0, Math.min(want, have - need - 0.1));
  }
  return have > need + 1 ? Math.min(1, (have - need) / 3) : 0;
}

async function fetchClip(token, clip, dir, i) {
  const meta = await driveFile(token, clip.driveId);
  const ext = (meta.name.match(/\.[A-Za-z0-9]{2,5}$/) ?? [clip.isVideo ? ".mp4" : ".jpg"])[0];
  const path = join(dir, `clip${i}${ext}`);
  await download(token, meta, path, 2.5e9);
  // A scene of a video (21 Dec 2026) carries where to cut in.
  const cutFromMs = typeof clip.cutFromMs === "number" ? clip.cutFromMs : null;
  return { path, isVideo: /^video\//.test(meta.mimeType ?? "") || clip.isVideo, cutFromMs };
}

/**
 * Sonnet's look at a downloaded clip before it is used (14 Dec 2026). null =
 * fine, or no check set up; else what broke the rules. A bad clip is flagged
 * in Reel Studio so it is never picked again.
 */
async function checkClip(check, job, i, clip) {
  if (!check) return null;
  const stills = await stillsFromFile(clip.path, clip.isVideo, clip.isVideo ? await seconds(clip.path).catch(() => 0) : 0);
  if (!stills.length) return null;
  const reply = await askClaude(check.claude, { system: REEL_CHECK_SYSTEM, prompt: `Clip ${i + 1} of “${job.title}”.`, schema: REEL_CHECK_SCHEMA, stills });
  const bad = reelCheckVerdict(reply.text);
  if (bad) {
    log(`  clip ${i + 1} held back by Sonnet: ${bad.broken.join(", ")}. ${bad.why}`);
    await check.api.flagClip({ clipId: job.clips[i].clipId, ...bad.flags, why: bad.why }).catch(() => {});
  }
  return bad;
}

/**
 * A few 512 px stills of a clip straight from Drive, without downloading it:
 * ffmpeg reads only the bytes around each moment (18 Dec 2026). [] when Drive
 * won't give them (quota, a missing file); the caller then skips the option.
 */
export async function remoteStills(token, clip, dir, tag) {
  const url = `${DRIVE}/files/${encodeURIComponent(clip.driveId)}?alt=media&supportsAllDrives=true`;
  const headers = ["-headers", `Authorization: Bearer ${token}\r\n`];
  let at = [null];
  if (clip.isVideo) {
    const { stdout } = await run("ffprobe", ["-v", "error", ...headers, "-show_entries", "format=duration", "-of", "csv=p=0", url], { timeout: 60_000 }).catch(() => ({ stdout: "" }));
    const length = Number.parseFloat(String(stdout).trim());
    if (!(length > 0)) return [];
    at = [0.15, 0.5, 0.85].map((f) => f * length);
  }
  const out = [];
  for (const [k, t] of at.entries()) {
    const file = join(dir, `opt-${tag}-${k}.jpg`);
    const seek = t === null ? [] : ["-ss", t.toFixed(2)];
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...seek, ...headers, "-i", url, "-frames:v", "1", "-vf", "scale=512:512:force_original_aspect_ratio=decrease", "-q:v", "5", file], { timeout: 90_000 })
      .then(async () => out.push(await readFile(file)))
      .catch(() => {});
    await rm(file, { force: true });
  }
  return out;
}

/**
 * The pick and its backups for one line, compared on real frames by Sonnet in
 * one call (18 Dec 2026). Every option gets its 1-5 score saved, one that
 * breaks a house rule is flagged so it is never picked again, and the best
 * clean one is returned. null = no backups, no check, or no answer: the old
 * one-clip path runs instead. { use: -1 } = every option broke a rule.
 */
async function chooseClip(check, job, i, token, dir) {
  const main = job.clips[i];
  if (!check || typeof main.startMs === "number" || !Array.isArray(main.options) || !main.options.length) return null;
  const all = [main, ...main.options].slice(0, LETTERS.length);
  const shown = [];
  for (const [k, c] of all.entries()) {
    const stills = await remoteStills(token, c, dir, `${i}-${k}`);
    if (stills.length) shown.push({ clip: c, stills });
  }
  if (!shown.length) return null;
  const line = job.lines[i];
  const prompt = `Line ${i + 1} of “${job.title}”: “${unbracket(line.say)}”${line.shows ? `\nIt should show: ${line.shows}` : ""}\n\n${shown
    .map((s, k) => `Option ${LETTERS[k]}: ${s.stills.length} still${s.stills.length === 1 ? "" : "s"} (${s.clip.isVideo ? "video" : "photo"})`)
    .join("\n")}\n\nThe stills come in that order.`;
  const reply = await askClaude(check.claude, { system: CHOOSE_SYSTEM, prompt, schema: CHOOSE_SCHEMA, stills: shown.flatMap((s) => s.stills) }).catch(() => null);
  const verdict = reply ? chooseVerdict(reply.text, shown.length) : null;
  if (!verdict) return null;
  for (const [k, o] of verdict.options.entries()) {
    const c = shown[k].clip;
    if (o.quality) await check.api.rateClip(c.clipId, o.quality).catch(() => {});
    if (o.broken.length && o.seen) {
      log(`  line ${i + 1}, option ${LETTERS[k]} held back by Sonnet: ${o.broken.join(", ")}. ${o.why}`);
      await check.api.flagClip({ clipId: c.clipId, ...o.flags, why: o.why }).catch(() => {});
    }
  }
  const scores = verdict.options.map((o, k) => `${LETTERS[k]} ★${o.quality ?? "?"}${o.broken.length ? " ✗" : ""}`).join(", ");
  if (verdict.best < 0) return { use: -1, why: verdict.options.map((o) => o.why).filter(Boolean).join("; ") || "every option broke a rule" };
  log(`  line ${i + 1}: ${scores} → ${LETTERS[verdict.best]}`);
  return { use: verdict.best, clip: shown[verdict.best].clip };
}

const heldBack = (list) =>
  new Error(`Sonnet held back ${list.length === 1 ? "a clip" : `${list.length} clips`} (${list.join("; ")}). Tap Pick clips again: ${list.length === 1 ? "it" : "they"} won't be picked again.`);

async function cutVideo(job, { base, key, token, saveToken, folderId, dir, check = null }) {
  if (job.clips.length !== job.lines.length || job.timings.length !== job.lines.length) throw new Error("The script, timings and clips don't match. Make the voice again.");
  const voice = await audio(base, key, job.id, "voice", join(dir, "voice.mp3"));
  const music = job.music !== "none" && job.hasMusic ? await audio(base, key, job.id, "music", join(dir, "music.mp3")) : null;
  const voiceSeconds = await seconds(voice);
  const lengths = segmentSeconds(job.timings, Math.round(voiceSeconds * 1000));
  const total = lengths.reduce((a, b) => a + b, 0);
  const width = job.format === "youtube" ? 38 : 22;

  const parts = [];
  const refused = [];
  const chosen = [];
  for (let i = 0; i < job.clips.length; i++) {
    // With backups, Sonnet compares real frames first and only the chosen clip
    // is downloaded (18 Dec 2026); without, the old download-then-check.
    const choice = refused.length ? null : await chooseClip(check, job, i, token, dir);
    if (choice?.use === -1) {
      refused.push(`clip ${i + 1} and its backups: ${choice.why}`);
      continue;
    }
    const source = choice ? choice.clip : job.clips[i];
    if (choice && source.clipId !== job.clips[i].clipId) chosen.push({ line: i + 1, clipId: source.clipId });
    const clip = await fetchClip(token, source, dir, i);
    const bad = choice ? null : await checkClip(check, job, i, clip);
    if (bad) {
      refused.push(`clip ${i + 1}: ${bad.broken.join(", ")}`);
      await rm(clip.path, { force: true });
      continue;
    }
    if (refused.length) {
      await rm(clip.path, { force: true });
      continue;
    }
    const textFile = join(dir, `line${i}.txt`);
    const say = wrap(unbracket(job.lines[i].say), width);
    await writeFile(textFile, say);
    // The words up to 3 at a time, timed to the voice within this segment.
    const segStart = i === 0 ? 0 : job.timings[i][0] / 1000;
    const pieces = chunkTimes(chunkWords(job.lines[i].say, 3), job.timings[i][0] / 1000 - segStart, job.timings[i][1] / 1000 - segStart, lengths[i]);
    const captions = [];
    for (let k = 0; k < pieces.length; k++) {
      const file = join(dir, `line${i}-${k}.txt`);
      await writeFile(file, pieces[k].text);
      captions.push({ ...pieces[k], file });
    }
    const have = clip.isVideo ? await seconds(clip.path) : 0;
    const startAt = clip.isVideo ? cutIn(have, lengths[i], clip.cutFromMs) : 0;
    const slow = clip.isVideo ? stretch(have - startAt, lengths[i]) : 1;
    const out = join(dir, `part${i}.mp4`);
    await ffmpeg(
      segmentArgs({ input: clip.path, isVideo: clip.isVideo, seconds: lengths[i], startAt, format: job.format, textFile, text: say, out, slow, fontFile: fontFor(job.lines[i].say), captions }),
    );
    await rm(clip.path, { force: true });
    parts.push(out);
    log(`  clip ${i + 1}/${job.clips.length} ready (${lengths[i].toFixed(1)} s)`);
  }
  if (refused.length) throw heldBack(refused);
  const list = join(dir, "parts.txt");
  await writeFile(list, parts.map((p) => `file '${p}'`).join("\n"));
  let joined = join(dir, "joined.mp4");
  await ffmpeg(["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", joined]);
  // The brand's mark signs it off over the last seconds.
  const mark = await fetchMark(job, base, dir);
  if (mark) {
    const signed = join(dir, "joined-signed.mp4");
    await ffmpeg(markVideoArgs({ video: joined, mark: mark.path, width: mark.size.video, seconds: total, out: signed, hasAudio: false }));
    joined = signed;
  }

  const outputs = {};
  const { w, h } = size(job.format);
  if (music) {
    const withMusic = join(dir, "with-music.mp4");
    await ffmpeg(mixArgs({ video: joined, voice, music, seconds: total, out: withMusic }));
    outputs.video = await upload(saveToken, folderId, withMusic, driveName(job.title, "with music", "mp4"), "video/mp4");
  }
  if (!music || job.music === "both") {
    const plain = join(dir, "no-music.mp4");
    await ffmpeg(mixArgs({ video: joined, voice, music: null, seconds: total, out: plain }));
    outputs.plain = await upload(saveToken, folderId, plain, driveName(job.title, "no music", "mp4"), "video/mp4");
  }
  const swapped = chosen.length ? ` ${chosen.length} swapped for a better backup.` : "";
  return { outputs, note: `${w}x${h}, ${Math.round(total)} seconds, ${job.clips.length} clips.${swapped}`, chosen };
}

async function makeCover(job, { token, saveToken, folderId, dir, base = null, check = null }) {
  if (!job.coverText || job.clips.length === 0) throw new Error("No cover words or clips yet.");
  // A moment's cover: a frame from inside the moment, read straight from Drive.
  const first = job.clips[0];
  const clip =
    typeof first.startMs === "number"
      ? await grabFrame(token, first, dir)
      : await fetchClip(token, first, dir, 0);
  if (typeof first.startMs !== "number") {
    const bad = await checkClip(check, job, 0, clip);
    if (bad) throw heldBack([`clip 1: ${bad.broken.join(", ")}`]);
  }
  const textFile = join(dir, "cover.txt");
  const coverWords = bigWords(job.coverText, job.format === "youtube" ? 20 : 15);
  await writeFile(textFile, coverWords);
  let out = join(dir, "cover.jpg");
  await ffmpeg(coverArgs({ input: clip.path, isVideo: clip.isVideo, format: job.format, textFile, text: coverWords, out, fontFile: fontFor(job.coverText, true) }));
  const mark = await fetchMark(job, base, dir);
  if (mark) out = await signImage(out, mark, mark.size.cover, markPlace("cover", job.format));
  const cover = await upload(saveToken, folderId, out, driveName(job.title, job.format === "youtube" ? "thumbnail" : "cover", "jpg"), "image/jpeg");
  return { outputs: { cover }, note: "Cover made." };
}

/** An Instagram post: one 1080x1350 slide per photo, saved as "slide1" … "slide6". */
export async function makeSlides(job, { token, saveToken, folderId, dir, base = null, check = null }, saveFile = upload) {
  if (!job.clips.length || job.clips.length !== job.lines.length) throw new Error("The post's photos and words don't match. Write it again.");
  const outputs = {};
  const count = Math.min(6, job.clips.length);
  const mark = await fetchMark(job, base, dir);
  for (let i = 0; i < count; i++) {
    const clip = await fetchClip(token, job.clips[i], dir, i);
    const bad = await checkClip(check, job, i, clip);
    if (bad) {
      await rm(clip.path, { force: true });
      throw heldBack([`photo ${i + 1}: ${bad.broken.join(", ")}`]);
    }
    const words = job.lines[i].say;
    const textFile = words ? join(dir, `slide${i + 1}.txt`) : null;
    const shown = words ? (i === 0 ? bigWords(words, 15) : wrap(words, 26)) : null;
    if (textFile) await writeFile(textFile, shown);
    let out = join(dir, `slide${i + 1}.jpg`);
    await ffmpeg(slideArgs({ input: clip.path, isVideo: clip.isVideo, textFile, text: shown, out, first: i === 0, fontFile: fontFor(words, i === 0) }));
    // The last slide (or the only one) is signed, bottom right.
    if (mark && i === count - 1) out = await signImage(out, mark, mark.size.slide, markPlace("slide"));
    await rm(clip.path, { force: true });
    outputs[`slide${i + 1}`] = await saveFile(saveToken, folderId, out, driveName(job.title, `slide ${i + 1}`, "jpg"), "image/jpeg");
    log(`  slide ${i + 1}/${job.clips.length} ready`);
  }
  return { outputs, note: `${Object.keys(outputs).length} slides, 1080x1350.` };
}

/** A reel from a moment of a long video: its own sound, its sentences as subtitles. */
export async function cutMoment(job, { token, saveToken, folderId, dir, base = null }, saveFile = upload, source = null) {
  const clip = job.clips[0];
  if (!clip || typeof clip.startMs !== "number" || typeof clip.endMs !== "number") throw new Error("This reel has no moment to cut.");
  const seconds = (clip.endMs - clip.startMs) / 1000 + 0.4;
  const subs = [];
  for (let i = 0; i < job.lines.length; i++) {
    const [a, b] = job.timings[i] ?? [0, 0];
    const file = join(dir, `sub${i}.txt`);
    const text = wrap(job.lines[i].say, 28);
    await writeFile(file, text);
    subs.push({ file, text, a: a / 1000, b: b / 1000 + 0.15, font: fontFor(job.lines[i].say) });
  }
  const url = source ?? `${DRIVE}/files/${encodeURIComponent(clip.driveId)}?alt=media&supportsAllDrives=true`;
  let out = join(dir, "moment.mp4");
  await ffmpeg(momentArgs({ url, token: source ? null : token, startSeconds: clip.startMs / 1000, seconds, subs, out }));
  const mark = await fetchMark(job, base, dir);
  if (mark) {
    const signed = join(dir, "moment-signed.mp4");
    await ffmpeg(markVideoArgs({ video: out, mark: mark.path, width: mark.size.video, seconds, out: signed }));
    out = signed;
  }
  const video = await saveFile(saveToken, folderId, out, driveName(job.title, "reel", "mp4"), "video/mp4");
  return { outputs: { video }, note: `1080x1920, ${Math.round(seconds)} seconds, with subtitles.` };
}

async function main() {
  if (!process.env.REEL_STUDIO_KEY) {
    log("Not set up yet: REEL_STUDIO_KEY is missing. Nothing to do.");
    return;
  }
  const api = studio();
  const base = (process.env.REEL_STUDIO_URL || "https://reel-studio-lac.vercel.app").replace(/\/+$/, "");
  const key = process.env.REEL_STUDIO_KEY;
  const { jobs, drive } = await api.renderJobs();
  if (!jobs.length) {
    log("Nothing to make.");
    return;
  }
  // Saving: Mayur's own Drive, with the one-hour token Reel Studio hands over.
  if (!drive || drive.error || !drive.token || !drive.folderId) {
    const why = drive?.error ?? "Spark isn't connected to a Drive yet.";
    for (const job of jobs) await api.renderReport(job.id, "failed", why);
    log(why);
    return;
  }
  const folderId = drive.folderId;
  // Reading clips: the robot's own read-only access to the library.
  const token = await googleToken(process.env);
  // Sonnet checks every clip before it is used (14 Dec 2026).
  const claude = claudeFrom(process.env);
  const check = claude ? { api, claude: claude.kind === "anthropic" ? { ...claude, model: REEL_CHECK_MODEL } : claude } : null;
  if (!check) log("No Claude key here: clips are not checked before cutting.");
  for (const job of jobs) {
    log(`${{ cover: "Cover", post: "Post slides", moment: "Moment reel" }[job.kind] ?? "Video"} for “${job.title}” (${job.format}).`);
    const dir = await mkdtemp(join(tmpdir(), "spark-"));
    try {
      await api.renderReport(job.id, "working", null);
      const done =
        job.kind === "cover"
          ? await makeCover(job, { token, saveToken: drive.token, folderId, dir, base, check })
          : job.kind === "post"
            ? await makeSlides(job, { token, saveToken: drive.token, folderId, dir, base, check })
            : job.kind === "moment"
              ? await cutMoment(job, { token, saveToken: drive.token, folderId, dir, base })
            : await cutVideo(job, { base, key, token, saveToken: drive.token, folderId, dir, check });
      await api.renderReport(job.id, "done", done.note, done.outputs, done.chosen ?? []);
      log(`  done: ${done.note}`);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      log(`  failed: ${why}`);
      await api.renderReport(job.id, "failed", why.slice(0, 400)).catch(() => {});
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    logError(error);
    process.exit(1);
  });
}

