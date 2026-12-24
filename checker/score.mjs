#!/usr/bin/env node
// Scores for clips that have none (Mayur, 24 Dec 2026, "yes" to scoring the
// library with the API credits that were about to expire). Tagging finished
// before scores existed for most files, so the reel maker saw "not scored" for
// most of the library. This asks Haiku only for the 1-5 score, from Drive's
// preview picture (no downloads), as Message Batches (half price).
//
// It changes one thing: an empty score is filled in (rateClip). It never
// touches descriptions, tags, consent or anything in Drive.
//
//   node score.mjs --max=100
//   node score.mjs --second --max=100   Sonnet's second look at the photos that
//     scored 4 or 5: a better description, the mood, what sort of reel it
//     suits, a fresh score, and the clip rules once more. Reel Studio keeps the
//     old description, tags and score (clip_before_second_look).
//
// Money: a hard stop in dollars (SCORES_BUDGET_USD since SCORES_SINCE), counted
// from Reel Studio's spend log for ALL the robots, plus a reserve for every
// file sent and not yet answered. The older LIBRARY_BUDGET_INR also still
// holds. If the spend can't be read or written down, it stops.
import { pathToFileURL } from "node:url";
import { claudeFrom } from "./lib/ai.mjs";
import { batchRequest, readResult } from "./lib/batch.mjs";
import { googleToken } from "./lib/drive.mjs";
import { findLibrary, listLibrary, previewOf } from "./lib/library.mjs";
import { budgetLeft, folderRank, isScreenshot } from "./library.mjs";
import { log, logError } from "./lib/log.mjs";
import { REEL_CHECK_MODEL, QUALITY_RUBRIC } from "./lib/reelcheck.mjs";
import { studio } from "./lib/reelstudio.mjs";

/** The most one file may cost, kept aside until its answer is in (measured: about $0.0003). */
export const RESERVE_USD = 0.001;
const CHUNK = 500;

// ------------------------------------------------------------------ the second look
export const MOODS = ["mood-calm", "mood-cosy", "mood-joyful", "mood-lively", "mood-dreamy", "mood-festive", "mood-adventurous", "mood-focused", "mood-nostalgic"];
export const SUITS = ["for-food", "for-community", "for-work", "for-stay", "for-nature", "for-travel", "for-event", "for-culture", "for-behind-the-scenes"];

export const SECOND_SYSTEM = `You look a second time at the best photos of The Hotpot House (a hotpot restaurant in Dharamkot, Himachal) and NomadGao (work-friendly social stays in Goa and Dharamkot), so a reel maker that reads only words can pick the right one. You see one photo and what was written about it before. Be literal: say only what you can see. Never guess names of people, places or dishes; keep a name from the old description only if nothing in the photo contradicts it.
- description: one plain sentence of at most 200 characters, the main subject and action first, then the setting and light, with the words someone would search for.
- mood: one or two that the picture really has.
- suits: one to three sorts of reel it would fit.
- ${QUALITY_RUBRIC}
- smoking: anyone smoking or holding a cigarette, joint, cigar, vape or hookah, or smoke that clearly comes from one. Cooking steam is not smoke. When unsure, true.
- alcohol: beer, wine, spirits, cocktails or bottles of them, a bar counter with drinks, or a drinking game. Tea, coffee, juice, water and soft drinks are not alcohol. When unsure, true.
- child: any child (under about 16) can be seen. When unsure, true.`;

export const SECOND_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["description", "mood", "suits", "quality", "smoking", "alcohol", "child"],
  properties: {
    description: { type: "string" },
    mood: { type: "array", items: { type: "string", enum: MOODS } },
    suits: { type: "array", items: { type: "string", enum: SUITS } },
    quality: { type: "integer", enum: [1, 2, 3, 4, 5] },
    smoking: { type: "boolean" },
    alcohol: { type: "boolean" },
    child: { type: "boolean" },
  },
};

/** Sonnet's answer, checked; null if it can't be used. An unclear flag counts as yes. */
export function readSecond(text) {
  try {
    const v = JSON.parse(String(text));
    const description = String(v.description ?? "").trim().slice(0, 300);
    if (!description || !Number.isInteger(v.quality) || v.quality < 1 || v.quality > 5) return null;
    const pick = (list, of, n) => [...new Set((Array.isArray(list) ? list : []).filter((t) => of.includes(t)))].slice(0, n);
    return { description, quality: v.quality, tags: [...pick(v.mood, MOODS, 2), ...pick(v.suits, SUITS, 3)], smoking: v.smoking !== false, alcohol: v.alcohol !== false, child: v.child !== false };
  } catch {
    return null;
  }
}

/** Photos worth the second look: scored 4 or 5, usable in a reel, not looked at twice yet. */
export const needsSecond = (r) => r.quality >= 4 && !r.alcohol && usable(r) && !(r.tags ?? []).some((t) => t === "second-look" || t === "reel-held-back" || t === "child");

export const SCORE_SYSTEM = `You score photos for the reel maker of a hotpot restaurant and a social hotel in India. You see one photo. Judge only the picture, not whether it fits a brand.
- ${QUALITY_RUBRIC}
Documents, screenshots and accidental shots are 1 or 2. Use the whole scale: most ordinary phone photos are 3, and a 5 is a shot that stands out.`;

export const SCORE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["quality"],
  properties: { quality: { type: "integer", enum: [1, 2, 3, 4, 5] } },
};

/** Photos that may be used in a reel at all. */
export function usable(r) {
  return (
    r.type === "photo" && !!r.driveId && !r.fromVideo && !r.smoking && r.consent !== "blocked" &&
    folderRank(r.folder) !== null && !/^Reel Studio Output/i.test(r.folder) && !isScreenshot(r.fileName) &&
    !(r.tags ?? []).some((t) => /^kind-/.test(t))
  );
}

/** Which catalogue rows still need a score. */
export const needsScore = (r) => r.quality === null && usable(r);

/** "s-<clip id>", so an answer says which clip it is for with nothing else kept. */
export const scoreId = (clipId, prefix = "s") => `${prefix}-${clipId}`;
export const clipOf = (customId, prefix = "s") => (new RegExp(`^${prefix}-[0-9a-f-]{36}$`).test(String(customId ?? "")) ? customId.slice(2) : null);

/** Claude's answer → 1 to 5, or null. */
export function readScore(text) {
  try {
    const q = JSON.parse(String(text)).quality;
    return Number.isInteger(q) && q >= 1 && q <= 5 ? q : null;
  } catch {
    return null;
  }
}

/** Dollars that may still be sent: the lower of the two budgets, less what is out. */
export function roomLeft({ budgetUsd, spentUsd, libraryLeft, outFiles, reserve = RESERVE_USD }) {
  return Math.min(budgetUsd - spentUsd, libraryLeft) - outFiles * reserve;
}

async function pooled(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

async function main() {
  const max = Math.max(1, Math.min(25_000, Number(process.argv.find((a) => a.startsWith("--max="))?.slice(6)) || 100));
  const budgetUsd = Number(process.env.SCORES_BUDGET_USD);
  const since = process.env.SCORES_SINCE;
  if (!(budgetUsd > 0) || !since || !process.env.LIBRARY_BUDGET_INR) throw new Error("No budget set, so nothing is sent.");
  const second = process.argv.includes("--second");
  const api = studio();
  const job = second
    ? {
        prefix: "t", source: "second-look", model: REEL_CHECK_MODEL, reserve: 0.01, needs: needsSecond, read: readSecond,
        ask: (r) => ({ system: SECOND_SYSTEM, schema: SECOND_SCHEMA, prompt: `Written before: ${r.description}\nPlace: ${r.place || "not known"}` }),
        save: async (clip, v) => {
          if (v.smoking || v.alcohol || v.child) await api.flagClip({ clipId: clip, smoking: v.smoking, alcohol: v.alcohol, child: v.child, why: "second look" });
          await api.saveSecondLook({ clipId: clip, description: v.description, tags: v.tags, quality: v.quality });
        },
        quality: (v) => v.quality,
      }
    : {
        prefix: "s", source: "scores", model: claudeFrom(process.env)?.model, reserve: RESERVE_USD, needs: needsScore, read: readScore,
        ask: () => ({ system: SCORE_SYSTEM, schema: SCORE_SCHEMA, prompt: "Score this photo." }),
        save: (clip, q) => api.rateClip(clip, q),
        quality: (q) => q,
      };
  const claude = claudeFrom(process.env);
  if (claude?.kind !== "anthropic") return log("No Claude key here: scores need ANTHROPIC_API_KEY.");
  const batches = claude.client.messages.batches;

  const money = async (outFiles) => {
    const [a, b] = await Promise.all([api.spentSince(since), api.spentSince(process.env.LIBRARY_BUDGET_SINCE)]);
    if (typeof a?.usd !== "number" || typeof b?.usd !== "number") throw new Error("Could not read the spend so far, so the robot stops to be safe.");
    return { spent: a.usd, room: roomLeft({ budgetUsd, spentUsd: a.usd, libraryLeft: budgetLeft(process.env, b.usd), outFiles, reserve: job.reserve }) };
  };

  const rows = [];
  for (let after = null; ; ) {
    const r = await api.libraryCatalogue(after, 2000);
    rows.push(...r.rows);
    if (!r.next) break;
    after = r.next;
  }
  const todo = new Map(rows.filter(job.needs).map((r) => [r.id, r]));
  log(`Scores: ${todo.size} photos need one.`);

  const tally = { saved: 0, failed: 0, input: 0, output: 0, by: [0, 0, 0, 0, 0] };
  const collect = async (id) => {
    const lines = [];
    for await (const line of await batches.results(id)) lines.push(line);
    let broken = null;
    await pooled(lines, 8, async (line) => {
      const clip = clipOf(line.custom_id, job.prefix);
      if (!clip || !todo.has(clip) || broken) return; // another robot's batch, or already saved
      const r = readResult(line);
      if (!r.ok) return void tally.failed++;
      try {
        // Written down first: money that isn't counted would break the stop.
        await api.spend({ source: job.source, model: r.model, pays: "claude", usage: r.usage, batch: true });
        tally.input += (r.usage.input_tokens ?? 0) + (r.usage.cache_read_input_tokens ?? 0) + (r.usage.cache_creation_input_tokens ?? 0);
        tally.output += r.usage.output_tokens ?? 0;
        const q = r.stopReason === "refusal" ? null : job.read(r.text);
        if (q === null) return void tally.failed++;
        await job.save(clip, q);
        todo.delete(clip);
        tally.saved++;
        tally.by[job.quality(q) - 1]++;
      } catch (error) {
        broken = error;
      }
    });
    if (broken) throw broken;
  };

  // Answers a stopped run already paid for (kept by Anthropic) are saved first.
  // The library robot's own batches are left alone.
  for await (const b of batches.list({ limit: 100 })) {
    if (new Date(b.created_at) < new Date(since)) break;
    if (b.processing_status !== "ended") {
      // Can't tell whose it is until it ends: better to wait than to pay twice.
      return log("Scores: an earlier batch is still out. Nothing sent; run this again later.");
    }
    if (b.results_url) await collect(b.id);
  }

  const token = await googleToken(process.env);
  const files = new Map((await listLibrary(token, await findLibrary(token))).map((f) => [f.id, f]));
  // An even spread of the library, not one folder first, so a test is a fair sample.
  const work = [...todo.values()]
    .filter((r) => files.has(r.driveId) && folderRank(files.get(r.driveId).path) !== null)
    .sort((a, b) => (b.quality ?? 0) - (a.quality ?? 0))
    .slice(0, max);

  const out = new Map(); // batch id → files in it
  const outFiles = () => [...out.values()].reduce((a, n) => a + n, 0);
  const reap = async () => {
    for (const id of [...out.keys()]) {
      if ((await batches.retrieve(id)).processing_status !== "ended") continue;
      await collect(id);
      out.delete(id);
    }
  };

  let noPreview = 0;
  let sent = 0;
  let error = null;
  try {
    for (let i = 0; i < work.length; i += CHUNK) {
      const chunk = work.slice(i, i + CHUNK);
      const { room } = await money(outFiles());
      if (room < chunk.length * job.reserve) {
        log("Scores: the budget is used up. Nothing more is sent.");
        break;
      }
      const requests = [];
      await pooled(chunk, 12, async (r) => {
        const got = await previewOf(token, files.get(r.driveId)).catch(() => null);
        if (!got?.stills?.length) return void noPreview++;
        requests.push(batchRequest(job.model, { customId: scoreId(r.id, job.prefix), ...job.ask(r), stills: got.stills }));
      });
      if (!requests.length) {
        log("Scores: Drive gave no previews for a whole group, so this run stops sending.");
        break;
      }
      const b = await batches.create({ requests });
      out.set(b.id, requests.length);
      sent += requests.length;
      log(`Scores: sent ${sent} of ${work.length}, no preview for ${noPreview}.`);
      await reap();
    }
  } catch (e) {
    error = e; // what is already out is paid for: collect it, then stop
  }
  const until = Date.now() + 100 * 60_000;
  while (out.size && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 30_000));
    await reap();
  }
  const { spent } = await money(outFiles());
  log(`Scores: saved ${tally.saved}, failed ${tally.failed}, no preview ${noPreview}, still out ${outFiles()}. 1 to 5: ${tally.by.join(", ")}.`);
  log(`Scores: tokens in ${tally.input}, out ${tally.output}. All robots spent $${spent.toFixed(3)} of $${budgetUsd}.`);
  if (error) throw error;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    logError(error);
    process.exitCode = 1;
  });
}
