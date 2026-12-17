// The two emails the robot sends, in the person's language (English, or Hindi
// in the same mix the app's filming guides use): the morning shot list, and
// feedback on new clips. Each comes as { subject, html, text }. Pure functions.
//
// Tone (Mayur, 11 Dec 2026): warm, encouraging, step by step. Never harsh.

const APP = "https://reel-studio-lac.vercel.app";

const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export const folderUrl = (id) => `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`;
const firstName = (name) => String(name ?? "").trim().split(/\s+/)[0] || "there";

// ------------------------------------------------------------------ camera tips
export const CAMERA_TIPS = {
  phone: {
    en: [
      "Hold the phone tall, not sideways.",
      "Wipe the lens with a soft cloth first.",
      "Both hands, elbows tucked in. Move slowly.",
      "Tap the main thing on the screen so it is sharp. Don't zoom: step closer.",
      "Press record, count to 2, then begin. Count to 2 again before you stop.",
      "Keep the camera's location setting on, and upload straight to Drive (not through WhatsApp), so Spark knows where each clip is from.",
    ],
    hi: [
      "Phone को खड़ा पकड़ें, आड़ा नहीं।",
      "पहले lens को मुलायम कपड़े से पोंछ लें।",
      "दोनों हाथ, कोहनियाँ शरीर से सटाकर। धीरे-धीरे चलें।",
      "Screen पर मुख्य चीज़ को छुएँ ताकि वह sharp रहे। Zoom न करें, खुद पास जाएँ।",
      "Record दबाएँ, 2 तक गिनें, फिर शुरू करें। रोकने से पहले भी 2 तक गिनें।",
      "Camera में location setting चालू रखें, और clips सीधे Drive में डालें (WhatsApp से नहीं), ताकि Spark को पता चले कि clip कहाँ की है।",
    ],
  },
  dji_pocket: {
    en: [
      "Turn the screen to portrait before you record, so the clip comes out tall (9:16).",
      "Use 4K or 1080p at 30 fps for normal shots; 60 fps only for moments we may slow down.",
      "Follow mode for walking and people; Tilt Locked for calm, still scenes. Avoid FPV mode: it tips the horizon.",
      "Double-press the trigger to bring the camera back to centre before every shot.",
      "Walk slowly with soft knees, Pocket at chest height, both hands on it. Let the gimbal do the work.",
      "To follow a person, double-tap their face on the screen (ActiveTrack). Keep fingers off the mic.",
    ],
    hi: [
      "Record से पहले screen को portrait (खड़ा) घुमा दें, ताकि clip खड़ी (9:16) आए।",
      "आम shots के लिए 4K या 1080p, 30 fps। 60 fps सिर्फ़ उन पलों के लिए जिन्हें slow करना हो।",
      "चलते समय और लोगों के लिए Follow mode; शांत, स्थिर scene के लिए Tilt Locked। FPV mode न लें, उसमें horizon टेढ़ा होता है।",
      "हर shot से पहले trigger दो बार दबाकर camera को बीच में ले आएँ।",
      "धीरे चलें, घुटने थोड़े मोड़कर, Pocket छाती की ऊँचाई पर, दोनों हाथों से। बाकी काम gimbal करेगा।",
      "किसी व्यक्ति को follow करना हो तो screen पर उनके चेहरे को दो बार tap करें (ActiveTrack)। Mic पर उँगली न रखें।",
    ],
  },
};

// ------------------------------------------------------------------ words
const W = {
  en: {
    hello: (n) => `Good morning, ${n}! ☀️`,
    morningSubject: (n) => (n ? `Today's shots: ${n} to film 🎬` : "Good morning from Reel Studio ☀️"),
    intro: "Here is what to film today. Take your time: a steady, well-lit clip is worth more than many rushed ones.",
    noShots: "Nothing on the shot list today. If you see any of these moments, grab them: real guests, real moments.",
    evergreen: [
      "Someone pouring chai or coffee, close up",
      "The kitchen at work: steam, chopping, a pot being served",
      "A guest working with the view behind them",
      "The valley or the sea at golden hour (the last hour before sunset)",
      "Friends laughing at a table (ask first, faces uncovered)",
    ],
    due: { today: "Today", tomorrow: "Tomorrow", late: "Still to film", any: "When you can" },
    where: "Where", light: "Light", angle: "Camera", frame: "Frame", move: "Move", length: "How long", avoid: "Keep out",
    guide: "Open the step-by-step guide", example: "See an example",
    upload: "Put your clips here, just as they are (no filter, no music, no edit):",
    uploadLink: "Open the Drive folder",
    tipsTitle: (cam) => (cam === "dji_pocket" ? "DJI Pocket reminders" : "Phone reminders"),
    overnight: "Feedback on clips you sent earlier",
    thanks: "Thank you! Every clip helps.",
    sign: "Reel Studio, for Mayur",
    feedbackSubject: (n) => `Feedback on your ${n} new ${n === 1 ? "clip" : "clips"} 🎬`,
    feedbackHello: (n) => `Hi ${n}! Thank you for the new clips. Here is what I saw, clip by clip.`,
    unknownSubject: (n) => `${n} new ${n === 1 ? "clip" : "clips"}: couldn't tell who filmed them`,
    unknownHello: (n) => `Hi ${n}, these clips came into the upload folders and I couldn't tell who filmed them, so the feedback comes to you. To fix this, add the person in Settings → People with the Google account they upload from.`,
    verdict: { good: "✅ Good to go", tip: "👍 Good to go, one thing to try", reshoot: "🔁 Please film this one again" },
    checkNames: { steady: "Steady", light: "Light", upright: "Upright", sharp: "Sharp", sound: "Sound", moment: "The moment" },
    nextTime: "Next time",
    forShot: "For the shot",
    openApp: "See it in Reel Studio",
    keepGoing: "Keep going: you're getting better with every shoot. 🙌",
    previewFor: (n, e) => `Preview: this email would go to ${n} (${e}). It comes to you while the team's emails are switched off in Settings → 🎬 Checker.`,
    asksTitle: "Two things to look out for today",
    testimonial:
      "🎤 A happy guest? Ask if they'd say a few lines on camera about their stay or their meal. Always ask first. Film them tall, close, somewhere quiet with good light, 15 to 30 seconds. Good questions: What made you come? What will you remember?",
    guest: "⭐ An interesting guest (a chef, an artist, a founder, a teacher, a traveller with a story)? Talk to them a little. If they're happy for Mayur to know, tell him in one minute:",
    guestLink: "Tell Mayur about a guest",
  },
  hi: {
    hello: (n) => `सुप्रभात, ${n}! ☀️`,
    morningSubject: (n) => (n ? `आज के shots: ${n} shoot करने हैं 🎬` : "Reel Studio की ओर से सुप्रभात ☀️"),
    intro: "आज यह shoot करना है। आराम से करें: एक स्थिर, अच्छी रोशनी वाली clip जल्दबाज़ी की कई clips से बेहतर है।",
    noShots: "आज की list में कोई shot नहीं है। अगर इनमें से कोई पल दिखे, तो ले लें: असली मेहमान, असली पल।",
    evergreen: [
      "कोई chai या coffee डालते हुए, पास से",
      "Kitchen में काम: भाप, सब्ज़ी कटती हुई, pot परोसा जाता हुआ",
      "कोई मेहमान काम करते हुए, पीछे view के साथ",
      "Golden hour (सूरज ढलने से पहले का आख़िरी घंटा) में घाटी या समुद्र",
      "Table पर हँसते दोस्त (पहले पूछ लें, चेहरे खुले हों)",
    ],
    due: { today: "आज", tomorrow: "कल", late: "अभी बाकी है", any: "जब समय मिले" },
    where: "कहाँ", light: "रोशनी", angle: "Camera", frame: "Frame", move: "कैसे चलाएँ", length: "कितनी देर", avoid: "Frame में न आए",
    guide: "पूरी guide खोलें", example: "Example देखें",
    upload: "अपनी clips यहाँ डालें, जैसी हैं वैसी ही (कोई filter, music या edit नहीं):",
    uploadLink: "Drive folder खोलें",
    tipsTitle: (cam) => (cam === "dji_pocket" ? "DJI Pocket के लिए याद रखें" : "Phone के लिए याद रखें"),
    overnight: "पहले भेजी clips पर feedback",
    thanks: "धन्यवाद! हर clip काम आती है।",
    sign: "Reel Studio, Mayur की ओर से",
    feedbackSubject: (n) => `आपकी ${n} नई clips पर feedback 🎬`,
    feedbackHello: (n) => `नमस्ते ${n}! नई clips के लिए धन्यवाद। हर clip के बारे में मैंने यह देखा:`,
    unknownSubject: (n) => `${n} नई clips: पता नहीं चला किसने shoot कीं`,
    unknownHello: (n) => `नमस्ते ${n}, ये clips upload folders में आईं, पर पता नहीं चला किसने shoot कीं, इसलिए feedback आपको आ रहा है।`,
    verdict: { good: "✅ बिल्कुल ready", tip: "👍 Ready है, बस एक चीज़ आज़माएँ", reshoot: "🔁 कृपया यह दोबारा shoot करें" },
    checkNames: { steady: "स्थिर", light: "रोशनी", upright: "खड़ा", sharp: "साफ़", sound: "आवाज़", moment: "पल" },
    nextTime: "अगली बार",
    forShot: "Shot",
    openApp: "Reel Studio में देखें",
    keepGoing: "ऐसे ही करते रहें: हर shoot के साथ आप और बेहतर हो रहे हैं। 🙌",
    previewFor: (n, e) => `Preview: यह email ${n} (${e}) को जाती। जब तक Settings → 🎬 Checker में team की emails बंद हैं, यह आपको आती है।`,
    asksTitle: "आज इन दो चीज़ों पर ध्यान दें",
    testimonial:
      "🎤 कोई मेहमान खुश है? पूछें कि क्या वे camera पर अपने stay या खाने के बारे में दो-तीन lines बोलेंगे। हमेशा पहले पूछें। Phone खड़ा, पास से, शांत जगह और अच्छी रोशनी में, 15 से 30 सेकंड। अच्छे सवाल: आप यहाँ क्यों आए? आपको क्या याद रहेगा?",
    guest: "⭐ कोई दिलचस्प मेहमान (chef, artist, founder, teacher, या कोई कहानी वाला traveller)? उनसे थोड़ी बात करें। अगर उन्हें ठीक लगे कि Mayur को पता चले, तो एक मिनट में बताएँ:",
    guestLink: "Mayur को मेहमान के बारे में बताएँ",
  },
};

const words = (lang) => W[lang] ?? W.en;

// ------------------------------------------------------------------ layout
const STYLE = {
  body: "margin:0;padding:0;background:#f4ecdf;",
  wrap: "max-width:560px;margin:0 auto;padding:20px 16px;font-family:Arial,Helvetica,sans-serif;font-size:17px;line-height:1.5;color:#2b2520;",
  card: "background:#fffaf2;border:1px solid #e6dccb;border-radius:14px;padding:16px;margin:0 0 14px;",
  h1: "font-size:22px;margin:0 0 10px;",
  h2: "font-size:19px;margin:0 0 8px;",
  soft: "color:#6b6157;font-size:15px;",
  btn: "display:inline-block;background:#2f5d50;color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:10px;font-weight:bold;font-size:16px;margin:4px 0;",
  btnSoft: "display:inline-block;background:#e9dfcf;color:#2b2520;text-decoration:none;padding:12px 18px;border-radius:10px;font-size:16px;margin:4px 0;",
  banner: "background:#fff1c2;border:1px solid #e8cf73;border-radius:12px;padding:12px;margin:0 0 14px;font-size:15px;",
};

function page(inner, preview) {
  return `<!doctype html><html><body style="${STYLE.body}"><div style="${STYLE.wrap}">${
    preview ? `<div style="${STYLE.banner}">${esc(preview)}</div>` : ""
  }${inner}</div></body></html>`;
}

const list = (items, ordered = false) =>
  items.length
    ? `<${ordered ? "ol" : "ul"} style="margin:6px 0 0;padding-left:22px;">${items.map((i) => `<li style="margin:0 0 6px;">${esc(i)}</li>`).join("")}</${ordered ? "ol" : "ul"}>`
    : "";

// ------------------------------------------------------------------ the morning email
/** When a shot is due, as a word. */
export function dueWord(dueDate, today, lang = "en") {
  const w = words(lang).due;
  if (!dueDate) return w.any;
  if (dueDate < today) return w.late;
  if (dueDate === today) return w.today;
  const t = new Date(`${today}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return dueDate === t.toISOString().slice(0, 10) ? w.tomorrow : dueDate;
}

/**
 * The shots that go in today's email: late ones, today's and tomorrow's, and undated ones.
 * @param {Array<Record<string, any>>} shots
 * @param {string | null} personId
 * @param {string} today
 * @returns {Array<Record<string, any>>}
 */
export function shotsForMorning(shots, personId, today) {
  const t = new Date(`${today}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  const tomorrow = t.toISOString().slice(0, 10);
  return shots
    .filter((s) => s.personId === personId && (!s.dueDate || s.dueDate <= tomorrow))
    .sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"))
    .slice(0, 8);
}

function shotCard(shot, today, lang) {
  const w = words(lang);
  const g = shot.guide?.[lang] ?? shot.guide?.en ?? shot.guide?.hi ?? null;
  const rows = g
    ? [
        [w.where, g.where],
        [w.light, g.light],
        [w.angle, g.angle],
        [w.frame, [g.frame?.top, g.frame?.middle, g.frame?.bottom].filter(Boolean).join(" / ")],
        [w.move, g.move],
        [w.length, g.length],
        [w.avoid, (g.avoid ?? []).join(", ")],
      ].filter(([, v]) => v)
    : [];
  const html = `<div style="${STYLE.card}">
    <p style="${STYLE.soft};margin:0 0 4px;">${esc(dueWord(shot.dueDate, today, lang))} · 📍 ${esc(shot.placeName)}</p>
    <h2 style="${STYLE.h2}">🎬 ${esc(g?.title || shot.description)}</h2>
    ${g?.what ? `<p style="margin:0 0 8px;">${esc(g.what)}</p>` : ""}
    ${rows.map(([k, v]) => `<p style="margin:0 0 4px;"><b>${esc(k)}:</b> ${esc(v)}</p>`).join("")}
    <p style="margin:10px 0 0;"><a style="${STYLE.btn}" href="${APP}/shots/${encodeURIComponent(shot.id)}">${esc(w.guide)}</a>
    ${shot.exampleUrl ? ` <a style="${STYLE.btnSoft}" href="${esc(shot.exampleUrl)}">${esc(w.example)}</a>` : ""}</p>
  </div>`;
  const text = [
    `${dueWord(shot.dueDate, today, lang)} · ${shot.placeName}`,
    `🎬 ${g?.title || shot.description}`,
    g?.what ?? "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    `${w.guide}: ${APP}/shots/${shot.id}`,
    shot.exampleUrl ? `${w.example}: ${shot.exampleUrl}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return { html, text };
}

/**
 * person: { name, language, camera }; shots: this person's shots for the
 * morning; folders: [{ id, label }] where to upload; earlier: reviews not yet
 * emailed; preview: { name, email } when this goes to Mayur instead.
 * @param {{ person: Record<string, any>, shots: Array<Record<string, any>>, folders: Array<{ id: string, label?: string }>, earlier?: Array<Record<string, any>>, today: string, preview?: { name: string, email: string } | null }} args
 */
export function morningEmail({ person, shots, folders, earlier = [], today, preview = null }) {
  const lang = person.language === "hi" ? "hi" : "en";
  const w = words(lang);
  const cam = person.camera === "dji_pocket" ? "dji_pocket" : "phone";
  const cards = shots.map((s) => shotCard(s, today, lang));
  const folderHtml = folders
    .map((f) => `<p style="margin:6px 0;"><a style="${STYLE.btnSoft}" href="${folderUrl(f.id)}">📁 ${esc(f.label || w.uploadLink)}</a></p>`)
    .join("");
  const earlierPart = earlier.length ? feedbackParts(earlier, lang) : null;
  const html = page(
    `<h1 style="${STYLE.h1}">${esc(w.hello(firstName(person.name)))}</h1>
     <p>${esc(shots.length ? w.intro : w.noShots)}</p>
     ${shots.length ? cards.map((c) => c.html).join("") : `<div style="${STYLE.card}">${list(w.evergreen)}</div>`}
     <div style="${STYLE.card}"><p style="margin:0 0 6px;">${esc(w.upload)}</p>${folderHtml}</div>
     <div style="${STYLE.card}"><h2 style="${STYLE.h2}">${esc(w.asksTitle)}</h2>
       <p style="margin:0 0 10px;">${esc(w.testimonial)}</p>
       <p style="margin:0 0 6px;">${esc(w.guest)}</p>
       <p style="margin:0;"><a style="${STYLE.btn}" href="${APP}/shots/guest">${esc(w.guestLink)}</a></p></div>
     <div style="${STYLE.card}"><h2 style="${STYLE.h2}">${esc(w.tipsTitle(cam))}</h2>${list(CAMERA_TIPS[cam][lang])}</div>
     ${earlierPart ? `<h2 style="${STYLE.h2}">${esc(w.overnight)}</h2>${earlierPart.html}` : ""}
     <p>${esc(w.thanks)}</p><p style="${STYLE.soft}">${esc(w.sign)}</p>`,
    preview ? w.previewFor(preview.name, preview.email) : null,
  );
  const text = [
    preview ? w.previewFor(preview.name, preview.email) : "",
    w.hello(firstName(person.name)),
    shots.length ? w.intro : w.noShots,
    ...(shots.length ? cards.map((c) => c.text) : w.evergreen.map((e) => `- ${e}`)),
    w.upload,
    ...folders.map((f) => `${f.label || w.uploadLink}: ${folderUrl(f.id)}`),
    w.asksTitle,
    w.testimonial,
    `${w.guest} ${APP}/shots/guest`,
    w.tipsTitle(cam),
    ...CAMERA_TIPS[cam][lang].map((t) => `- ${t}`),
    earlierPart ? `${w.overnight}\n${earlierPart.text}` : "",
    w.thanks,
    w.sign,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject: w.morningSubject(shots.length), html, text };
}

// ------------------------------------------------------------------ the feedback email
const MARK = { true: "✓", false: "💡" };

function reviewCard(r, lang) {
  const w = words(lang);
  const checks = (r.checks ?? []).filter((c) => c.note);
  const html = `<div style="${STYLE.card}">
    <p style="${STYLE.soft};margin:0 0 4px;">🎞️ ${esc(r.fileName)}${r.shotDescription ? ` · ${esc(w.forShot)}: ${esc(r.shotDescription)}` : ""}</p>
    <h2 style="${STYLE.h2}">${esc(w.verdict[r.verdict] ?? w.verdict.tip)}</h2>
    <p style="margin:0 0 8px;">${esc(r.summary)}</p>
    ${checks
      .map((c) => `<p style="margin:0 0 4px;">${r.verdict === "reshoot" && !c.ok ? "🔁" : MARK[c.ok]} <b>${esc(w.checkNames[c.key] ?? c.key)}:</b> ${esc(c.note)}</p>`)
      .join("")}
    ${r.tips?.length ? `<p style="margin:10px 0 0;"><b>${esc(w.nextTime)}:</b></p>${list(r.tips, true)}` : ""}
    ${r.id ? `<p style="margin:10px 0 0;"><a style="${STYLE.btnSoft}" href="${APP}/shots/feedback/${encodeURIComponent(r.id)}">${esc(w.openApp)}</a></p>` : ""}
  </div>`;
  const text = [
    `🎞️ ${r.fileName}${r.shotDescription ? ` · ${w.forShot}: ${r.shotDescription}` : ""}`,
    w.verdict[r.verdict] ?? w.verdict.tip,
    r.summary,
    ...checks.map((c) => `${MARK[c.ok]} ${w.checkNames[c.key] ?? c.key}: ${c.note}`),
    r.tips?.length ? `${w.nextTime}:\n${r.tips.map((t, i) => `${i + 1}. ${t}`).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return { html, text };
}

function feedbackParts(reviews, lang) {
  const cards = reviews.map((r) => reviewCard(r, lang));
  return { html: cards.map((c) => c.html).join(""), text: cards.map((c) => c.text).join("\n\n") };
}

/**
 * Feedback on one person's new clips, all in one email. unknown: the robot
 * could not tell who filmed these, so they go to Mayur (person = Mayur).
 * @param {{ person: Record<string, any>, reviews: Array<Record<string, any>>, preview?: { name: string, email: string } | null, unknown?: boolean }} args
 */
export function feedbackEmail({ person, reviews, preview = null, unknown = false }) {
  const lang = person.language === "hi" ? "hi" : "en";
  const w = words(lang);
  const parts = feedbackParts(reviews, lang);
  const hello = (unknown ? w.unknownHello : w.feedbackHello)(firstName(person.name));
  const html = page(
    `<p style="font-size:18px;">${esc(hello)}</p>${parts.html}${unknown ? "" : `<p>${esc(w.keepGoing)}</p>`}<p style="${STYLE.soft}">${esc(w.sign)}</p>`,
    preview ? w.previewFor(preview.name, preview.email) : null,
  );
  const text = [preview ? w.previewFor(preview.name, preview.email) : "", hello, parts.text, unknown ? "" : w.keepGoing, w.sign]
    .filter(Boolean)
    .join("\n\n");
  return { subject: (unknown ? w.unknownSubject : w.feedbackSubject)(reviews.length), html, text };
}
