#!/usr/bin/env node
// The media library run: every night on GitHub's computers (and by hand from
// GitHub → Actions → "Media library" → Run workflow). It lists the
// "NomadGao Media Library" Drive folder, and for each file that needs a look
// (new, or never checked for the clip rules) takes a few stills, asks Claude
// what is in them and saves it in Reel Studio. With ANTHROPIC_API_KEY (a
// GitHub secret) the Claude API credits pay; otherwise Reel Studio asks. Up to LIBRARY_MAX files a run
// (50 if not set: the Drive sign-in lasts an hour), so the first few runs work through the old clips.
// Read only: it never moves, renames or deletes anything in Drive.
//
//   node library.mjs            up to 50 files
//   node library.mjs --max=200  or say how many
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { askClaude, claudeFrom } from "./lib/ai.mjs";
import { destinationFor, ensureUploadFolders, folderAt, mayFileAway, mayRefile, misplaced, moveFile, uploaderOf } from "./lib/fileaway.mjs";
import { BATCH_FILE_USD, artifactPrefix, batchRequest, customIdOf, deleteArtifact, driveIdOf, filesAffordable, pendingBatches, readResult, readSidecar } from "./lib/batch.mjs";
import { googleToken } from "./lib/drive.mjs";
import { FOLDERS, driveRefusal, contextWithGps, contextsOf, filmedOn, findLibrary, gpsOf, housesNear, housesOf, libraryPrompt, librarySchema, librarySystem, listLibrary, parseLibraryLook, previewOf, stillsOf } from "./lib/library.mjs";
import { DEFAULT_PLACES } from "./lib/keywords.mjs";
import { studio } from "./lib/reelstudio.mjs";

import { log, logError } from "./lib/log.mjs";
import { seal } from "./lib/seal.mjs";

/** Screenshots are sorted by their name, for free: Claude needn't look at them. */
export const isScreenshot = (name) => /^(screenshot|screen[ _-]?recording|screen[ _-]?record)|[_ -]screenshot/i.test(String(name ?? ""));

/**
 * Which files to look at, in order: new ones first, then the old sheet's, then
 * the unchecked. With videosFirst (Mayur, 13 Dec 2026: 14,580 files came in from
 * Google Photos; reels are made from videos), every video goes before any photo.
 */
/** Which of `parts` runs a file belongs to, the same every time. */
export function shardOf(id, parts) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % parts;
}

/**
 * Which folders go first (Mayur, 14 Dec 2026: a fixed budget, "getting better
 * content from the library"). 0: the folders Mayur sorted himself (01 Dharamkot,
 * 02 Goa, THH GOA POPUPS 2026 …); 1: the Inbox (Google Photos, mixed with
 * personal); null: "99 For Mayur to review" (duplicates, screenshots, documents,
 * personal, junk), never sent to Claude.
 */
export function folderRank(path) {
  const top = String(path ?? "").split("/")[0].trim();
  if (/^99\b/.test(top)) return null;
  // New uploads first (14 Dec 2026): what Bipasha, Saal, Mayur, Joy or guests
  // just put in their folder is tagged and filed in the next run.
  if (uploaderOf(top)) return -1;
  if (/^00\b/.test(top)) return 1;
  return 0;
}

/**
 * The spend budget: Rupees the robot may spend from a set time. Returns how
 * many dollars are left, or Infinity with no budget set. `spent` is in dollars.
 */
export function budgetLeft(env, spent) {
  const inr = Number(env.LIBRARY_BUDGET_INR);
  if (!env.LIBRARY_BUDGET_INR || !Number.isFinite(inr)) return Infinity;
  const rate = Number(env.LIBRARY_INR_PER_USD) || 96;
  return inr / rate - (Number(spent) || 0);
}

/** A file Drive says has no bytes. Listings without a size count as not empty. */
export const isEmpty = (f) => f.size !== undefined && f.size !== null && String(f.size) !== "" && Number(f.size) === 0;

export function workList(files, states, max, videosFirst = false) {
  const rank = { new: 0, link: 1, check: 2, firstlook: 3 };
  const kind = (f) => (videosFirst && !String(f.mimeType ?? "").startsWith("video/") ? 1 : 0);
  return files
    // Empty files (0 bytes, e.g. a failed upload) can never be opened; Drive
    // answers them "416" and they stopped every video run (20 Dec 2026).
    .filter((f) => states[f.id] && states[f.id] !== "done" && !isScreenshot(f.name) && folderRank(f.path) !== null && !isEmpty(f))
    .sort((a, b) => kind(a) - kind(b) || folderRank(a.path) - folderRank(b.path) || rank[states[a.id]] - rank[states[b.id]] || String(b.createdTime).localeCompare(String(a.createdTime)))
    .slice(0, max);
}

async function main() {
  // Photos come from Drive's previews (no download limit), so a photo run takes
  // up to 500 a part in one batch; videos stay at 60 (17 Dec 2026).
  const cap = process.env.LIBRARY_PHOTOS_PREVIEW === "1" ? 500 : 60;
  const max = Math.max(1, Math.min(cap, Number(process.argv.find((a) => a.startsWith("--max="))?.slice(6) || process.env.LIBRARY_MAX || 50)));
  if (!process.env.REEL_STUDIO_KEY) {
    log("Not set up yet: REEL_STUDIO_KEY is missing. Nothing to do.");
    return;
  }
  const api = studio();
  // The spend budget (Mayur, 14 Dec 2026: Rs 7,000 more, then stop until he
  // says to restart). Checked at the start and every 10 files; three runs go
  // side by side, so each stops with a dollar to spare.
  const since = process.env.LIBRARY_BUDGET_SINCE;
  const MARGIN = 1;
  const dollarsLeft = async () => {
    if (!process.env.LIBRARY_BUDGET_INR) return Infinity;
    const r = await api.spentSince(since);
    if (typeof r?.usd !== "number") throw new Error("Could not read the spend so far, so the robot stops to be safe.");
    return budgetLeft(process.env, r.usd);
  };
  const atStart = await dollarsLeft();
  if (atStart <= MARGIN) {
    log(`The spend budget (Rs ${process.env.LIBRARY_BUDGET_INR} since ${since}) is used up. Tagging stops until Mayur restarts it.`);
    // With batches, answers already paid for still come back and are saved.
    if (process.env.LIBRARY_BATCH !== "1") return;
  }
  if (atStart !== Infinity) log(`Spend budget: $${atStart.toFixed(2)} left of Rs ${process.env.LIBRARY_BUDGET_INR}.`);
  // ANTHROPIC_API_KEY set: the Claude API credits pay. Otherwise through Reel Studio.
  const claude = claudeFrom(process.env);
  log(`Claude: ${claude.kind === "anthropic" ? "the Claude API (your Claude credits)" : claude.model}.`);
  // The brands, houses and their own words, as they are in Settings → Brands.
  const places = await api.places().then((r) => (Array.isArray(r?.places) && r.places.length ? r.places : null)).catch(() => null);
  if (places) log(`Places from Reel Studio: ${places.map((p) => p.slug).join(", ")}.`);
  else log("Could not read the places from Reel Studio: using the built-in ones.");
  const where = places ?? DEFAULT_PLACES;
  const system = librarySystem(where);
  const schema = librarySchema(where);
  const contexts = contextsOf(where);
  const houses = housesOf(where);
  const token = await googleToken(process.env);
  const folderId = await findLibrary(token);
  const files = await listLibrary(token, folderId);
  log(`The robot can read the library: ${files.length} photos and videos.`);

  // Lean asking (20 Dec 2026, after Neon's monthly transfer ran out): each
  // part asks only about its own files, and Reel Studio answers only the ones
  // that still need a look; a file it leaves out is done.
  // --shard=1/3: three runs side by side each take their own third of the files (13 Dec 2026).
  const [part, parts] = (process.argv.find((a) => a.startsWith("--shard="))?.slice(8) || "0/1").split("/").map(Number);
  const mine = parts > 1 ? files.filter((f) => shardOf(f.id, parts) === part) : files;
  const asked = mine;
  const states = {};
  for (let i = 0; i < asked.length; i += 500) {
    const chunk = asked.slice(i, i + 500);
    const r = await api.libraryStates(chunk.map((f) => ({ id: f.id, name: f.name })));
    if (r.open) for (const f of chunk) states[f.id] = "done";
    Object.assign(states, r.states);
  }
  const count = (s) => Object.values(states).filter((x) => x === s).length;
  log(`In this part: new ${count("new")}, to link ${count("link")}, to check ${count("check")}, done ${count("done")}.`);

  // Photos from Drive's previews (LIBRARY_PHOTOS_PREVIEW=1): only photos, no
  // downloads, for when Drive refuses downloads (14 Dec 2026).
  const photosPreview = process.env.LIBRARY_PHOTOS_PREVIEW === "1";
  // LIBRARY_FIRST_LOOK=1 (video lane, Mayur 17 Dec 2026): when Drive's daily
  // download limit is hit, new videos are tagged from their preview picture.
  const firstLooks = process.env.LIBRARY_FIRST_LOOK === "1";
  if (photosPreview) log("Photos only, from Drive's previews (no downloads).");
  const videosFirst = !photosPreview && process.env.LIBRARY_VIDEOS_FIRST === "1";
  if (videosFirst) log(`Videos first: ${asked.filter((f) => f.mimeType.startsWith("video/") && states[f.id] && states[f.id] !== "done").length} videos still to look at.`);
  // Saves what Claude saw about one file (one at a time, or from a batch).
  let saved = 0;
  let smoking = 0;
  let moved = 0;
  const fileAway = process.env.LIBRARY_FILE_AWAY === "1";
  // Only part 0 makes folders (three parts run at once: each would make its own).
  const makesFolders = part === 0;
  if (fileAway && makesFolders) {
    try {
      await ensureUploadFolders(token, FOLDERS);
    } catch (error) {
      log(`Could not make the upload folders (${error.message}). Is the robot an Editor of the library folder?`);
    }
  }
  const save = async (file, seen, thumb, gps) => {
    const gpsHouse = housesNear(gps, houses);
    if (gpsHouse.length) {
      seen.context = contextWithGps(seen.context, gpsHouse);
      seen.tags = [...new Set([...seen.tags, "gps"])];
    }
    // Who uploaded it ("Bipasha content" → from-bipasha), kept after it moves.
    // Seen only from Drive's preview picture: tagged "first-look", looked at
    // properly once Drive allows downloads again (17 Dec 2026).
    if (file.firstLook) seen.tags = [...new Set([...seen.tags, "first-look"])];
    const uploader = uploaderOf(file.path);
    if (uploader) seen.tags = [...new Set([...seen.tags, `from-${uploader}`])];
    // File it away (LIBRARY_FILE_AWAY=1): new uploads only, a move, never a delete.
    let path = file.path;
    const dest = fileAway && (mayFileAway(file.path) || misplaced(file.path, seen)) ? destinationFor(seen) : null;
    if (dest && dest !== file.path && file.parentId) {
      try {
        const to = await folderAt(token, FOLDERS, dest, makesFolders);
        if (to && to !== file.parentId) {
          await moveFile(token, file.id, file.parentId, to);
          await api.libraryMoved({ driveId: file.id, name: file.name, from: file.path ?? "", to: dest }).catch(() => {});
          path = dest;
          moved++;
        }
      } catch (error) {
        log(`${file.name}: could not move it to ${dest} (${error.message}); it stays where it is.`);
      }
    }
    await api.saveLibraryLook({
      driveId: file.id,
      name: file.name,
      path,
      type: String(file.mimeType).startsWith("video/") ? "video" : "photo",
      date: file.date ?? filmedOn(file),
      ...seen,
      // 18 Dec 2026 (Mayur): no thumbnails are sent or stored any more (they
      // filled the free database and Vercel's transfer); the app shows Drive's
      // own preview. LIBRARY_SEND_THUMBS=1 would turn it back on.
      thumb: process.env.LIBRARY_SEND_THUMBS === "1" ? (thumb ?? null) : null,
    });
    saved++;
    if (seen.smoking) {
      smoking++;
      log(`${file.name}: shows smoking. It will never be used in a reel.`);
    }
  };

  // Compare (LIBRARY_COMPARE_MODEL, 14 Dec 2026): ask another model about
  // photos already tagged, save nothing, and keep its answers as an artifact
  // so they can be laid beside what Sonnet said.
  const compareModel = process.env.LIBRARY_COMPARE_MODEL;
  if (compareModel && claude?.kind === "anthropic") {
    const done = mine.filter((f) => String(f.mimeType ?? "").startsWith("image/") && states[f.id] === "done" && folderRank(f.path) !== null).slice(0, max);
    const other = { ...claude, model: compareModel };
    const out = [];
    for (const file of done) {
      try {
        const { stills } = await previewOf(token, file);
        if (!stills.length) continue;
        const reply = await askClaude(other, { system, prompt: libraryPrompt(file), schema, stills });
        const seen = reply.stopReason === "refusal" ? null : parseLibraryLook(reply.text ?? "", contexts);
        out.push({ driveId: file.id, name: file.name, seen });
        // Also in the log: artifacts live on a storage host that can't always be reached.
        log(`COMPARE ${JSON.stringify({ driveId: file.id, context: seen?.context ?? null, kind: seen?.kind ?? null, child: seen?.child ?? null, smoking: seen?.smoking ?? null, alcohol: seen?.alcohol ?? null, tags: seen?.tags ?? [], description: seen?.description ?? null })}`);
      } catch (error) {
        log(`${file.name}: ${error.message}`);
      }
    }
    const dir = join(process.env.RUNNER_TEMP || tmpdir(), "library-batch");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "sidecar.json"), seal({ model: compareModel, files: out }));
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `batch_name=library-compare-s${part}-${Date.now()}\nbatch_dir=${dir}\n`);
    log(`Compared ${out.length} photos with ${compareModel}; nothing saved.`);
    return;
  }

  // Batches (LIBRARY_BATCH=1, Claude API key only): half price, answers later.
  const batchMode = process.env.LIBRARY_BATCH === "1" && claude?.kind === "anthropic";
  let stopped = false;
  let waiting = 0;
  let sent = 0;
  const skip = new Set();
  if (batchMode) {
    // 1. Collect the batches this part sent earlier.
    for (const p of await pendingBatches(part).catch((e) => (log(`Could not list the batches sent earlier: ${e.message}`), []))) {
      try {
        const side = await readSidecar(p.artifactId);
        const b = await claude.client.messages.batches.retrieve(p.batchId);
        if (b.processing_status !== "ended") {
          for (const id of Object.keys(side.files)) skip.add(driveIdOf(id));
          waiting += Object.keys(side.files).length;
          log(`Batch ${p.batchId}: Claude is still on it (${Object.keys(side.files).length} files).`);
          continue;
        }
        let got = 0;
        let failed = 0;
        for await (const line of await claude.client.messages.batches.results(p.batchId)) {
          const f = side.files[line.custom_id];
          const r = readResult(line);
          if (!f) continue;
          if (!r.ok) {
            log(`${f.name}: the batch could not do it (${r.why}); it is tried again later.`);
          failed++;
            continue;
          }
          if (r.usage) await api.spend({ source: "library", model: r.model ?? claude.model, pays: "claude", usage: r.usage, batch: true }).catch(() => {});
          const seen = r.stopReason === "refusal" ? null : parseLibraryLook(r.text ?? "", contexts);
          if (!seen) {
            log(`${f.name}: Claude's answer could not be read; it is tried again later.`);
            continue;
          }
          try {
            await save({ id: driveIdOf(line.custom_id), name: f.name, path: f.path, parentId: f.parentId ?? null, mimeType: f.mimeType, date: f.date, firstLook: !!f.firstLook }, seen, f.thumb, f.gps);
            got++;
          } catch (error) {
            log(`${f.name}: ${error.message}`);
          }
        }
        await deleteArtifact(p.artifactId);
        log(`Batch ${p.batchId}: saved ${got} of ${Object.keys(side.files).length}${failed ? `, ${failed} not done by Claude` : ""}.`);
      } catch (error) {
        log(`Batch ${p.batchId}: ${error.message}`);
      }
    }
  }

  // 2. Look at new files: as one batch, or one at a time.
  const left0 = await dollarsLeft().catch(() => 0);
  const room = batchMode ? filesAffordable(left0, waiting, max) : max;
  const isPhoto = (f) => String(f.mimeType ?? "").startsWith("image/");
  const isVideo = (f) => String(f.mimeType ?? "").startsWith("video/");
  // The video lane leaves photos to the photo lane, so the two never send the same file.
  const videosOnly = process.env.LIBRARY_LANE === "videos";
  const pool = (list) => (photosPreview ? list.filter(isPhoto) : videosOnly ? list.filter(isVideo) : list);
  const work = workList(pool(mine).filter((f) => !skip.has(f.id)), states, room, videosFirst);
  if (batchMode && room === 0 && left0 !== Infinity) {
    log("The spend budget is used up once the batches out come back. No new files are sent.");
    stopped = true;
  }
  const requests = [];
  const sidecar = { files: {} };
  let refusedInARow = 0;
  let driveBlocked = false;
  for (const [i, file] of work.entries()) {
    if (!batchMode && i > 0 && i % 10 === 0 && (await dollarsLeft().catch(() => 0)) <= MARGIN) {
      log("The spend budget is used up. Tagging stops until Mayur restarts it.");
      stopped = true;
      break;
    }
    try {
      // Drive's download limit hit (video lane): a video already given a first
      // look waits for downloads; a new one gets a first look from its preview.
      if (driveBlocked && states[file.id] === "firstlook") continue;
      const fromPreview = photosPreview || driveBlocked;
      let { stills, thumb, refused } = fromPreview ? await previewOf(token, file) : await stillsOf(token, file);
      if (stills.length === 0 && !fromPreview) {
        const why = await driveRefusal(token, file);
        // 416 = the file is empty or cut short: skip it, but it says nothing
        // about Drive letting the robot in, so it doesn't count to the stop rule.
        if (/^416\b/.test(String(why))) {
          log(`${file.name}: the file is empty in Drive (416); skipped.`);
          continue;
        }
        refusedInARow = why ? refusedInARow + 1 : 0;
        if (/quota|limit/i.test(String(why)) && firstLooks && states[file.id] !== "firstlook") {
          // Drive's daily download limit: from here on this run uses previews.
          driveBlocked = true;
          log(`Google Drive's download limit is hit (${why}). New videos get a first look from Drive's preview picture until it resets.`);
          ({ stills, thumb, refused } = await previewOf(token, file));
        } else if (refusedInARow >= 5) {
          log(`Google Drive refused 5 files in a row (${why}). This run stops; the next timed run tries again.`);
          driveBlocked = true;
          break;
        } else {
          log(`${file.name}: could not take a still${why ? ` (Google Drive: ${why})` : ""}; skipped.`);
          continue;
        }
      }
      if (stills.length === 0) {
        log(`${file.name}: no preview (${refused ?? "none"}); skipped.`);
        continue;
      }
      const firstLook = driveBlocked && !photosPreview;
      if (firstLook) file.firstLook = true;
      refusedInARow = 0;
      const gps = await gpsOf(token, file).catch(() => null);
      if (batchMode) {
        const customId = customIdOf(file.id);
        if (!customId) continue;
        requests.push(batchRequest(claude.model, { customId, system, prompt: libraryPrompt(file), schema, stills }));
        sidecar.files[customId] = { name: file.name, path: file.path, parentId: file.parentId ?? null, mimeType: file.mimeType, date: filmedOn(file), thumb: process.env.LIBRARY_SEND_THUMBS === "1" && thumb ? thumb.toString("base64") : null, gps, firstLook: !!file.firstLook };
        continue;
      }
      const reply = await askClaude(claude, { system, prompt: libraryPrompt(file), schema, stills });
      const seen = reply.stopReason === "refusal" ? null : parseLibraryLook(reply.text ?? "", contexts);
      if (!seen) {
        log(`${file.name}: Claude's answer could not be read; it is tried again next run.`);
        continue;
      }
      await save(file, seen, thumb ? thumb.toString("base64") : null, gps);
    } catch (error) {
      if (/run out/i.test(error.message)) {
        log(error.message);
        break;
      }
      log(`${file.name}: ${error.message}`);
    }
  }
  if (batchMode && requests.length) {
    try {
      const b = await claude.client.messages.batches.create({ requests });
      const dir = join(process.env.RUNNER_TEMP || tmpdir(), "library-batch");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "sidecar.json"), seal(sidecar));
      if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `batch_name=${artifactPrefix(part)}${b.id}\nbatch_dir=${dir}\n`);
      sent = requests.length;
      log(`Sent ${sent} files to Claude as batch ${b.id} (about $${(sent * BATCH_FILE_USD).toFixed(2)}). A later run saves the answers.`);
    } catch (error) {
      log(`Could not send the batch: ${error.message}`);
    }
  }
  // Only waiting on Claude: wait here a while (up to 15 minutes) rather than
  // start a new run straight away, which lists all of Drive again.
  if (batchMode && sent === 0 && waiting > 0 && saved === 0) {
    log("Nothing new to send; waiting 5 minutes for the batches out.");
    await new Promise((r) => setTimeout(r, 5 * 60_000));
  }
  // Re-file already-tagged files from their saved labels, no Claude (14 Dec
  // 2026): the Takeout backfill out of the Inbox, and his corrections out of
  // "99 For Mayur to review". Up to 300 moves a part a run.
  let refiled = 0;
  if (fileAway) {
    const candidates = mine.filter((f) => (states[f.id] === "done" || states[f.id] === "firstlook") && f.parentId && (mayFileAway(f.path) || /^(99|01|02)\b/.test(String(f.path ?? ""))));
    for (let i = 0; i < candidates.length && refiled < 300; i += 500) {
      const chunk = candidates.slice(i, i + 500);
      const got = await api.libraryLabels(chunk.map((f) => f.id)).catch(() => null);
      const byId = new Map((got?.labels ?? []).map((l) => [l.driveId, l]));
      for (const f of chunk) {
        if (refiled >= 300) break;
        const l = byId.get(f.id);
        if (!l || !mayRefile(f.path, l.tags, l.context)) continue;
        const dest = destinationFor({ context: l.context, tags: l.tags });
        if (!dest || dest === f.path) continue;
        try {
          const to = await folderAt(token, FOLDERS, dest, makesFolders);
          if (!to || to === f.parentId) continue;
          await moveFile(token, f.id, f.parentId, to);
          await api.libraryRefiled({ driveId: f.id, name: f.name, from: f.path ?? "", to: dest }).catch(() => {});
          refiled++;
        } catch (error) {
          log(`${f.name}: could not re-file it to ${dest} (${error.message}).`);
        }
      }
    }
    if (refiled) log(`Re-filed ${refiled} already-tagged files from their saved labels.`);
  }
  const p = await api.libraryProgress();
  log(`Looked at ${saved} of ${work.length} (${smoking} with smoking${moved ? `, ${moved} filed away` : ""}). Library: ${p.clips} clips, ${p.inDrive} linked to Drive, ${p.checked} checked, ${p.smoking} with smoking.`);
  // More waiting, and this run got somewhere: the workflow starts the next run
  // itself (GitHub's timed runs get skipped when it is busy). A run that saved
  // nothing never asks for another, so a stuck file can't loop forever.
  const left = workList(pool(mine), states, Infinity, videosFirst).length - saved - sent;
  log(`Still to look at in this part: ${left}.`);
  // Batches still out (or just sent) always need a later run to collect them,
  // even once the budget is used up; new work only while the budget lasts.
  // Only when this run got somewhere (20 Dec 2026): before, batch mode asked
  // for another run whenever anything was left, so runs that could read
  // nothing (Drive's limit) restarted every few minutes all day. Now such a
  // part waits for the next timed run, every 6 hours.
  const more = sent > 0 || waiting > 0 || (!stopped && !driveBlocked && saved > 0 && left > 0);
  if (process.env.GITHUB_OUTPUT && more) await appendFile(process.env.GITHUB_OUTPUT, "more=true\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    logError(error);
    process.exitCode = 1;
  });
}
