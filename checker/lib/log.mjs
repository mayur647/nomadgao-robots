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
  console.error(isPublic() ? `Stopped with an error (${(error?.name ?? "Error").slice(0, 40)}).` : msg);
};
