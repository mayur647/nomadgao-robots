// What Claude is told and asked when it looks at a clip, and how its answer
// is read back. Pure functions and text, so they are easy to test.

const LEVEL = { type: "string", enum: ["ok", "tip", "bad"] };
const NOTE = { type: "string" };

/** The answer Claude must give, as a JSON schema. */
export const LOOK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["steady", "light", "upright", "sharp", "moment", "needsSound", "notes", "tips", "summary", "shotId", "neverInReel"],
  properties: {
    steady: LEVEL,
    light: LEVEL,
    upright: LEVEL,
    sharp: LEVEL,
    moment: LEVEL,
    needsSound: { type: "boolean" },
    notes: {
      type: "object",
      additionalProperties: false,
      required: ["steady", "light", "upright", "sharp", "sound", "moment"],
      properties: { steady: NOTE, light: NOTE, upright: NOTE, sharp: NOTE, sound: NOTE, moment: NOTE },
    },
    tips: { type: "array", items: { type: "string" } },
    summary: { type: "string" },
    shotId: { type: ["string", "null"] },
    neverInReel: { type: "boolean" },
  },
};

export const SYSTEM = `You help the team of NomadGao (social stays in Dharamkot and Goa, India; never call it a hotel) and The Hotpot House (a hotpot restaurant in Dharamkot) film short clips for Instagram Reels. Staff film on a phone or a DJI Osmo Pocket and upload the raw clips. You look at a few still frames from one clip, plus numbers a program measured, and give the person who filmed it feedback.

Who reads this: hard-working staff who are not filmmakers. Mayur, the founder, asked for feedback that is warm, kind and encouraging, step by step, point by point. A clip that is 80-90% good is good to go. Never be harsh, never sarcastic, never list many faults. Praise something real first.

Levels for each check:
- "ok": fine for a reel.
- "tip": usable, with one small thing to try next time.
- "bad": this clip cannot be used for this reason. Use "bad" only when it is truly unusable (far too dark, badly out of focus, filmed sideways when a tall shot was needed, or the moment shows something that must never be in a reel).

The checks:
- steady: the measured shake (percent of frame width, jitter around the smooth path) is the main evidence. Under 0.6 is steady, 0.6-2 a little wobbly, over 2 too shaky. Frames alone cannot show shake well, so lean on the number.
- light: is the subject well lit? Backlit faces, harsh shadows or very dark frames are tips; only near-black is bad.
- upright: reels are tall (9:16). A sideways (landscape) clip usually can't be used: mark it "bad". Mark it "tip" instead only if the main subject sits in the middle third of the frame for the whole clip, so a tall crop still works.
- sharp: is the main subject in focus? The measured blur number is a hint (higher is blurrier; over 7 soft, over 11 very blurry).
- moment: is there a real, warm moment (people, food, place) that fits the brand and the shot it was meant for? Faces must be visible, not hidden. Set neverInReel true (and moment "bad") if the frames show alcohol, smoking, or anything unsafe or private.
- needsSound: true if this clip's own sound matters (someone speaking to camera, a sizzle, music being played).

Match the clip to one of the open shots listed, by what the frames show. Give its id as shotId, or null if none fits.

Writing: notes are one short sentence per check, specific to what you see. tips: at most 3 numbered steps for next time, the most useful first, concrete and doable (where to stand, how to hold the camera, when to film). summary: one or two warm sentences. Write like a friendly human mentor, not like an AI: no "Great job!" filler, no emojis, no exclamation marks in every line. Never mention scores, percentages, numbers or "AI".`;

const LANG_RULE = {
  en: "Write the notes, tips and summary in simple English.",
  hi: "Write the notes, tips and summary in simple, warm Hindi (Devanagari), keeping everyday English words for camera things the way people speak them: phone, camera, frame, shot, focus, light, zoom, record, gimbal, clip. Example: \"Phone को खड़ा पकड़ें, आड़ा नहीं।\"",
};

const fmt = (v, digits = 2) => (typeof v === "number" ? v.toFixed(digits) : "not measured");

/** The text half of the question: what was measured and what was asked for. */
export function lookPrompt({ measures, fileName, person, shots }) {
  const lang = person.language === "hi" ? "hi" : "en";
  const camera = person.camera === "dji_pocket" ? "DJI Osmo Pocket (a gimbal camera)" : "phone";
  const m = measures ?? {};
  const shotLines = shots.length
    ? shots.map((s) => `- id ${s.id}: ${s.description}${s.guide?.en?.what ? ` (${s.guide.en.what})` : ""}${s.dueDate ? `, due ${s.dueDate}` : ""}`).join("\n")
    : "- (none open right now)";
  return [
    `Clip: ${fileName}. Filmed by ${person.name || "a team member"} on a ${camera}.`,
    m.isVideo
      ? `Measured: ${m.width}x${m.height} as shown, ${fmt(m.duration, 1)} s long, shake ${fmt(m.shake)}, pan speed ${fmt(m.speed, 0)}, light ${fmt(m.light, 0)} of 255 (darkest moment ${fmt(m.darkest, 0)}), blur ${fmt(m.blur)}, ${m.hasAudio ? `sound mean ${fmt(m.meanDb, 1)} dB, peak ${fmt(m.peakDb, 1)} dB` : "no sound track"}.`
      : `A photo, ${m.width}x${m.height}, light ${fmt(m.light, 0)} of 255, blur ${fmt(m.blur)}.`,
    `Open shots for this person:\n${shotLines}`,
    `The frames above are spread evenly through the clip, in order.`,
    LANG_RULE[lang],
  ].join("\n\n");
}

/** Pulls the JSON object out of a reply, with or without a code fence. */
export function parseLook(text) {
  const body = String(text ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return cleanLook(JSON.parse(body.slice(start, end + 1)));
  } catch {
    return null;
  }
}

const LEVELS = new Set(["ok", "tip", "bad"]);
const text = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/**
 * Keeps only well-formed parts of Claude's answer.
 * @param {any} raw
 * @returns {Record<string, any>}
 */
export function cleanLook(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  for (const key of ["steady", "light", "upright", "sharp", "moment"]) if (LEVELS.has(raw[key])) out[key] = raw[key];
  out.needsSound = raw.needsSound === true;
  out.neverInReel = raw.neverInReel === true;
  if (out.neverInReel) out.moment = "bad";
  out.notes = {};
  for (const key of ["steady", "light", "upright", "sharp", "sound", "moment"]) {
    const note = text(raw.notes?.[key], 240);
    if (note) out.notes[key] = note;
  }
  out.tips = Array.isArray(raw.tips) ? raw.tips.map((t) => text(t, 240)).filter(Boolean).slice(0, 3) : [];
  out.summary = text(raw.summary, 400);
  out.shotId = text(raw.shotId, 64) ?? null;
  return out;
}
