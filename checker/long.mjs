#!/usr/bin/env node
// Long videos into moments (Mayur, 12 Dec 2026): every night after the media
// library run. For each long video in the library not listened to yet (up to
// LONG_MAX, 2 if not set), the robot takes its sound in two-minute pieces
// straight from Drive, Reel Studio turns each piece into timed words
// (ElevenLabs), and then picks the best 20 to 60 second moments (Claude).
// Each moment shows up in Spark → More → Moments, ready to become a reel.
// Read only: nothing in Drive is moved, renamed or changed.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { googleToken } from "./lib/drive.mjs";
import { findLibrary, listLibrary } from "./lib/library.mjs";
import { isLong, pieceArgs, pieces, toSentences } from "./lib/long.mjs";
import { studio } from "./lib/reelstudio.mjs";

const run = promisify(execFile);
import { log, logError } from "./lib/log.mjs";
const API = "https://www.googleapis.com/drive/v3";

export async function listen(api, token, file, dir) {
  const seconds = Number(file.videoMediaMetadata?.durationMillis ?? 0) / 1000;
  if (!seconds) throw new Error("Drive doesn't know how long this video is yet. It is tried again tomorrow.");
  const url = `${API}/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`;
  const words = [];
  for (const [at, length] of pieces(Math.min(seconds, 3 * 3600))) {
    const out = join(dir, `piece-${at}.mp3`);
    await run("ffmpeg", pieceArgs(url, token, at, length, out), { timeout: 300_000 });
    const { words: got } = await api.longWords(await readFile(out), at * 1000);
    words.push(...got);
    await rm(out, { force: true });
    log(`  ${Math.round(Math.min(at + length, seconds) / 60)} of ${Math.round(seconds / 60)} minutes`);
  }
  return { seconds, sentences: toSentences(words) };
}

async function main() {
  if (!process.env.REEL_STUDIO_KEY) {
    log("Not set up yet: REEL_STUDIO_KEY is missing. Nothing to do.");
    return;
  }
  const max = Math.max(1, Math.min(5, Number(process.env.LONG_MAX || 2)));
  const api = studio();
  const token = await googleToken(process.env);
  const files = (await listLibrary(token, await findLibrary(token))).filter(isLong);
  const { states } = await api.longStates(files.map((f) => f.id));
  const todo = files.filter((f) => !states[f.id] || states[f.id] === "working").slice(0, max);
  log(`${files.length} long videos in the library; ${todo.length} to listen to now.`);
  for (const file of todo) {
    const video = { driveId: file.id, name: file.name, path: file.path ?? null, seconds: Number(file.videoMediaMetadata?.durationMillis ?? 0) / 1000 };
    const dir = await mkdtemp(join(tmpdir(), "long-"));
    log(`${file.name}`);
    try {
      const { sentences } = await listen(api, token, file, dir);
      const { saved, note } = await api.longMoments({ ...video, sentences });
      log(`  ${saved} moments${note ? ` (${note})` : ""}`);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      log(`  failed: ${why}`);
      await api.longMoments({ ...video, failed: why.slice(0, 280) }).catch(() => {});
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
