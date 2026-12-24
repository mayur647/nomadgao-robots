#!/usr/bin/env node
// Scene tagging (21 Dec 2026). Mayur: "if there is a video of 2 minutes, it
// might have some clip from karaoke, some from nightlife, some from the music
// scene… find a way to do better tagging so the reels that come out of it
// later would be amazing." Until now a video was described from 3 frames as
// one thing, and reels used its first second.
//
// For each video still waiting, the robot reads frames straight from Drive
// (every few seconds, up to 16, without downloading the file), and Claude
// (Haiku, CHECKER_MODEL) splits it into scenes: start and end, what happens,
// tags from the keyword map, a 1-5 quality, the best second to cut in, and the
// smoking / alcohol / child flags. Reel Studio then offers each scene as its
// own clip and the render cuts in at that best second.
//
//   node scenes.mjs --max=40
import { askClaude, claudeFrom } from "./lib/ai.mjs";
import { googleToken } from "./lib/drive.mjs";
import { log, logError } from "./lib/log.mjs";
import { studio } from "./lib/reelstudio.mjs";
import { remoteStills, probeSeconds } from "./lib/frames.mjs";
import { driveRefusal } from "./lib/library.mjs";
import { budgetLeft } from "./library.mjs";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const SCENE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["scenes"],
  properties: {
    scenes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["from", "to", "best", "what", "tags", "quality", "smoking", "alcohol", "child"],
        properties: {
          from: { type: "integer" },
          to: { type: "integer" },
          best: { type: "integer" },
          what: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
          quality: { type: "integer", enum: [1, 2, 3, 4, 5] },
          smoking: { type: "boolean" },
          alcohol: { type: "boolean" },
          child: { type: "boolean" },
        },
      },
    },
  },
};

export const SCENE_SYSTEM = `You split one video from NomadGao (a social hotel in Dharamkot and Goa, India) or The Hotpot House (a hotpot restaurant) into scenes, for picking moments for Instagram Reels. You see frames in time order, each labelled with its second in the video.
A scene is a stretch where the same thing is happening in the same place (karaoke, a dance floor, a band, cooking at the pot, a view). A new place, activity or group starts a new scene. Very short videos may be one scene. Ignore stretches that are only black, blurred or the phone moving between things: leave them out.
For each scene:
- from, to: its first and last second, from the frame labels.
- best: the second inside it that would make the best start for a 3-6 second cut (people at their liveliest, a clear face, the steam rising, the chorus).
- what: one plain sentence, what happens (who, doing what, where). No guesses about names.
- tags: 3 to 8 lowercase words with hyphens, from the keyword map when one fits (karaoke, live-music, dj-night, open-mic, game-night, board-games, bonfire, barbecue, potluck, community-dinner, hotpot-dish, dual-pot, cooking-at-table, steam, dipping, broth, rooftop, terrace, common-area, coworking, friends, group, guests, solo, night, sunset, festive, christmas, christmas-lights, dancing, singing, cheering, laughing, food, view, hills, beach).
- quality 1-5, for this scene's picture: 5 sharp, well lit, steady, a real moment, works as a tall 9:16 frame; 4 good with one small flaw; 3 ordinary; 2 soft, dark or shaky; 1 not usable.
- smoking: anyone smoking or holding a cigarette, joint, vape or hookah. alcohol: bottles or glasses of beer, wine or spirits, or a bar with drinks. child: any child (under about 16). When unsure, true.`;

/** Seconds to look at: every few seconds, at most `count`, inside the video. */
export function frameTimes(seconds, count = 16) {
  if (!(seconds > 0)) return [];
  const step = Math.max(3, seconds / count);
  const out = [];
  for (let t = Math.min(1, seconds / 2); t < seconds - 0.3 && out.length < count; t += step) out.push(Math.round(t * 10) / 10);
  return out;
}

/** Claude's scenes → what Reel Studio saves (ms), kept inside the video and in order. */
export function readScenes(text, seconds, times = []) {
  let r;
  try {
    r = JSON.parse(String(text ?? "").replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return null;
  }
  if (!r || !Array.isArray(r.scenes)) return null;
  const clampS = (v) => Math.max(0, Math.min(seconds, Number(v) || 0));
  return r.scenes
    .map((s) => {
      const from = clampS(s.from);
      // A scene runs until the next frame looked at (or the end), not just to
      // the last frame it was seen in (21 Dec 2026: short walk-throughs came
      // out as 1-second scenes).
      const seen = Math.max(clampS(s.to), from);
      const next = times.find((t) => t > seen + 0.05);
      const to = Math.max(Math.min(seconds, next ?? (times.length ? seconds : seen)), Math.min(seconds, from + 1));
      const best = Math.min(Math.max(clampS(s.best), from), to);
      return {
        startMs: Math.round(from * 1000),
        endMs: Math.round(to * 1000),
        bestMs: Math.round(best * 1000),
        description: String(s.what ?? "").slice(0, 400),
        tags: Array.isArray(s.tags) ? s.tags.map((t) => String(t).toLowerCase().trim()).filter(Boolean).slice(0, 8) : [],
        quality: Number.isInteger(s.quality) ? s.quality : null,
        smoking: s.smoking !== false,
        alcohol: s.alcohol !== false,
        child: s.child !== false,
      };
    })
    .filter((s) => s.endMs > s.startMs && s.description)
    .sort((a, b) => a.startMs - b.startMs);
}

async function main() {
  const max = Math.max(1, Math.min(60, Number(process.argv.find((a) => a.startsWith("--max="))?.slice(6)) || 30));
  if (!process.env.REEL_STUDIO_KEY) return log("Nothing to do: REEL_STUDIO_KEY is missing.");
  const api = studio();
  const claude = claudeFrom(process.env);
  if (!claude) return log("Nothing to do: no Claude key.");
  // The same spend budget as tagging (Rs, since a set time).
  if (process.env.LIBRARY_BUDGET_INR) {
    const r = await api.spentSince(process.env.LIBRARY_BUDGET_SINCE);
    if (typeof r?.usd !== "number") throw new Error("Could not read the spend so far, so the robot stops to be safe.");
    if (budgetLeft(process.env, r.usd) <= 1) return log("The spend budget is used up. Scenes: nothing sent.");
  }
  const token = await googleToken(process.env);
  if (!token) throw new Error("No Google sign-in for the robot.");
  const { videos = [] } = await api.scenesTodo(max);
  if (!videos.length) return log("Nothing to do: every video has its scenes.");
  const dir = await mkdtemp(join(tmpdir(), "scenes-"));
  let saved = 0;
  let scenes = 0;
  let stopped = false;
  try {
    // Drive refusing (its daily limit, a busy moment) is not "no scenes": the
    // video keeps its place in the queue and the run stops (24 Dec 2026;
    // before, it was marked looked at and never seen again).
    const look = async (v) => {
      const refused = async () => {
        const why = await driveRefusal(token, { id: v.driveId });
        if (!why || /^(404|416)\b/.test(why)) return false; // the file itself is the trouble
        stopped = true;
        return true;
      };
      const seconds = await probeSeconds(token, v.driveId);
      // A video Drive won't open is marked looked at with no scenes, so it doesn't block the queue.
      if (!(seconds > 0)) {
        if (await refused()) return;
        await api.saveScenes(v.clipId, []).catch(() => {});
        return;
      }
      const times = frameTimes(seconds);
      const stills = await remoteStills(token, { driveId: v.driveId, isVideo: true }, dir, v.clipId, times);
      if (stills.length < Math.min(2, times.length)) {
        if (await refused()) return;
        await api.saveScenes(v.clipId, []).catch(() => {});
        return;
      }
      const prompt = `The video is ${Math.round(seconds)} seconds long. What it was tagged as before: ${v.description}\nThe frames, in order, are at these seconds: ${stills.map((s) => s.at).join(", ")}.`;
      const reply = await askClaude(claude, { system: SCENE_SYSTEM, prompt, schema: SCENE_SCHEMA, stills: stills.map((s) => s.jpg) }).catch((e) => {
        logError(e);
        return null;
      });
      const found = reply ? readScenes(reply.text, seconds, stills.map((x) => x.at)) : null;
      if (!found) return;
      await api.saveScenes(v.clipId, found);
      saved += 1;
      scenes += found.length;
    };
    // Four side by side; each waits mostly on Drive.
    let next = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (next < videos.length && !stopped) await look(videos[next++]);
    }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  log(`Scenes: looked at ${saved} of ${videos.length} videos, found ${scenes} scenes.`);
  if (stopped) log("Scenes: Drive refused, so this run stopped early. The rest stay in the queue.");
  // A chained run asks for the next one only when this one got somewhere.
  else if (saved > 0 && process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "more=true\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    logError(error);
    process.exit(1);
  });
}
