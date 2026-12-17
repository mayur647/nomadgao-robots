#!/usr/bin/env node
// Spark render's first step: is there anything to make? Prints jobs=<n> for
// GitHub, so a run with nothing to do stops in seconds (no ffmpeg install,
// fewer GitHub minutes). No packages needed.
const base = (process.env.REEL_STUDIO_URL || "https://reel-studio-lac.vercel.app").replace(/\/+$/, "");
const key = process.env.REEL_STUDIO_KEY;
let n = 0;
if (key) {
  try {
    const res = await fetch(`${base}/api/checker/render`, { headers: { Authorization: `Bearer ${key}` } });
    if (res.ok) n = ((await res.json()).jobs ?? []).length;
    else console.log(`Reel Studio answered ${res.status}.`);
  } catch (error) {
    console.log(`Reel Studio didn't answer: ${error instanceof Error ? error.message : error}`);
  }
}
console.log(`${n} Spark job(s) waiting.`);
if (process.env.GITHUB_OUTPUT) {
  const { appendFileSync } = await import("node:fs");
  appendFileSync(process.env.GITHUB_OUTPUT, `jobs=${n}\n`);
}
