// Long videos (YouTube downloads, Riverside recordings) in the media library
// (Mayur, 12 Dec 2026): the robot listens to them in two-minute pieces, turns
// the words into timed sentences, and Reel Studio picks the best moments to
// make reels from. Pure helpers here, so they can be tested; the run is
// checker/long.mjs.

/** A video is "long" when it runs over 3 minutes, or sits in a "Long videos" folder. */
export function isLong(file) {
  if (!String(file.mimeType ?? "").startsWith("video/")) return false;
  const seconds = Number(file.videoMediaMetadata?.durationMillis ?? 0) / 1000;
  return seconds > 180 || /long videos/i.test(String(file.path ?? ""));
}

/** The pieces to listen to: [startSeconds, lengthSeconds], two minutes each. */
export function pieces(totalSeconds, size = 120) {
  const out = [];
  for (let at = 0; at < totalSeconds; at += size) out.push([at, Math.min(size, totalSeconds - at)]);
  return out;
}

/** ffmpeg arguments: one piece of the sound straight from Drive, small mono MP3. */
export function pieceArgs(url, token, at, length, out) {
  return [
    "-hide_banner", "-loglevel", "error", "-y",
    "-ss", String(at), "-t", String(length),
    "-headers", `Authorization: Bearer ${token}\r\n`, "-i", url,
    "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", out,
  ];
}

/**
 * Words with times (ms) into sentences: a sentence ends at . ? ! or ।, at a
 * pause over 0.9 seconds, or past 110 letters. Each: { t, a, b } (text, from, to in ms).
 */
export function toSentences(words) {
  const out = [];
  let cur = null;
  const close = () => {
    if (cur && cur.t.trim()) out.push({ t: cur.t.replace(/\s+/g, " ").trim(), a: cur.a, b: cur.b });
    cur = null;
  };
  for (const w of words) {
    const text = String(w.text ?? "");
    if (!text.trim()) continue;
    if (cur && w.start - cur.b > 900) close();
    if (!cur) cur = { t: "", a: w.start, b: w.end };
    cur.t += (cur.t && !/^[,.?!।]/.test(text) ? " " : "") + text.trim();
    cur.b = w.end;
    if (/[.?!।]$/.test(text.trim()) || cur.t.length > 110) close();
  }
  close();
  return out;
}
