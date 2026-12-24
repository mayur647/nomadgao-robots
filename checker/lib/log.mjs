// The robots' log (17 Dec 2026). In a public repo (PUBLIC_LOGS=1) anyone can
// read the run logs, so only counts and states are printed: no file names,
// folder names, titles, people or Claude's descriptions. Everything else shows
// as "(details hidden)". In a private repo the full log prints as before.

const SAFE = [
  /^Sent \d+ files to Claude as batch \S+ \(about \$[\d.]+\)/,
  /^Batch \S+: (saved \d+ of \d+|Claude is still on it \(\d+ files\))/,
  /^Looked at \d+ of \d+/,
  /^Still to look at in this part: \d+/,
  /^Library: \d+/,
  /^Spend budget: \$[\d.]+ left/,
  /^The spend budget .* is used up/,
  /^Re-filed \d+ already-tagged files/,
  /^Nothing new to send/,
  /^Photos only/,
  /^Compared \d+ photos/,
  /^Google Drive refused 5 files in a row \(\d+ \w+\)/,
  /^No Claude key here/,
  /^Another run is already going/,
  /^(Done|Nothing to do|No jobs?)\b/i,
  /^Catalogue: \d+ clips, \d+ KB\./,
  /^Refreshed the sheet tab\b/,
  // Scores (score.mjs): counts and dollars only.
  /^Scores: (\d+ photos need one|sent \d+ of \d+|saved \d+|tokens in \d+|the budget is used up|an earlier batch is still out|Drive gave no previews)/,
  /^Scenes: looked at \d+ of \d+ videos, found \d+ scenes\./,
  /^Scenes: Drive refused, so this run stopped early/,
  /^The spend budget is used up\. Scenes/,
  /^Catalogue: Google won't let the robot open the sheet/,
];

/** File names, quoted text and folder paths taken out of a line that is otherwise safe. */
export function mask(text) {
  return String(text)
    .replace(/[^\s"“”()]+\.(jpe?g|png|heic|webp|gif|mp4|mov|m4v|avi|mkv|3gp|pdf|docx?)\b/gi, "[file]")
    .replace(/“[^”]*”|"[^"]*"/g, "[…]")
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, "[email]")
    .replace(/(?:[\w&'()-]+ ){0,4}[\w&'()-]+(?: \/ [\w&'() -]+)+/g, "[folder]");
}

export function publicLine(text) {
  const t = String(text);
  return SAFE.some((re) => re.test(t)) ? mask(t) : "(details hidden)";
}

const isPublic = () => process.env.PUBLIC_LOGS === "1";

export const log = (...parts) => {
  const time = new Date().toISOString().slice(11, 19);
  const text = parts.map((p) => (typeof p === "string" ? p : p instanceof Error ? p.message : JSON.stringify(p))).join(" ");
  console.log(time, isPublic() ? publicLine(text) : text);
};

/** For a run's last error: in public, only the kind of error. */
export const logError = (error) => {
  const msg = error instanceof Error ? error.message : String(error);
  console.error(isPublic() ? `Stopped with an error (${(error?.name ?? "Error").slice(0, 40)}${errorKind(msg)}).` : msg);
};

// Safe hints about what went wrong, never names or text from the library:
// the HTTP status, and well-known error words from Google, Claude or the network.
const KINDS = /\b(storageQuotaExceeded|insufficientFilePermissions|rateLimitExceeded|userRateLimitExceeded|downloadQuotaExceeded|quotaExceeded|overloaded(?:_error)?|rate_limit_error|api_error|not_found_error|invalid_request_error|authentication_error|permission_error|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|timed? ?out|aborted|fetch failed|Unexpected token|JSON)\b/i;
export function errorKind(msg) {
  const m = String(msg);
  const parts = [];
  const status = m.match(/\b(?:HTTP|status)\s*:?\s*([1-5]\d\d)\b|\b([45]\d\d)\b/i);
  if (status) parts.push(`HTTP ${status[1] ?? status[2]}`);
  const kind = m.match(KINDS);
  if (kind) parts.push(kind[1]);
  return parts.length ? `: ${parts.join(", ")}` : "";
}
