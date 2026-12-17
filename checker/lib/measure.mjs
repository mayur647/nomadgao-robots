// What ffmpeg can tell about a clip without anyone looking at it: whether it
// is upright, how steady, how bright, how sharp, how loud, how long. Plus a
// few still frames for Claude to look at. Needs ffmpeg and ffprobe on PATH.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** How much of a long clip to study (seconds). */
const STUDY_SECONDS = 20;
/** Analysis width: small enough to be quick, big enough to see shake. */
const WIDTH = 480;

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, ...opts }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stderr: String(stderr) }));
      else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** "30000/1001" → 29.97 */
export function rate(text) {
  if (typeof text !== "string") return null;
  const [a, b] = text.split("/").map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0 || a === 0) return null;
  return a / b;
}

/** The size and shape of a file, as it is shown (phones store some clips turned). */
export function shapeFromProbe(probe) {
  const streams = Array.isArray(probe?.streams) ? probe.streams : [];
  const video = streams.find((s) => s.codec_type === "video");
  const audio = streams.find((s) => s.codec_type === "audio");
  const duration = num(probe?.format?.duration) ?? num(video?.duration);
  if (!video) return { isVideo: false, width: null, height: null, rotation: 0, duration, fps: null, hasAudio: !!audio };
  const sideRotation = (video.side_data_list ?? []).find((d) => d.rotation !== undefined)?.rotation;
  const rotation = ((Math.round(num(sideRotation) ?? num(video.tags?.rotate) ?? 0) % 360) + 360) % 360;
  const turned = rotation === 90 || rotation === 270;
  const w = num(video.width);
  const h = num(video.height);
  const fps = rate(video.avg_frame_rate) ?? rate(video.r_frame_rate);
  // A still photo comes through as one "video" frame with no real length.
  const isVideo = (duration ?? 0) > 0.5 && (fps ?? 0) > 1 && !/^(mjpeg|png|webp|bmp|heic|hevc_image)$/.test(String(video.codec_name)) ;
  return {
    isVideo,
    width: turned ? h : w,
    height: turned ? w : h,
    rotation,
    duration: isVideo ? duration : null,
    fps: isVideo ? fps : null,
    hasAudio: !!audio,
  };
}

/** Per-frame camera motion from vidstabtransform's debug file: [[dx, dy, angle], ...]. */
export function motionsFromTrf(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const parts = line.trim().split(/\s+/).map(Number);
    if (parts.length >= 4 && parts.slice(1, 4).every(Number.isFinite)) out.push([parts[1], parts[2], parts[3]]);
  }
  return out;
}

/**
 * How shaky: the camera's path minus a smoothed path (what a stabiliser would
 * remove), as a percent of the frame's width, root-mean-square. A tripod is
 * near 0; a calm hand about 0.3–0.6; walking with the phone 1 and up.
 * Also how fast the camera moves on average (percent of width per second), to
 * tell a slow pan from a whip.
 */
export function shakeFromMotions(motions, fps, width = WIDTH) {
  if (!Array.isArray(motions) || motions.length < 8 || !fps) return null;
  const path = [];
  let x = 0;
  let y = 0;
  for (const [dx, dy] of motions) {
    x += dx;
    y += dy;
    path.push([x, y]);
  }
  const half = Math.max(2, Math.round((fps * 0.5) / 2));
  // Only frames with a full window on both sides: at the ends a smooth pan
  // would otherwise look like shake.
  const first = path.length > 2 * half + 4 ? half : 0;
  const last = path.length > 2 * half + 4 ? path.length - 1 - half : path.length - 1;
  let sum = 0;
  for (let i = first; i <= last; i++) {
    const from = Math.max(0, i - half);
    const to = Math.min(path.length - 1, i + half);
    let sx = 0;
    let sy = 0;
    for (let j = from; j <= to; j++) {
      sx += path[j][0];
      sy += path[j][1];
    }
    const n = to - from + 1;
    sum += (path[i][0] - sx / n) ** 2 + (path[i][1] - sy / n) ** 2;
  }
  const jitter = (Math.sqrt(sum / (last - first + 1)) / width) * 100;
  const travel = motions.reduce((t, [dx, dy]) => t + Math.hypot(dx, dy), 0);
  const speed = ((travel / motions.length) * fps * 100) / width;
  return { shake: Math.round(jitter * 100) / 100, speed: Math.round(speed * 10) / 10 };
}

/** Average of numbers, or null. */
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Brightness (0–255) and blur per sampled frame, from ffmpeg's metadata=print output. */
export function framesFromMetadata(text) {
  const lights = [];
  const blurs = [];
  for (const line of String(text).split(/\r?\n/)) {
    const light = line.match(/lavfi\.signalstats\.YAVG=([\d.]+)/);
    if (light) lights.push(Number(light[1]));
    const blur = line.match(/lavfi\.blur=([\d.]+)/);
    if (blur) blurs.push(Number(blur[1]));
  }
  const round = (v) => (v === null ? null : Math.round(v * 10) / 10);
  return {
    light: round(mean(lights)),
    darkest: lights.length ? round(Math.min(...lights)) : null,
    blur: round(mean(blurs)),
  };
}

/** Loudness from volumedetect: mean and peak in dB. */
export function soundFromVolumedetect(text) {
  const m = String(text).match(/mean_volume:\s*(-?[\d.]+|-inf) dB/);
  const p = String(text).match(/max_volume:\s*(-?[\d.]+|-inf) dB/);
  const db = (s) => (!s || s[1] === "-inf" ? -91 : Number(s[1]));
  return m ? { meanDb: db(m), peakDb: db(p) } : null;
}

/**
 * Measures one downloaded file. Returns the measures and up to `frames` JPEG
 * stills (Buffers) for Claude. Never throws for a clip ffmpeg cannot read:
 * it says so in `error` instead.
 */
export async function measure(file, { frames = 6 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "clip-"));
  try {
    const probe = JSON.parse((await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file])).stdout);
    const shape = shapeFromProbe(probe);
    const out = { ...shape, shake: null, speed: null, light: null, darkest: null, blur: null, meanDb: null, peakDb: null };
    const seconds = shape.isVideo ? Math.min(shape.duration ?? STUDY_SECONDS, STUDY_SECONDS) : 0;
    const limit = shape.isVideo ? ["-t", String(seconds)] : [];

    // Decode the big original once, into a small copy every check reads.
    // (4K clips are slow to decode; the checks only need 480 pixels wide.)
    const small = join(dir, shape.isVideo ? "small.mkv" : "small.png");
    const shrink = shape.isVideo
      ? [...limit, "-i", file, "-vf", `scale=${WIDTH}:-2`, "-c:v", "ffv1", "-level", "3", ...(shape.hasAudio ? ["-c:a", "pcm_s16le"] : ["-an"]), small]
      : ["-i", file, "-frames:v", "1", "-vf", `scale=${WIDTH}:-2`, small];
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...shrink], { cwd: dir });

    // Light and sharpness: two looks a second (or the one photo).
    const meta = join(dir, "meta.txt");
    const look = `${shape.isVideo ? "fps=2," : ""}format=yuv420p,signalstats,blurdetect,metadata=print:file=meta.txt`;
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", small, "-vf", look, "-f", "null", "-"], { cwd: dir });
    Object.assign(out, framesFromMetadata(await readFile(meta, "utf8").catch(() => "")));

    if (shape.isVideo) {
      // Steadiness: vid.stab finds the camera's motion frame by frame.
      await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", small, "-vf", "vidstabdetect=shakiness=5:accuracy=9:result=t.trf", "-f", "null", "-"], { cwd: dir });
      await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", small, "-vf", "vidstabtransform=input=t.trf:debug=1", "-f", "null", "-"], { cwd: dir });
      const motion = shakeFromMotions(motionsFromTrf(await readFile(join(dir, "global_motions.trf"), "utf8").catch(() => "")), shape.fps);
      if (motion) Object.assign(out, motion);

      if (shape.hasAudio) {
        const { stderr } = await run("ffmpeg", ["-hide_banner", "-i", small, "-vn", "-af", "volumedetect", "-f", "null", "-"]);
        Object.assign(out, soundFromVolumedetect(stderr) ?? {});
      }
    }

    // Stills for Claude: spread over the clip, small enough to be cheap.
    const stills = [];
    const count = shape.isVideo ? frames : 1;
    for (let i = 0; i < count; i++) {
      const at = shape.isVideo ? ((i + 0.5) / count) * (shape.duration ?? seconds) : 0;
      const jpg = join(dir, `f${i}.jpg`);
      const seek = shape.isVideo ? ["-ss", at.toFixed(2)] : [];
      await run("ffmpeg", ["-hide_banner", "-loglevel", "error", ...seek, "-i", file, "-frames:v", "1", "-vf", "scale=512:512:force_original_aspect_ratio=decrease", "-q:v", "5", jpg]).catch(() => null);
      const buf = await readFile(jpg).catch(() => null);
      if (buf) stills.push(buf);
    }
    return { measures: out, stills };
  } catch (error) {
    return { measures: { error: String(error?.stderr || error?.message || error).slice(0, 300) }, stills: [] };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
