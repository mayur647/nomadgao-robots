// Message Batches for the media library (Mayur, 14 Dec 2026: "should the robot
// work on batch processing to save API costs?"). Batched requests cost half the
// list price; answers come back later (most within an hour, at most 24 hours).
//
// A run sends its files to Claude as one batch, and keeps what it needs to save
// them later (the thumbnail, where it was filmed, the file's details) in a
// GitHub artifact named library-batch-s<part>-<batch id>. A later run of the
// same part collects the answers, saves them in Reel Studio and deletes the
// artifact. Only with ANTHROPIC_API_KEY (the Claude API credits).
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { unseal } from "./seal.mjs";

const run = promisify(execFile);

/** What one file is expected to cost in a batch, in dollars (half of the ~1.1 cents measured on 14 Dec 2026, rounded up). */
export const BATCH_FILE_USD = 0.007;

/** Artifact name prefix for one part (shard) of the run. */
// The video lane's batches carry a "v-" (17 Dec 2026: photos and videos run as
// two chains side by side, each collecting only its own batches).
const lane = () => (process.env.LIBRARY_LANE === "videos" ? "v-" : "");
export const artifactPrefix = (part) => `library-batch-${lane()}s${part}-`;

/** A Drive file id as a batch custom_id (letters, digits, - and _, at most 64). */
export function customIdOf(driveId) {
  const id = String(driveId ?? "");
  return /^[a-zA-Z0-9_-]{1,60}$/.test(id) ? `f-${id}` : null;
}
export const driveIdOf = (customId) => String(customId ?? "").replace(/^f-/, "");

/**
 * One batched request: the same question the robot asks one at a time, without
 * the settings batches don't take (fallbacks). The system prompt is marked for
 * caching, since every file shares it.
 */
export function batchRequest(model, { customId, system, prompt, schema, stills }) {
  return {
    custom_id: customId,
    params: {
      model,
      max_tokens: 16000,
      // Kept for an hour: a batch's files run side by side, often after the
      // default 5 minutes, so the shorter keep saved nothing (14 Dec 2026:
      // ~4,600 input tokens a photo, most of it these instructions).
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral", ttl: "1h" } }],
      // No effort setting: Sonnet refuses it, and a batch can't retry without it
      // the way a single call does (14 Dec 2026: the first batches all errored).
      output_config: { format: { type: "json_schema", schema } },
      messages: [
        {
          role: "user",
          content: [
            ...stills.map((buf) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: buf.toString("base64") } })),
            { type: "text", text: prompt },
          ],
        },
      ],
    },
  };
}

/** One batch result line → { ok, stopReason, text, usage, model } (ok false when it errored, was canceled or expired). */
export function readResult(line) {
  const r = line?.result;
  if (r?.type !== "succeeded" || !r.message) {
    const e = r?.error?.error ?? r?.error;
    return { ok: false, why: [r?.type ?? "unknown", e?.type, e?.message].filter(Boolean).join(": ") };
  }
  const m = r.message;
  return {
    ok: true,
    stopReason: m.stop_reason,
    text: (m.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join(""),
    usage: m.usage,
    model: m.model,
  };
}

/** How many files a run may send: what the budget leaves after the batches still out, at BATCH_FILE_USD a file. */
export function filesAffordable(dollarsLeft, pendingFiles, max) {
  if (dollarsLeft === Infinity) return max;
  const free = dollarsLeft - pendingFiles * BATCH_FILE_USD;
  return Math.max(0, Math.min(max, Math.floor(free / BATCH_FILE_USD)));
}

/** Calls the GitHub API with the run's own token (gh is on GitHub's computers). */
async function gh(args, opts = {}) {
  const { stdout } = await run("gh", ["api", ...args], { maxBuffer: 64 * 1024 * 1024, encoding: opts.encoding ?? "utf8" });
  return stdout;
}

/** The batches this part sent earlier and hasn't collected: [{ artifactId, batchId }]. */
export async function pendingBatches(part, repo = process.env.GITHUB_REPOSITORY) {
  if (!repo) return [];
  const out = [];
  for (let page = 1; page <= 5; page++) {
    const r = JSON.parse(await gh([`repos/${repo}/actions/artifacts?per_page=100&page=${page}`]));
    for (const a of r.artifacts ?? []) {
      if (!a.expired && a.name.startsWith(artifactPrefix(part))) out.push({ artifactId: a.id, batchId: a.name.slice(artifactPrefix(part).length) });
    }
    if ((r.artifacts ?? []).length < 100) break;
  }
  return out;
}

/** The saved details of a batch's files: { files: { [customId]: { driveId, name, path, mimeType, date, thumb, gps } } }. */
export async function readSidecar(artifactId, repo = process.env.GITHUB_REPOSITORY) {
  const dir = await mkdtemp(join(tmpdir(), "side-"));
  try {
    const zip = await gh([`repos/${repo}/actions/artifacts/${artifactId}/zip`], { encoding: "buffer" });
    await writeFile(join(dir, "a.zip"), zip);
    await run("unzip", ["-q", "-o", join(dir, "a.zip"), "-d", dir]);
    return unseal(await readFile(join(dir, "sidecar.json"), "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function deleteArtifact(artifactId, repo = process.env.GITHUB_REPOSITORY) {
  await gh(["-X", "DELETE", `repos/${repo}/actions/artifacts/${artifactId}`]);
}
