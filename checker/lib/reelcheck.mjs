// Sonnet's look at every clip right before it goes into a reel (Mayur, 14 Dec
// 2026: "I don't think we should be extra cautious with tagging, but when the
// reel making is happening, ask Sonnet"). The library is tagged cheaply by
// Haiku; the house rules are checked here, on the clip the robot has just
// downloaded to cut, so nothing is fetched twice. A clip that breaks a rule is
// flagged in Reel Studio (so it is never picked again) and the reel stops with
// a plain reason; Mayur picks clips again.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const REEL_CHECK_MODEL = "claude-sonnet-5-5";

export const REEL_CHECK_SYSTEM = `You check one photo or video clip just before it goes into an Instagram reel for The Hotpot House (a hotpot restaurant) or NomadGao (social stays). You see a few stills from it. Be careful: when unsure, say yes.
- smoking: anyone smoking or holding a cigarette, joint, cigar, vape or hookah, or smoke that clearly comes from one. Cooking steam from a hotpot is not smoke.
- alcohol: beer, wine, spirits, cocktails or bottles of them, a bar counter with drinks, or a drinking game. Tea, coffee, juice, water and soft drinks are not alcohol.
- child: any child (under about 16) can be seen.
- why: one short sentence on what you saw that made any of these true, or "" when all are false.`;

export const REEL_CHECK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["smoking", "alcohol", "child", "why"],
  properties: { smoking: { type: "boolean" }, alcohol: { type: "boolean" }, child: { type: "boolean" }, why: { type: "string" } },
};

/** Sonnet's answer → what breaks the rules (null when the clip is fine). */
export function reelCheckVerdict(answer) {
  let r;
  try {
    r = JSON.parse(String(answer ?? "").replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return { broken: ["unreadable"], why: "Sonnet's answer could not be read, so the clip is held back to be safe.", flags: {} };
  }
  const flags = { smoking: r?.smoking !== false, alcohol: r?.alcohol !== false, child: r?.child !== false };
  const broken = Object.entries(flags)
    .filter(([, v]) => v)
    .map(([k]) => k);
  return broken.length ? { broken, why: String(r?.why ?? "").slice(0, 200), flags } : null;
}

/** A few 512 px stills from a clip already on disk (no download). */
export async function stillsFromFile(path, isVideo, seconds = 0) {
  const dir = await mkdtemp(join(tmpdir(), "chk-"));
  try {
    const at = isVideo && seconds > 0 ? [0.15, 0.5, 0.85].map((f) => f * seconds) : [0];
    const out = [];
    for (const [i, t] of at.entries()) {
      const file = join(dir, `s${i}.jpg`);
      const seek = isVideo ? ["-ss", t.toFixed(2)] : [];
      await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...seek, "-i", path, "-frames:v", "1", "-vf", "scale=512:512:force_original_aspect_ratio=decrease", "-q:v", "5", file], {
        timeout: 60_000,
      })
        .then(async () => out.push(await readFile(file)))
        .catch(() => {});
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
