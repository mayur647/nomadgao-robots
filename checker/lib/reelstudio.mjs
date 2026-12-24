// The robot's doors into Reel Studio. Its key (made in Settings →
// Claude → "Make a new key") is the GitHub secret REEL_STUDIO_KEY.

export function studio({ url = process.env.REEL_STUDIO_URL || "https://reel-studio-lac.vercel.app", key = process.env.REEL_STUDIO_KEY } = {}) {
  if (!key) throw new Error("REEL_STUDIO_KEY is not set: make one in Reel Studio → Settings → 🎬 Checker.");
  const base = url.replace(/\/+$/, "");
  async function call(path, init = {}, tries = 3) {
    let lastError;
    for (let attempt = 0; attempt < tries; attempt++) {
      try {
        const res = await fetch(`${base}${path}`, {
          ...init,
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
        });
        if (res.status === 401) throw Object.assign(new Error("Reel Studio refused the robot's key. Make a new one in Settings → 🎬 Checker."), { final: true });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(`Reel Studio said ${res.status}: ${body.error ?? "no reason given"}`), { final: res.status < 500 });
        return body;
      } catch (error) {
        lastError = error;
        if (error.final) break;
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      }
    }
    throw lastError;
  }
  return {
    plan: (today) => call(`/api/checker/plan?today=${encodeURIComponent(today)}`),
    saveReviews: (reviews) => call("/api/checker/reviews", { method: "POST", body: JSON.stringify({ reviews }) }),
    finish: (emailed) => call("/api/checker/done", { method: "POST", body: JSON.stringify({ emailed }) }),
    // What one Claude call used, for the spend log and the morning digest. Tried once.
    spend: (row) => call("/api/checker/spend", { method: "POST", body: JSON.stringify(row) }, 1),
    // Claude looks at one clip; Reel Studio pays with the Vercel team's AI credit.
    look: (ask) => call("/api/checker/look", { method: "POST", body: JSON.stringify(ask) }),
    // The media library (checker/library.mjs).
    // open: Reel Studio answers only the files that still need a look (20 Dec 2026).
    libraryStates: (files) => call("/api/checker/library", { method: "POST", body: JSON.stringify({ files, open: true }) }),
    saveLibraryLook: (look) => call("/api/checker/library/save", { method: "POST", body: JSON.stringify(look) }),
    libraryProgress: () => call("/api/checker/library"),
    // One move the robot made in Drive (filing a new upload away), for the record.
    // Saved labels of already-tagged files, and a re-file's record (14 Dec 2026).
    libraryLabels: (ids) => call("/api/checker/library/labels", { method: "POST", body: JSON.stringify({ ids }) }, 2),
    libraryRefiled: (moved) => call("/api/checker/library/labels", { method: "POST", body: JSON.stringify({ moved }) }, 2),
    libraryMoved: (move) => call("/api/checker/library/moved", { method: "POST", body: JSON.stringify(move) }, 2),
    // The brands and houses with their map pins and own words (Settings → Brands → Place).
    places: () => call("/api/checker/places", {}, 2),
    // Dollars the robot's Claude calls have cost since a time (the spend budget, 14 Dec 2026).
    spentSince: (since) => call(`/api/checker/spend?since=${encodeURIComponent(since)}`, {}, 2),
    // Long videos (checker/long.mjs): what is already done, one piece's words, the moments.
    longStates: (ids) => call("/api/checker/long/states", { method: "POST", body: JSON.stringify({ ids }) }),
    longWords: (mp3, offsetMs) =>
      call(`/api/checker/long/transcribe?offset=${Math.round(offsetMs)}`, { method: "POST", body: mp3, headers: { "Content-Type": "audio/mpeg" } }),
    longMoments: (video) => call("/api/checker/long/moments", { method: "POST", body: JSON.stringify(video) }, 1),
    // Spark's weekly trend scan: does the work once a week, nothing after that.
    trends: (today) => call(`/api/checker/trends?today=${encodeURIComponent(today)}`, { method: "POST" }, 1), // never twice: each try costs a Fable call
    // Spark's videos and covers (checker/render.mjs).
    renderJobs: () => call("/api/checker/render"),
    // A clip Sonnet held back before a reel (14 Dec 2026): never picked again.
    flagClip: (flag) => call("/api/checker/clips/flag", { method: "POST", body: JSON.stringify(flag) }, 2),
    // Sonnet's 1-5 score from a clip's real frames (18 Dec 2026).
    // One page of the whole library for the Drive catalogue sheet (20 Dec 2026).
    libraryCatalogue: (after, limit = 2000) =>
      call(`/api/checker/library/catalogue?${new URLSearchParams({ ...(after ? { after } : {}), limit: String(limit) })}`),
    // Scene tagging (21 Dec 2026): videos waiting for a scene look, and saving one video's scenes.
    scenesTodo: (limit = 30) => call(`/api/checker/scenes?limit=${limit}`),
    saveScenes: (clipId, scenes) => call("/api/checker/scenes", { method: "POST", body: JSON.stringify({ clipId, scenes }) }, 2),
    // Sonnet's second look at a well-scored photo (24 Dec 2026); the old words are kept.
    saveSecondLook: (look) => call("/api/checker/library/second-look", { method: "POST", body: JSON.stringify(look) }, 2),
    rateClip: (clipId, quality) => call("/api/checker/clips/rate", { method: "POST", body: JSON.stringify({ clipId, quality }) }, 2),
    // chosen: lines where a backup clip was used after looking at real frames (18 Dec 2026).
    renderReport: (id, state, note, outputs = {}, chosen = []) =>
      call(`/api/checker/render/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify({ state, note, outputs, chosen }) }),
  };
}

/** Today's date in India, as YYYY-MM-DD. */
export function indiaToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
