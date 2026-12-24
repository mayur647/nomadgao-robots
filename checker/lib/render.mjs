// Spark's cutting room: how the robot turns an approved script, voice, music
// and clips into a video (and a cover), with ffmpeg. Pure helpers here (sizes,
// timings, text, ffmpeg arguments) so they can be tested; the run is
// checker/render.mjs.

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Type for the robot's videos, covers and slides (Mayur chose this pair, 12 Dec 2026):
// Anton, the posters' title font, in capitals for covers and a post's first
// slide; Poppins for captions, subtitles and Hindi (it has both alphabets).
// Both are free (SIL Open Font License) and kept in checker/fonts, so nothing
// is installed. If a file is ever missing, DejaVu stands in.
const DEJAVU = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
const here = (file) => fileURLToPath(new URL(`../fonts/${file}`, import.meta.url));
const pick = (file) => (existsSync(here(file)) ? here(file) : DEJAVU);
export const FONT = pick("Poppins-SemiBold.ttf");
export const DISPLAY_FONT = pick("Anton-Regular.ttf");
/** Hindi (Devanagari) words: Poppins draws both the Hindi and the English letters. */
export const HINDI_FONT = pick("Poppins-SemiBold.ttf");
export const HINDI_DISPLAY_FONT = pick("Poppins-Bold.ttf");

const isHindi = (text) => /[\u0900-\u097F]/.test(String(text));

/** The font that can draw these words; `big` for cover and hook words. */
export const fontFor = (text, big = false) => (isHindi(text) ? (big ? HINDI_DISPLAY_FONT : HINDI_FONT) : big ? DISPLAY_FONT : FONT);

/**
 * Cover and hook words: in capitals, like the posters' titles (Anton is drawn
 * for capitals), broken into balanced lines. Hindi is left as it is.
 */
export function bigWords(text, width) {
  const t = String(text);
  return wrap(isHindi(t) ? t : t.toLocaleUpperCase("en-IN"), width);
}

/** Where the font files are, for ffmpeg's subtitle renderer. */
export const FONTS_DIR = fileURLToPath(new URL("../fonts/", import.meta.url));

const assColour = (alpha) => `&H${Math.round((1 - alpha) * 255).toString(16).padStart(2, "0").toUpperCase()}101214`;
const assTime = (t) => {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000), m = Math.floor(cs / 6000) % 60, sec = Math.floor(cs / 100) % 60, c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
};

/**
 * Hindi words as a subtitle file for ffmpeg's subtitle renderer (libass), which
 * joins Hindi letters properly (फिर, स्टाफ़, प्रिय); ffmpeg's plain text drawing
 * does not. Same look as `words()`: white Poppins, centred, one soft box.
 */
export function hindiAss({ text, size, at, frame, box = 0.5, bold = false, start = 0, end = 36000, cream = false }) {
  const clean = String(text).replace(/[{}\\]/g, "").split("\n").join("\\N");
  // The manifesto look (Mayur, 13 Dec 2026): a white box, dark words, one key word in NomadGao green.
  const body = cream ? withKeyWord(clean) : clean;
  return [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${frame.w}`, `PlayResY: ${frame.h}`, "WrapStyle: 2", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    // libass sizes type by Poppins' whole line height (1.762 of its em), ffmpeg's text drawing by the em: match them.
    `Style: W,${bold ? "Poppins" : "Poppins SemiBold"},${Math.round(size * 1.762)},${cream ? "&H00171A1D" : "&H00FFFFFF"},&H00FFFFFF,&HFF000000,${cream ? "&H00FFFFFF" : assColour(box)},${bold ? -1 : 0},0,0,0,100,100,0,0,4,${Math.round(size * 0.4)},0,5,0,0,0,1`,
    "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    `Dialogue: 0,${assTime(start)},${assTime(end)},W,,0,0,0,,{\\pos(${Math.round(frame.w / 2)},${Math.round(frame.h * at)})}${body}`,
    "",
  ].join("\n");
}

/**
 * The spoken look (Mayur, 24 Dec 2026, after the Edge City reel: "The text should be bigger. There
 * should be a highlight on each word as it is spoken… green highlight, white text, black background…
 * bigger font, please."). Up to 3 words in bold white on black boxes; the word being said sits on a
 * green box. The words share out the piece's spoken time by their letters, and the last word stays
 * green to the end of the piece.
 */
export const SPOKEN_GREEN = "&H3CC84E&"; // #4EC83C, as ASS (BGR)
export function spokenAss({ text, size, at, frame, start = 0, end = 36000, until = /** @type {number | null} */ (null) }) {
  const ws = String(text).replace(/[{}\\]/g, "").split(" ").filter(Boolean).map((w) => w.toLocaleUpperCase("en-IN"));
  const fs = Math.round(size * 1.762);
  const speakEnd = Math.min(end, until ?? end);
  const lens = ws.map((w) => Math.max(1, [...w.replace(/[.,:;!?…।"'()]/g, "")].length));
  const all = lens.reduce((a, b) => a + b, 0) || 1;
  const pos = `{\\pos(${Math.round(frame.w / 2)},${Math.round(frame.h * at)})}`;
  const events = [];
  let t = start;
  ws.forEach((_, j) => {
    const a = t;
    t += ((speakEnd - start) * lens[j]) / all;
    const b = j === ws.length - 1 ? end : t;
    const body = ws.map((w, k) => (k === j ? `{\\3c${SPOKEN_GREEN}}${w}{\\3c&H000000&}` : w)).join(" ");
    events.push(`Dialogue: 0,${assTime(a)},${assTime(Math.max(a + 0.05, b))},S,,0,0,0,,${pos}${body}`);
  });
  return [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${frame.w}`, `PlayResY: ${frame.h}`, "WrapStyle: 0", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    // BorderStyle 3: each word on its own opaque box, the box in the outline colour (black, or green for the word being said).
    `Style: S,Poppins,${fs},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,3,${Math.round(size * 0.28)},0,5,60,60,0,1`,
    "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events,
    "",
  ].join("\n");
}

/** Words that never carry the green: the small ones. */
const PLAIN = new Set("a an the and or but to of in on at for with by from is was were be been am are my his her your our their i you he she we they it its me him us that this there as so not no just about into than then over can will would could have had has do did does very also really even get got go went come came".split(" "));
const GREEN = "{\\c&H4C8A1F&}"; // NomadGao green #1F8A4C, as ASS (BGR)

/** Which word of a caption turns green: the longest one that isn't a small word; none if all are small. */
export function keyWord(text) {
  const ws = String(text).split(" ");
  let best = -1, len = 0;
  ws.forEach((w, i) => {
    const core = w.replace(/[.,:;!?…।"'()]/g, "");
    if (!core || PLAIN.has(core.toLowerCase())) return;
    if ([...core].length >= len) { best = i; len = [...core].length; }
  });
  return best;
}

/** The caption with its key word wrapped in a green colour tag. */
export function withKeyWord(text) {
  const ws = String(text).split(" ");
  const k = keyWord(text);
  if (k < 0) return text;
  const m = ws[k].match(/^(.*?)([.,:;!?…।"']*)$/);
  ws[k] = `${GREEN}${m ? m[1] : ws[k]}{\\c}${m ? m[2] : ""}`;
  return ws.join(" ");
}

/**
 * The words on a frame, centred at `at` (a fraction of the height): white in a
 * soft dark box, the box padding about half the type size and the line gap set
 * per font, so every size keeps the same proportions. Hindi (`text` given)
 * goes through the subtitle renderer instead; then `file` is the subtitle
 * file to write first, as [path, contents].
 */
export function words({ fontFile, textFile, text = /** @type {string | null} */ (null), size, at, frame, box = 0.5, start = /** @type {number | null} */ (null), end = /** @type {number | null} */ (null), cream = false, spoken = false, until = /** @type {number | null} */ (null) }) {
  if (text && spoken) {
    const path = `${textFile}.ass`;
    return { filter: `ass=${path}:fontsdir=${FONTS_DIR}`, file: [path, spokenAss({ text, size, at, frame, start: start ?? 0, end: end ?? 36000, until })] };
  }
  // Hindi always goes through the subtitle renderer; so do captions in the manifesto look (one word in green).
  if (text && (isHindi(text) || cream)) {
    const path = `${textFile}.ass`;
    return {
      filter: `ass=${path}:fontsdir=${FONTS_DIR}`,
      file: [path, hindiAss({ text, size: Math.round(size * (fontFile.includes("Anton") ? 0.74 : 1)), at, frame, box, bold: /Poppins-Bold|Anton/.test(fontFile), start: start ?? 0, end: end ?? 36000, cream })],
    };
  }
  const gap = Math.round(size * (fontFile.includes("Poppins") ? 0.02 : fontFile.includes("Anton") ? -0.16 : 0.2));
  const pad = Math.round(size * 0.48);
  const enable = start === null ? "" : `:enable='between(t,${start.toFixed(2)},${end.toFixed(2)})'`;
  return {
    filter: `drawtext=fontfile=${fontFile}:textfile=${textFile}:fontsize=${size}:fontcolor=${cream ? "0x1D1A17" : "white"}:line_spacing=${gap}:box=1:boxcolor=${cream ? "0xFFFFFF@1" : `0x141210@${box}`}:boxborderw=${pad}:x=(w-text_w)/2:y=h*${at}-text_h/2${enable}`,
    file: null,
  };
}

/** ffmpeg arguments, with any subtitle files they need to find on disk. */
const withFiles = (args, parts) => Object.assign(args, { files: parts.filter((p) => p?.file).map((p) => p.file) });

/** Frame size: a reel is tall, a YouTube video wide. */
export const size = (format) => (format === "youtube" ? { w: 1920, h: 1080 } : { w: 1080, h: 1920 });

/**
 * How long each clip plays, in seconds: from its line's start to the next
 * line's start, so the picture changes as the voice moves on. The first starts
 * at 0, the last runs to the end of the voice plus a short tail.
 */
export function segmentSeconds(timings, voiceMs, tailMs = 700) {
  const n = timings.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const from = i === 0 ? 0 : timings[i][0];
    const to = i === n - 1 ? Math.max(voiceMs ?? timings[i][1], timings[i][1]) + tailMs : timings[i + 1][0];
    out.push(Math.max(0.8, (to - from) / 1000));
  }
  return out;
}

function greedy(words, width) {
  const lines = [];
  let line = "";
  for (const w of words) {
    if (!line) line = w;
    else if ((line + " " + w).length <= width) line += " " + w;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Words broken into short lines for the screen (no line longer than `width`
 * letters), balanced: as few lines as the width allows, but as even as they
 * can be, so a last line is never one lonely word.
 */
export function wrap(text, width) {
  const words = String(text).replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines = greedy(words, width);
  let best = lines;
  const longest = Math.max(0, ...words.map((w) => w.length));
  for (let w = width - 1; w >= longest; w--) {
    const tryLines = greedy(words, w);
    if (tryLines.length !== lines.length) break;
    best = tryLines;
  }
  return best.join("\n");
}

// ------------------------------------------------------------------ words on screen
// The manifesto recipe (docs/manifesto-recipe.md): "up to 5 words at a time in
// a cream box, never over a face, kept in the middle safe area". Since 13 Dec
// 2026: a white box with one key word in NomadGao green, the size Mayur chose.

/** Notes in brackets ("[he sings]") are never shown or spoken. */
export const unbracket = (t) => String(t).replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();

/**
 * A line in pieces of at most `max` words, broken where he takes a breath
 * (after a comma, full stop or "…") when it can be, so "a key card" is never
 * split in two; otherwise as even as they can be.
 */
export function chunkWords(text, max = 5) {
  const w = unbracket(text).split(" ").filter(Boolean);
  if (!w.length) return [];
  const out = [];
  let cur = [];
  w.forEach((word, i) => {
    cur.push(word);
    const left = w.length - i - 1;
    const breath = /[,.;:!?…।—]$/.test(word);
    if (cur.length >= max || (breath && cur.length >= 2 && left !== 1)) {
      out.push(cur.join(" "));
      cur = [];
    }
  });
  if (cur.length) {
    // A lonely last word joins the piece before it, if that still fits.
    if (cur.length === 1 && out.length && out[out.length - 1].split(" ").length < max) out[out.length - 1] += ` ${cur[0]}`;
    else out.push(cur.join(" "));
  }
  return out;
}

/**
 * When each piece is on screen, in seconds from the start of its segment: the
 * line's spoken time shared out by letters, each piece staying up until the
 * next begins, the last until the segment ends.
 */
export function chunkTimes(chunks, speakFrom, speakTo, segmentEnd) {
  const lens = chunks.map((c) => Math.max(1, c.replace(/\s/g, "").length));
  const all = lens.reduce((a, b) => a + b, 0);
  const span = Math.max(0.1, speakTo - speakFrom);
  let at = Math.max(0, speakFrom);
  return chunks.map((c, i) => {
    const a = at;
    at += (span * lens[i]) / all;
    const b = i === chunks.length - 1 ? segmentEnd : at;
    return { text: c, a: +a.toFixed(2), b: +Math.max(a + 0.3, b).toFixed(2), until: +at.toFixed(2) };
  });
}

/**
 * The ffmpeg arguments for one segment: the clip scaled and cropped to fill
 * the frame (a photo held still), cut to its length, silent, with the line's
 * words in a solid box in the safe middle of the frame (y 250 to 1480 on a
 * reel, so Instagram's buttons never cover them).
 */
export function segmentArgs({ input, isVideo, seconds, startAt, format, textFile, text: say = /** @type {string | null} */ (null), out, slow = 1, fontFile = FONT, captions = /** @type {{file: string, text: string, a: number, b: number, until?: number}[] | null} */ (null) }) {
  const { w, h } = size(format);
  const reel = format !== "youtube";
  const fontSize = reel ? 58 : 54;
  const fill = `${slow > 1 ? `setpts=${slow.toFixed(3)}*PTS,` : ""}scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,fps=30`;
  // Up to 3 words at a time, big white on black, the word being said in green (the spoken look, 24 Dec 2026;
  // it replaced the 40 px white-box manifesto look). About 57 px type (100 in the subtitle renderer) on a 1080-wide reel.
  const caps = captions?.length
    ? captions.map((c) => words({ fontFile, textFile: c.file, text: c.text, size: reel ? 57 : 46, at: reel ? 0.64 : 0.82, frame: { w, h }, start: c.a, end: c.b, until: c.until ?? null, spoken: true }))
    : [];
  const part = !caps.length && textFile ? words({ fontFile, textFile, text: say, size: fontSize, at: reel ? 0.66 : 0.82, frame: { w, h }, box: 0.55 }) : null;
  const all = part ? [part] : caps;
  const text = all.map((p) => `,${p.filter}`).join("");
  const source = isVideo
    ? ["-ss", String(Math.max(0, startAt ?? 0.3)), "-t", (seconds / slow + 0.1).toFixed(3), "-i", input]
    : ["-loop", "1", "-t", seconds.toFixed(3), "-i", input];
  return withFiles([
    "-y", "-v", "error", ...source,
    "-vf", `${fill}${text},format=yuv420p`,
    "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-t", seconds.toFixed(3),
    out,
  ], all);
}

/** A clip shorter than its line is slowed down to fit, never looped: how much to stretch. */
export function stretch(clipSeconds, needSeconds) {
  if (!clipSeconds || clipSeconds >= needSeconds) return 1;
  return Math.min(2.5, needSeconds / Math.max(0.5, clipSeconds));
}

/**
 * The final mix: the joined picture, the voice, and (with music) the music
 * quietly under it, fading out at the end. `music` null = voice only.
 */
export function mixArgs({ video, voice, music, seconds, out }) {
  const fade = Math.max(0, seconds - 2.2).toFixed(2);
  if (!music)
    return ["-y", "-v", "error", "-i", video, "-i", voice, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-t", seconds.toFixed(3), "-movflags", "+faststart", out];
  return [
    "-y", "-v", "error", "-i", video, "-i", voice, "-i", music,
    "-filter_complex",
    // The manifesto recipe: music at 0.32, dipping under the voice (sidechain, threshold 0.02, ratio 5); in over 0.4 s, out over 2.2 s.
    `[1:a]asplit=2[v][sc];[2:a]volume=0.32,afade=t=in:d=0.4,afade=t=out:st=${fade}:d=2.2[m0];[m0][sc]sidechaincompress=threshold=0.02:ratio=5:attack=20:release=400[m];[v][m]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[a]`,
    "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-t", seconds.toFixed(3), "-movflags", "+faststart", out,
  ];
}

/** The cover (reel, tall) or thumbnail (YouTube, wide): one frame, the words big in a box in the upper middle. */
export function coverArgs({ input, isVideo, format, textFile, text: say = /** @type {string | null} */ (null), out, fontFile = DISPLAY_FONT }) {
  // Anton runs big; anything else (Hindi in Poppins, or the stand-in) a quarter smaller.
  const reel = format !== "youtube";
  const { w, h } = reel ? { w: 1080, h: 1920 } : { w: 1280, h: 720 };
  const fontSize = reel ? 132 : 112;
  // A reel's cover is shown cropped to 3:4 on the profile grid: keep the words inside y 240 to 1680.
  const part = words({ fontFile, textFile, text: say, size: fontFile.includes("Anton") ? fontSize : Math.round(fontSize * 0.74), at: reel ? 0.42 : 0.5, frame: { w, h }, box: 0.5 });
  return withFiles([
    "-y", "-v", "error", ...(isVideo ? ["-ss", "1.0"] : []), "-i", input,
    "-frames:v", "1",
    "-vf",
    `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},eq=brightness=-0.05,${part.filter}`,
    "-q:v", "2", out,
  ], [part]);
}

/** A file name for Drive: the title, safe letters only. */
export function driveName(title, what, ext) {
  const safe = String(title).replace(/[^\p{L}\p{N} _-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 60) || "Spark";
  return `${safe} - ${what}.${ext}`;
}

/**
 * One slide of an Instagram post (1080x1350): the photo (or a video's frame)
 * filling the frame, and its words, if any, in a box. Slide 1's words are the
 * hook, bigger and higher; later slides sit lower, clear of the faces.
 */
export function slideArgs({ input, isVideo, textFile, text: say = /** @type {string | null} */ (null), out, first = false, fontFile = first ? DISPLAY_FONT : FONT }) {
  const fill = "scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350";
  const part = textFile
    ? words({ fontFile, textFile, text: say, size: first ? (fontFile.includes("Anton") ? 112 : 80) : 52, at: first ? 0.4 : 0.8, frame: { w: 1080, h: 1350 }, box: 0.5 })
    : null;
  const text = part ? `,${part.filter}` : "";
  return withFiles(["-y", "-v", "error", ...(isVideo ? ["-ss", "1.0"] : []), "-i", input, "-frames:v", "1", "-vf", `${fill}${text}`, "-q:v", "2", out], [part]);
}

/**
 * A moment of a long video as a reel: the piece from Drive (seeking, so the
 * whole file is never downloaded), a wide picture centred over a blurred copy
 * of itself to fill the tall frame, the speaker's own sound evened out, and
 * each sentence as a subtitle while it is spoken. `subs`: [{ file, text, a, b, font }]
 * with a and b in seconds from the moment's start.
 */
export function momentArgs({ url, token, startSeconds, seconds, subs, out }) {
  const fit =
    "[0:v]split=2[bg][fg];[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:2,eq=brightness=-0.12[b];" +
    "[fg]scale=1080:1920:force_original_aspect_ratio=decrease[f];[b][f]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30";
  const parts = subs.map((s) =>
    words({ fontFile: s.font, textFile: s.file, text: s.text ?? null, size: 52, at: 0.74, frame: { w: 1080, h: 1920 }, box: 0.55, start: s.a, end: s.b }),
  );
  const text = parts.map((p) => `,${p.filter}`).join("");
  return withFiles([
    "-y", "-v", "error",
    "-ss", startSeconds.toFixed(2), "-t", seconds.toFixed(2),
    ...(token ? ["-headers", `Authorization: Bearer ${token}\r\n`] : []), "-i", url,
    "-filter_complex", `${fit}${text},format=yuv420p[v];[0:a]loudnorm=I=-16:TP=-1.5:LRA=11[a]`,
    "-map", "[v]", "-map", "[a]",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-c:a", "aac", "-b:a", "160k",
    "-movflags", "+faststart", out,
  ], parts);
}

// ------------------------------------------------------------------ the brand's mark
// Mayur, 12 Dec 2026: "the logo became the center point without becoming the
// center point". So the mark is a signature, never a stamp: one colour
// (white, with a soft shadow so it reads on any picture), small, always in the
// same place for each kind of piece, and on video only at the end:
//   reel or video: fades in over the last 2.2 seconds, centred near the top
//   cover: centred near the foot, inside the profile grid's crop
//   post: on the last slide, bottom right
// Personal pieces carry no mark.

export const MARKS = {
  nomadgao: { file: "nomadgao-wordmark-white.png", video: 230, cover: 230, slide: 190 },
  hotpot: { file: "hotpot-house-mark-white.png", video: 116, cover: 116, slide: 96 },
};

/** Which mark an account signs with; null for his personal account. */
export function markFor(account) {
  if (account === "hotpot-house") return "hotpot";
  if (String(account ?? "").startsWith("nomadgao")) return "nomadgao";
  return null;
}

/** The mark scaled, a little see-through, and its soft shadow: [m] and [sh] from input `i`. */
function markLayers(i, width, fade) {
  const f = fade ? `,fade=t=in:st=${fade.at.toFixed(2)}:d=0.6:alpha=1` : "";
  return `[${i}:v]scale=${width}:-1,format=rgba,colorchannelmixer=aa=0.92${f},split[m][s];[s]colorchannelmixer=rr=0:gg=0:bb=0:aa=0.38,boxblur=6:1[sh]`;
}

/** Where the mark goes on a still: the cover (centred, near the foot) or a post slide (bottom right). */
export function markPlace(kind, format) {
  if (kind === "slide") return { x: "W-w-56", y: "H-h-56" };
  if (format === "youtube") return { x: "W-w-64", y: "H-h-56" };
  // A reel's cover shows cropped to 3:4 on the profile grid (y 240 to 1680): the mark sits just inside its foot.
  return { x: "(W-w)/2", y: "1560-h" };
}

/** ffmpeg arguments: a still (cover or slide) signed with the mark. */
export function markImageArgs({ image, mark, width, place, out }) {
  return [
    "-y", "-v", "error", "-i", image, "-i", mark,
    "-filter_complex", `${markLayers(1, width)};[0:v][sh]overlay=${place.x}+2:${place.y}+3[b];[b][m]overlay=${place.x}:${place.y}`,
    "-frames:v", "1", "-q:v", "2", out,
  ];
}

/** ffmpeg arguments: a video signed off with the mark, fading in over its last 2.2 seconds. Sound is kept as it is. */
export function markVideoArgs({ video, mark, width, seconds, out, hasAudio = true }) {
  const at = Math.max(0, seconds - 2.2);
  const y = "H*0.13";
  return [
    "-y", "-v", "error", "-i", video, "-loop", "1", "-t", seconds.toFixed(2), "-i", mark,
    "-filter_complex",
    `${markLayers(1, width, { at })};[0:v][sh]overlay=(W-w)/2+2:${y}+3:enable='gte(t,${at.toFixed(2)})'[b];[b][m]overlay=(W-w)/2:${y}:enable='gte(t,${at.toFixed(2)})',format=yuv420p[v]`,
    "-map", "[v]", ...(hasAudio ? ["-map", "0:a", "-c:a", "copy"] : []),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-t", seconds.toFixed(2), "-movflags", "+faststart", out,
  ];
}
