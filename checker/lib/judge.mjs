// Turns what ffmpeg measured (and, when switched on, what Claude saw in the
// frames) into the six checks, a verdict and a score. Pure functions only.
//
// Mayur's rule (11 Dec 2026): be kind. A clip that is 80–90% good is good to
// go. Ask for a reshoot only when the clip cannot be used: too shaky, too
// dark, sideways, out of focus, or something that must never be in a reel.

export const CHECKS = ["steady", "light", "upright", "sharp", "sound", "moment"];

/**
 * Where "fine" ends and "needs a tip" or "can't be used" begins. Tuned on
 * real clips from the Drive library (see checker/README.md). Shake is the
 * camera's jitter as a percent of the frame's width; light is the average
 * brightness 0–255; blur is ffmpeg's blurdetect (higher is blurrier).
 */
export const LIMITS = {
  // Steady clips measured 0.02–0.4, a handheld night walk 1.0, a shaky
  // walk-and-pan 3.2 (26 library clips, 11 Dec 2026).
  shake: { tip: 0.6, bad: 2 },
  speed: { tip: 40 },
  light: { bad: 28, tip: 50, bright: 215 },
  blur: { tip: 7, bad: 11 },
  shortSeconds: 3,
  sound: { peak: -0.5, quiet: -48 },
};

const ORDER = { skip: 0, ok: 1, tip: 2, bad: 3 };
const worst = (a, b) => (ORDER[b] > ORDER[a] ? b : a);

/** What the numbers alone say, check by check: ok, tip, bad, or skip (not measured). */
export function measuredLevels(m) {
  const levels = Object.fromEntries(CHECKS.map((k) => [k, "skip"]));
  if (!m || m.error) return { ...levels, short: false, loud: false, quiet: false };
  if (m.isVideo && typeof m.shake === "number") {
    levels.steady = m.shake >= LIMITS.shake.bad ? "bad" : m.shake >= LIMITS.shake.tip ? "tip" : "ok";
    if (levels.steady === "ok" && typeof m.speed === "number" && m.speed >= LIMITS.speed.tip) levels.steady = "tip";
  }
  if (typeof m.light === "number") {
    levels.light =
      m.light < LIMITS.light.bad ? "bad" : m.light < LIMITS.light.tip || m.light > LIMITS.light.bright ? "tip" : "ok";
  }
  // Mayur: sideways is one of the few reasons to film again. Claude may soften
  // it to a tip when the subject sits in the middle, so a tall crop still works.
  // Photos can be cropped for posters, so only videos are held to "tall".
  if (m.isVideo && m.width && m.height) levels.upright = m.height >= m.width ? "ok" : "bad";
  if (typeof m.blur === "number") levels.sharp = m.blur >= LIMITS.blur.bad ? "bad" : m.blur >= LIMITS.blur.tip ? "tip" : "ok";
  const loud = m.isVideo && typeof m.peakDb === "number" && m.peakDb >= LIMITS.sound.peak;
  const quiet = m.isVideo && m.hasAudio && typeof m.meanDb === "number" && m.meanDb <= LIMITS.sound.quiet;
  if (m.isVideo) levels.sound = loud ? "tip" : "ok";
  return { ...levels, short: !!(m.isVideo && m.duration && m.duration < LIMITS.shortSeconds), loud, quiet };
}

const PENALTY = { skip: 0, ok: 0, tip: 7, bad: 35 };

/**
 * The final level of each check: the worse of the numbers and Claude's look.
 * Claude can add a tip on steadiness or light (a backlit face, say) but only
 * the numbers can call those unusable. For a sideways clip, Claude's "tip"
 * (it can be cropped tall) wins over the numbers' "bad".
 */
export function finalLevels(measured, seen) {
  const out = /** @type {Record<string, string>} */ ({});
  for (const key of CHECKS) {
    let level = measured[key] ?? "skip";
    const look = seen?.[key];
    if (key === "upright") {
      // The shape is a fact: Claude can only soften "sideways" to a tip.
      if (level === "bad" && look === "tip") level = "tip";
    } else if (look && ORDER[look] !== undefined) {
      const capped = (key === "steady" || key === "light") && look === "bad" ? "tip" : look;
      level = worst(level, capped);
    }
    if (key === "sound" && seen?.needsSound && measured.quiet) level = worst(level, "tip");
    out[key] = level;
  }
  return out;
}

/** Score 0–100 and the verdict: good (go), tip (go, with something to try), reshoot. */
export function verdictFrom(levels, { short = false } = {}) {
  let score = 100;
  for (const key of CHECKS) score -= PENALTY[levels[key]] ?? 0;
  if (short) score -= 5;
  score = Math.max(5, Math.min(100, score));
  const bad = CHECKS.some((k) => levels[k] === "bad");
  // "good" means nothing to try; any tip (or a very short clip) is "good to go, one thing to try".
  const verdict = bad ? "reshoot" : short || CHECKS.some((k) => levels[k] === "tip") ? "tip" : "good";
  return { verdict, score: bad ? Math.min(score, 60) : Math.max(score, 80) };
}

// ------------------------------------------------------------------ words when Claude is not switched on
// Plain, kind notes per check and level, for when the robot runs without an
// AI key (or Claude could not answer). Claude writes its own when it can.

const NOTES = {
  en: {
    steady: { ok: "Nice and steady.", tip: "A little wobble. Usable, but steadier is better.", bad: "Too shaky to use. Please film it again." },
    light: { ok: "Good light.", tip: "A bit dark (or too bright) in places.", bad: "Too dark to use. Please film it again with more light." },
    upright: {
      ok: "Filmed tall, just right for reels.",
      tip: "Filmed sideways. We can crop this one, but reels are tall, so hold the camera upright next time.",
      bad: "Filmed sideways, so it won't fit a reel. Please film it again with the camera upright.",
    },
    sharp: { ok: "Sharp and clear.", tip: "A little soft. Tap the subject on the screen before you record.", bad: "Out of focus. Please film it again." },
    sound: { ok: "Sound is fine.", tip: "The sound is too loud and crackles. Move the mic a little away." },
    moment: { ok: "" },
  },
  hi: {
    steady: { ok: "बढ़िया, camera स्थिर है।", tip: "थोड़ा हिल रहा है। चल जाएगा, पर और स्थिर हो तो और अच्छा।", bad: "बहुत हिल रहा है, इसे use नहीं कर सकते। कृपया दोबारा shoot करें।" },
    light: { ok: "रोशनी अच्छी है।", tip: "कहीं-कहीं थोड़ा अँधेरा (या बहुत तेज़ रोशनी) है।", bad: "बहुत अँधेरा है। कृपया ज़्यादा रोशनी में दोबारा shoot करें।" },
    upright: {
      ok: "Clip खड़ी है, reels के लिए बिल्कुल सही।",
      tip: "Clip आड़ा है। इस बार crop हो जाएगी, पर reels खड़ी होती हैं, अगली बार camera खड़ा पकड़ें।",
      bad: "Clip आड़ा है, इसलिए reel में नहीं आएगी। कृपया camera खड़ा पकड़कर दोबारा shoot करें।",
    },
    sharp: { ok: "साफ़ और sharp है।", tip: "थोड़ा धुँधला है। Record से पहले screen पर मुख्य चीज़ को छुएँ।", bad: "Focus में नहीं है। कृपया दोबारा shoot करें।" },
    sound: { ok: "आवाज़ ठीक है।", tip: "आवाज़ बहुत तेज़ है और फट रही है। Mic को थोड़ा दूर रखें।" },
    moment: { ok: "" },
  },
};

const LEVEL_TIPS = {
  en: {
    steady: "Hold the camera with both hands and tuck your elbows in. Walk slowly, knees soft.",
    light: "Face the light: keep the window or the lamp behind you, not behind the people.",
    upright: "Hold the phone tall before you press record.",
    sharp: "Wipe the lens, then tap the main thing on the screen before you record.",
    sound: "Keep fingers off the mic and stay a step back from loud music.",
    short: "Hold each shot for 8–10 seconds, so there is room to cut.",
  },
  hi: {
    steady: "Camera दोनों हाथों से पकड़ें, कोहनियाँ शरीर से सटाकर। धीरे चलें, घुटने थोड़े मोड़कर।",
    light: "रोशनी की तरफ़ मुँह रखें: खिड़की या lamp आपके पीछे हो, लोगों के पीछे नहीं।",
    upright: "Record दबाने से पहले phone खड़ा कर लें।",
    sharp: "Lens पोंछें, फिर record से पहले screen पर मुख्य चीज़ को छुएँ।",
    sound: "Mic पर उँगली न रखें और तेज़ music से एक कदम दूर रहें।",
    short: "हर shot 8–10 second तक रोकें, ताकि edit में जगह रहे।",
  },
};

// The DJI Osmo Pocket has a gimbal: steadiness and "tall" work differently.
const POCKET_TIPS = {
  en: {
    steady: "Let the Pocket's gimbal do the work: hold it low with both hands, keep it in Follow mode, and walk slowly with soft knees.",
    upright: "Switch the Pocket to vertical before you press record.",
  },
  hi: {
    steady: "Pocket के gimbal को काम करने दें: दोनों हाथों से नीचे पकड़ें, Follow mode में रखें, और घुटने मोड़कर धीरे चलें।",
    upright: "Record दबाने से पहले Pocket को vertical में कर लें।",
  },
};

const SUMMARY = {
  en: { good: "Lovely clip, good to go. Thank you!", tip: "Good to go. One small thing to try next time.", reshoot: "Thank you for filming this. This one can't be used, so please try it once more." },
  hi: { good: "बहुत अच्छी clip, बिल्कुल ready है। धन्यवाद!", tip: "Clip ready है। अगली बार बस एक छोटी चीज़ आज़माएँ।", reshoot: "Shoot करने के लिए धन्यवाद। यह clip use नहीं हो पाएगी, कृपया एक बार और try करें।" },
};

/** Notes, tips and a summary from the levels alone. Checks that could not be made are left out. */
export function plainWords(levels, measured, verdict, lang = "en", camera = "phone") {
  const words = NOTES[lang] ?? NOTES.en;
  const checks = CHECKS.filter((k) => levels[k] !== "skip").map((key) => {
    const level = levels[key];
    return { key, ok: level === "ok", note: words[key]?.[level] ?? words[key]?.ok ?? "" };
  });
  const tipWords = { ...(LEVEL_TIPS[lang] ?? LEVEL_TIPS.en), ...(camera === "dji_pocket" ? (POCKET_TIPS[lang] ?? POCKET_TIPS.en) : {}) };
  const tips = CHECKS.filter((k) => levels[k] === "tip" || levels[k] === "bad")
    .map((k) => tipWords[k])
    .filter(Boolean);
  if (measured.short) tips.push(tipWords.short);
  return { checks, tips: tips.slice(0, 3), summary: (SUMMARY[lang] ?? SUMMARY.en)[verdict] };
}

/**
 * One clip's review, from the numbers and (optionally) Claude's look:
 * seen = { steady?, light?, upright?, sharp?, moment?, needsSound?, notes?, tips?, summary?, shotId? }
 */
export function review(measures, seen, lang = "en", { camera = "phone" } = {}) {
  const measured = measuredLevels(measures);
  const levels = finalLevels(measured, seen);
  const { verdict, score } = verdictFrom(levels, { short: measured.short });
  const plain = plainWords(levels, measured, verdict, lang, camera);
  if (!seen) return { verdict, score, ...plain, levels };
  const checks = plain.checks.map((c) => {
    const note = typeof seen.notes?.[c.key] === "string" && seen.notes[c.key].trim() ? seen.notes[c.key].trim() : c.note;
    const level = levels[c.key];
    return { key: c.key, ok: level === "ok" || level === "skip", note };
  });
  const tips = Array.isArray(seen.tips) && seen.tips.length ? seen.tips.slice(0, 3) : plain.tips;
  const summary = typeof seen.summary === "string" && seen.summary.trim() ? seen.summary.trim() : plain.summary;
  return { verdict, score, checks, tips, summary, levels };
}
