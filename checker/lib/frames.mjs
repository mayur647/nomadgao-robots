// Frames straight from Drive (21 Dec 2026): ffmpeg reads only the bytes around
// each moment, so the robot can look at a long video without downloading it
// (and without using up Drive's download limit).
import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const DRIVE = "https://www.googleapis.com/drive/v3";
const urlOf = (driveId) => `${DRIVE}/files/${encodeURIComponent(driveId)}?alt=media&supportsAllDrives=true`;
const headers = (token) => ["-headers", `Authorization: Bearer ${token}\r\n`];

/** A video's length in seconds, or 0 when Drive won't say. */
export async function probeSeconds(token, driveId) {
  const { stdout } = await run("ffprobe", ["-v", "error", ...headers(token), "-show_entries", "format=duration", "-of", "csv=p=0", urlOf(driveId)], { timeout: 60_000 }).catch(() => ({ stdout: "" }));
  const s = Number.parseFloat(String(stdout).trim());
  return s > 0 ? s : 0;
}

/**
 * Small stills (`size` px on the long side) at the given seconds; a photo gives
 * one. Returns [{ at, jpg }] for the stills Drive gave; [] when it gave none.
 */
export async function remoteStills(token, clip, dir, tag, times = [null], size = 384) {
  const at = clip.isVideo ? times : [null];
  const out = [];
  for (const [k, t] of at.entries()) {
    const file = join(dir, `f-${tag}-${k}.jpg`);
    const seek = t === null ? [] : ["-ss", Number(t).toFixed(2)];
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...seek, ...headers(token), "-i", urlOf(clip.driveId), "-frames:v", "1", "-vf", `scale=${size}:${size}:force_original_aspect_ratio=decrease`, "-q:v", "5", file], { timeout: 90_000 })
      .then(async () => out.push({ at: t, jpg: await readFile(file) }))
      .catch(() => {});
    await rm(file, { force: true });
  }
  return out;
}
