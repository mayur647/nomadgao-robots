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

// ------------------------------------------------------------------ choosing from real frames
// Mayur, 18 Dec 2026: "the best shots should be ranked 5 … it should try to
// pick from 5". Reel Studio picks a clip and up to two backups per line from
// the descriptions; here Sonnet sees real stills of all of them at once,
// scores each 1 to 5, checks the house rules, and says which to use.

export const QUALITY_RUBRIC = `quality, 1 to 5, for the picture only:
  5: sharp, well lit, steady, a clear subject, a real moment, works cropped to a tall 9:16 frame, nothing to cut away.
  4: good and usable, one small flaw (a bit dark, busy, subject a little off-centre).
  3: usable but ordinary (flat light, little happening).
  2: weak: soft, very dark or blown out, shaky, awkward crop, subject hard to see.
  1: not usable: blurred, black, an accident.`;

export const CHOOSE_SYSTEM = `You choose the footage for one line of an Instagram reel for The Hotpot House (a hotpot restaurant) or NomadGao (social stays). You see a few stills from each option, labelled A, B, C. For every option answer:
- ${QUALITY_RUBRIC}
- smoking: anyone smoking or holding a cigarette, joint, cigar, vape or hookah, or smoke that clearly comes from one. Cooking steam from a hotpot is not smoke. When unsure, true.
- alcohol: beer, wine, spirits, cocktails or bottles of them, a bar counter with drinks, or a drinking game. Tea, coffee, juice, water and soft drinks are not alcohol. When unsure, true.
- child: any child (under about 16) can be seen. When unsure, true.
- why: at most 12 words on what you see (and what broke a rule, if any).
Then best: the letter of the option to use, among those with smoking, alcohol and child all false. Showing what the line says comes first; among options that fit, the higher quality. "" if every option breaks a rule.`;

export const CHOOSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["options", "best"],
  properties: {
    options: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["option", "quality", "smoking", "alcohol", "child", "why"],
        properties: {
          option: { type: "string" },
          quality: { type: "integer", enum: [1, 2, 3, 4, 5] },
          smoking: { type: "boolean" },
          alcohol: { type: "boolean" },
          child: { type: "boolean" },
          why: { type: "string" },
        },
      },
    },
    best: { type: "string" },
  },
};

export const LETTERS = ["A", "B", "C", "D"];

/**
 * Sonnet's choice → per option {quality, flags, broken, why} and the index to
 * use (-1 when every option breaks a rule). null when the answer can't be read
 * (the robot then falls back to the old one-clip check). An option Sonnet left
 * out is treated as breaking the rules, to be safe.
 */
export function chooseVerdict(answer, count) {
  let r;
  try {
    r = JSON.parse(String(answer ?? "").replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return null;
  }
  if (!r || !Array.isArray(r.options)) return null;
  const options = Array.from({ length: count }, (_, i) => {
    const o = r.options.find((x) => String(x?.option ?? "").trim().toUpperCase() === LETTERS[i]);
    const flags = { smoking: o?.smoking !== false, alcohol: o?.alcohol !== false, child: o?.child !== false };
    const broken = Object.entries(flags)
      .filter(([, v]) => v)
      .map(([k]) => k);
    const quality = Number.isInteger(o?.quality) && o.quality >= 1 && o.quality <= 5 ? o.quality : null;
    return { quality, flags, broken, why: String(o?.why ?? "").slice(0, 200), seen: !!o };
  });
  const ok = options.map((o, i) => (o.broken.length ? -1 : i)).filter((i) => i >= 0);
  let best = LETTERS.indexOf(String(r.best ?? "").trim().toUpperCase());
  if (best >= count || !ok.includes(best)) {
    // Sonnet named nothing usable: take the best-scored clean option, the pick first on a tie.
    best = ok.sort((a, b) => (options[b].quality ?? 0) - (options[a].quality ?? 0) || a - b)[0] ?? -1;
  }
  return { options, best };
}
