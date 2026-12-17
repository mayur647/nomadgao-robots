// Claude looks at a few still frames of a clip, plus what ffmpeg measured,
// and answers in a fixed JSON shape: how each check looks, which shot it is,
// and warm feedback in the person's language.
//
// Three ways to reach Claude:
//   no AI key (normal)  → through Reel Studio (/api/checker/look), which uses
//                         Vercel's own sign-in to the AI Gateway: no key is
//                         stored anywhere and the Vercel team's AI credit pays
//   ANTHROPIC_API_KEY   → Anthropic directly
//   AI_GATEWAY_API_KEY  → Vercel AI Gateway with a key of its own
// Claude off or unreachable: the robot still runs, with plain written notes
// (see judge.mjs).
import Anthropic from "@anthropic-ai/sdk";
import { LOOK_SCHEMA, SYSTEM, lookPrompt, parseLook } from "./prompt.mjs";
import { studio } from "./reelstudio.mjs";

export const MODEL = process.env.CHECKER_MODEL || "claude-opus-5-5";
const GATEWAY = "https://ai-gateway.vercel.sh";

/** The AI Gateway's name for a Claude model: "claude-opus-5-5" → "anthropic/claude-opus-5.5". */
export function gatewayModel(model) {
  if (model.includes("/")) return model;
  return `anthropic/${model.replace(/-(\d+)-(\d+)$/, "-$1.$2")}`;
}

/**
 * Which way to reach Claude, from the environment. null = Claude is off.
 * @param {Record<string, string | undefined>} [env]
 */
export function claudeFrom(env = process.env) {
  if (env.ANTHROPIC_API_KEY) return { kind: "anthropic", client: new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }), model: MODEL };
  if (env.AI_GATEWAY_API_KEY) {
    return { kind: "gateway", client: new Anthropic({ apiKey: env.AI_GATEWAY_API_KEY, baseURL: GATEWAY }), model: gatewayModel(MODEL) };
  }
  if (env.REEL_STUDIO_KEY) {
    return { kind: "studio", studio: studio({ url: env.REEL_STUDIO_URL || undefined, key: env.REEL_STUDIO_KEY }), model: "Claude Opus 5.5, through Reel Studio" };
  }
  return null;
}

function request(claude, { stills, prompt, withFormat, system = SYSTEM, schema = LOOK_SCHEMA }) {
  const content = [
    ...stills.map((buf) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: buf.toString("base64") } })),
    { type: "text", text: prompt },
  ];
  const body = {
    model: claude.model,
    max_tokens: 16000,
    system,
    output_config: { effort: "medium", ...(withFormat ? { format: { type: "json_schema", schema } } : {}) },
    messages: [{ role: "user", content }],
  };
  if (!withFormat) body.messages[0].content.push({ type: "text", text: `Answer with only a JSON object matching this schema:\n${JSON.stringify(schema)}` });
  const send = (b) =>
    claude.kind === "anthropic"
      ? // If a safety check declines, Anthropic retries on its recommended model.
        claude.client.beta.messages.create({ ...b, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
      : claude.client.messages.create(b);
  // A cheaper model (CHECKER_MODEL) may not take the effort setting: then ask once without it.
  return send(body).then(async (reply) => {
    await reportSpend(claude, reply);
    return reply;
  }).catch((error) => {
    if (error?.status === 400 && /effort/i.test(String(error?.message ?? ""))) {
      const rest = { ...body.output_config };
      delete rest.effort;
      return send({ ...body, output_config: rest }).then(async (reply) => {
        await reportSpend(claude, reply);
        return reply;
      });
    }
    throw error;
  });
}

let spendDoor;
/**
 * Tells Reel Studio what a call used (tokens), for the spend log and Mayur's
 * morning digest (13 Dec 2026). Never stops the robot: a failed report is skipped.
 */
async function reportSpend(claude, reply) {
  if (!reply?.usage || !process.env.REEL_STUDIO_KEY) return;
  try {
    spendDoor ??= studio({ url: process.env.REEL_STUDIO_URL || undefined, key: process.env.REEL_STUDIO_KEY });
    const source = (process.argv[1] ?? "robot").split(/[\\/]/).pop().replace(/\.mjs$/, "");
    await spendDoor.spend({ source, model: reply.model ?? claude.model, pays: claude.kind === "anthropic" ? "claude" : "vercel", usage: reply.usage });
  } catch {
    // skipped
  }
}

/** Asks Claude with a key of the robot's own. Returns { stopReason, text }. */
async function askDirect(claude, { stills, prompt, system, schema }) {
  let reply;
  try {
    reply = await request(claude, { stills, prompt, withFormat: true, system, schema });
  } catch (error) {
    // Out of credit: say so plainly, so the run can stop.
    if (error instanceof Anthropic.APIError && (error.status === 402 || /credit balance/i.test(error.message))) {
      throw new Error("Claude did not answer: the Claude API credits have run out: top them up at console.anthropic.com.");
    }
    // The gateway (or an older route) may not take the JSON format: ask in words instead.
    if (error instanceof Anthropic.BadRequestError) reply = await request(claude, { stills, prompt, withFormat: false, system, schema });
    else throw error;
  }
  return { stopReason: reply.stop_reason, text: reply.content.filter((b) => b.type === "text").map((b) => b.text).join("") };
}

/**
 * Asks Claude any question about a few stills (base64 JPEG Buffers), in the
 * shape of `schema`. Returns { stopReason, text }. With ANTHROPIC_API_KEY the
 * Claude API credits pay; through Reel Studio, whatever Reel Studio uses.
 */
export async function askClaude(claude, { system, prompt, schema, stills }) {
  return claude.kind === "studio"
    ? claude.studio.look({ system, prompt, schema, stills: stills.map((buf) => buf.toString("base64")) })
    : askDirect(claude, { stills, prompt, system, schema });
}

/**
 * Asks Claude to look at one clip. Returns the cleaned answer, or null when
 * Claude is off, declined, or answered in a shape we can't read (the robot
 * then uses its plain notes).
 */
export async function look(claude, { stills, measures, fileName, person, shots }) {
  if (!claude || !stills?.length) return null;
  const prompt = lookPrompt({ measures, fileName, person, shots });
  const reply =
    claude.kind === "studio"
      ? await claude.studio.look({ system: SYSTEM, prompt, schema: LOOK_SCHEMA, stills: stills.map((buf) => buf.toString("base64")) })
      : await askDirect(claude, { stills, prompt });
  if (reply.stopReason === "refusal" || reply.stopReason === "max_tokens") return null;
  const parsed = parseLook(reply.text ?? "");
  if (parsed?.shotId && !shots.some((s) => s.id === parsed.shotId)) parsed.shotId = null;
  return parsed;
}
