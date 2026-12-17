#!/usr/bin/env node
// The shoot checker: runs on GitHub's computers four times a day, without
// Mayur's laptop.
//   07:00 India  morning  check new clips quietly, then email each person
//                         today's and tomorrow's shots, the guide, the upload
//                         folder, camera tips, and feedback from the night
//   13:00, 19:00 check    check new clips and email feedback, clip by clip
//   01:00        night    check new clips quietly; feedback goes out at 07:00
// It only reads Google Drive: it never moves, renames or deletes a file.
//
//   node run.mjs                 picks the mode from the time in India
//   node run.mjs --mode=check    or say which
//   node run.mjs --dry           save nothing, write emails as files
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { claudeFrom, look } from "./lib/ai.mjs";
import { download, googleToken, listMedia, uploaderEmail } from "./lib/drive.mjs";
import { feedbackEmail, morningEmail, shotsForMorning } from "./lib/emails.mjs";
import { review } from "./lib/judge.mjs";
import { measure } from "./lib/measure.mjs";
import { addressFor, byPerson, extraFoldersFrom, filmers, foldersFor, whoFilmed } from "./lib/people.mjs";
import { indiaToday, studio } from "./lib/reelstudio.mjs";
import { mailer } from "./lib/send.mjs";

import { log, logError } from "./lib/log.mjs";

/** morning, check or night, from the hour in India (GitHub's timer can run late). */
export function modeAt(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }).format(now));
  if (hour < 6) return "night";
  if (hour < 11) return "morning";
  return "check";
}

function args(argv) {
  const out = {};
  for (const a of argv) {
    const [k, v] = a.replace(/^--/, "").split("=");
    out[k] = v ?? true;
  }
  return out;
}

/** Finds, measures and judges every new photo and video in the upload folders. */
async function checkNewClips(plan) {
  const token = await googleToken(process.env);
  if (!token) {
    log("No Google robot account yet (no GOOGLE_ACCESS_TOKEN or GOOGLE_SERVICE_ACCOUNT_JSON): skipping the clip check.");
    return [];
  }
  const days = Number(process.env.CHECKER_LOOKBACK_DAYS || 3);
  const max = Number(process.env.CHECKER_MAX_CLIPS || 25);
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const extra = extraFoldersFrom(process.env.CHECKER_EXTRA_FOLDERS);
  const folderIds = [...new Set([...plan.folders.map((f) => f.id), ...extra.map((f) => f.id)])];

  const seen = new Set(plan.reviewed);
  const files = [];
  for (const id of folderIds) {
    try {
      for (const f of await listMedia(token, id, since)) {
        if (seen.has(f.id)) continue;
        seen.add(f.id);
        files.push(f);
      }
    } catch (error) {
      log(error.message);
    }
  }
  files.sort((a, b) => a.createdTime.localeCompare(b.createdTime));
  log(`${files.length} new file(s) in ${folderIds.length} folder(s)${files.length > max ? `; checking the first ${max}` : ""}.`);

  const claude = claudeFrom();
  log(claude ? `Claude: ${claude.model}.` : "Claude is not switched on: using plain notes.");
  const dir = await mkdtemp(join(tmpdir(), "shoot-checker-"));
  const reviews = [];
  try {
    for (const [i, f] of files.slice(0, max).entries()) {
      const person = whoFilmed({ folderId: f.folderId, uploaderEmail: uploaderEmail(f) }, plan, extra);
      const path = join(dir, `clip-${i}${extname(f.name).slice(0, 6) || ".bin"}`);
      try {
        await download(token, f, path);
      } catch (error) {
        log(`Skipped ${f.name}: ${error.message}`);
        continue;
      }
      const { measures, stills } = await measure(path);
      await rm(path, { force: true });
      if (measures.error) {
        log(`Could not read ${f.name}; it will be tried again next time.`);
        seen.delete(f.id);
        continue;
      }
      const reader = person ?? { name: plan.owner?.name ?? "", language: "en", camera: "phone" };
      const shots = plan.shots.filter((s) => !s.personId || !person || s.personId === person.id);
      let seenByClaude = null;
      try {
        seenByClaude = await look(claude, { stills, measures, fileName: f.name, person: reader, shots });
      } catch (error) {
        log(`Claude could not look at ${f.name} (${error.status ?? error.message}); using plain notes.`);
      }
      const r = review(measures, seenByClaude, reader.language === "hi" ? "hi" : "en", { camera: reader.camera });
      reviews.push({
        driveFileId: f.id,
        fileName: f.name,
        folderId: f.folderId,
        isVideo: f.mimeType.startsWith("video/"),
        filmedBy: person?.id ?? null,
        shotTaskId: seenByClaude?.shotId ?? null,
        uploadedAt: f.createdTime,
        verdict: r.verdict,
        score: r.score,
        checks: r.checks,
        summary: r.summary,
        tips: r.tips,
        measures: { ...measures, levels: r.levels, claude: Boolean(seenByClaude) },
      });
      log(`${f.name}: ${r.verdict} (${r.score})${person ? "" : ", filmer unknown"}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return reviews;
}

/** The emails for this run, as { to, subject, html, text, reviewIds }. */
export function emailsFor(mode, plan, reviews) {
  if (mode === "night") return [];
  const out = [];
  const groups = byPerson(reviews);
  const done = new Set();
  if (mode === "morning") {
    for (const person of filmers(plan)) {
      const addr = addressFor(person, plan);
      if (!addr) continue;
      const earlier = groups.get(person.id) ?? [];
      const mail = morningEmail({
        person,
        shots: shotsForMorning(plan.shots, person.id, plan.today),
        folders: foldersFor(person, plan),
        earlier,
        today: plan.today,
        preview: addr.preview,
      });
      out.push({ to: addr.to, ...mail, reviewIds: earlier.map((r) => r.id) });
      done.add(person.id);
    }
  }
  for (const [personId, list] of groups) {
    if (personId !== null && done.has(personId)) continue;
    const person = plan.people.find((p) => p.id === personId) ?? null;
    if (person) {
      const addr = addressFor(person, plan);
      if (addr) out.push({ to: addr.to, ...feedbackEmail({ person, reviews: list, preview: addr.preview }), reviewIds: list.map((r) => r.id) });
    } else if (plan.owner?.email) {
      const owner = { name: plan.owner.name, language: "en" };
      out.push({ to: plan.owner.email, ...feedbackEmail({ person: owner, reviews: list, unknown: true }), reviewIds: list.map((r) => r.id) });
    }
  }
  return out;
}

async function main() {
  const opts = args(process.argv.slice(2));
  const mode = ["morning", "check", "night"].includes(opts.mode) ? opts.mode : modeAt();
  const dry = Boolean(opts.dry);
  if (!process.env.REEL_STUDIO_KEY) {
    log("Not set up yet: REEL_STUDIO_KEY is missing. Nothing to do.");
    return;
  }
  const api = studio();
  const today = indiaToday();
  log(`Shoot checker, ${mode} run, ${today}${dry ? " (dry run)" : ""}.`);
  // Spark's trend of the week, first thing in the morning (once a week; later
  // calls that week do nothing), so a trend's shots and guide make today's email.
  if (mode === "morning" && !dry) {
    try {
      log(`Trends: ${(await api.trends(today)).note ?? "done"}`);
    } catch (error) {
      log(`Trends: skipped (${error.message})`);
    }
  }
  const plan = await api.plan(today);

  // 1. Check new clips and save the feedback first, so nothing is lost if email fails.
  const fresh = await checkNewClips(plan);
  let saved = {};
  if (fresh.length && !dry) {
    for (let i = 0; i < fresh.length; i += 20) Object.assign(saved, (await api.saveReviews(fresh.slice(i, i + 20))).saved);
  } else if (dry) {
    saved = Object.fromEntries(fresh.map((r, i) => [r.driveFileId, `dry-${i}`]));
  }
  const shotText = new Map(plan.shots.map((s) => [s.id, s.description]));
  const newReviews = fresh
    .filter((r) => saved[r.driveFileId])
    .map((r) => ({ ...r, id: saved[r.driveFileId], filmedById: r.filmedBy, shotDescription: r.shotTaskId ? shotText.get(r.shotTaskId) ?? null : null }));
  const pending = [...plan.unsent, ...newReviews.filter((r) => !plan.unsent.some((u) => u.id === r.id))];

  // 2. Email.
  const mail = mailer(dry ? { ...process.env, EMAIL_MODE: "files" } : process.env);
  if (!dry && mail.mode === "files" && mode !== "night") log("No email sender set up yet: writing emails as files instead.");
  const emailed = [];
  for (const e of emailsFor(mode, plan, pending)) {
    try {
      await mail.send(e);
      emailed.push(...e.reviewIds);
    } catch (error) {
      log(`An email did not send: ${error.message}`);
    }
  }
  log(`${fresh.length} clip(s) checked, ${emailed.length} feedback note(s) ${mail.mode === "files" ? "written to files, not sent" : "emailed"}.`);

  // 3. Mark what went out (file mode is a dry run: nothing is marked sent).
  if (!dry) await api.finish(mail.mode === "files" ? [] : emailed.filter((id) => !id.startsWith("dry-")));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    logError(error);
    process.exitCode = 1;
  });
}
