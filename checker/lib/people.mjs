// Who filmed a clip, which folders a person uploads to, and where each email
// goes. Pure functions over the plan Reel Studio hands the robot.

const PLACE_NAMES = {
  "hotpot-house": "The Hotpot House",
  nomadgao: "NomadGao",
  "nomadgao-dharamkot": "NomadGao Dharamkot",
  "nomadgao-goa": "NomadGao Goa",
};

export const placeName = (slug) =>
  PLACE_NAMES[slug] ?? String(slug).split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

/**
 * The team members who get a morning shot list: staff, plus anyone with a shot to film.
 * @param {Record<string, any>} plan
 * @returns {Array<Record<string, any>>}
 */
export function filmers(plan) {
  const withShots = new Set(plan.shots.map((s) => s.personId).filter(Boolean));
  return plan.people.filter((p) => p.role === "staff" || withShots.has(p.id));
}

/**
 * Who filmed a file: the person whose Google account uploaded it; else, if
 * only one staff member films for the folder's places, them; else nobody
 * (the feedback then goes to Mayur, saying so).
 */
export function whoFilmed(file, plan, extraFolders = []) {
  const email = (file.uploaderEmail ?? "").toLowerCase();
  if (email) {
    const byEmail = plan.people.find((p) => p.email.toLowerCase() === email);
    if (byEmail) return byEmail;
  }
  const extra = extraFolders.find((f) => f.id === file.folderId && f.email);
  if (extra) {
    const named = plan.people.find((p) => p.email.toLowerCase() === extra.email.toLowerCase());
    if (named) return named;
  }
  const places = new Set(plan.folders.find((f) => f.id === file.folderId)?.places ?? []);
  if (!places.size) return null;
  const staff = plan.people.filter((p) => p.role === "staff" && p.places.some((pl) => places.has(pl)));
  return staff.length === 1 ? staff[0] : null;
}

/** The Drive folders a person should upload to, each with a friendly label. */
export function foldersFor(person, plan) {
  const out = new Map();
  for (const f of plan.folders) {
    if (f.places.some((pl) => person.places.includes(pl))) out.set(f.id, f.places.map(placeName).join(" + "));
  }
  for (const s of plan.shots) {
    if (s.personId === person.id && s.uploadFolderId && !out.has(s.uploadFolderId)) out.set(s.uploadFolderId, s.placeName);
  }
  if (!out.size) for (const f of plan.folders) out.set(f.id, f.places.map(placeName).join(" + "));
  return [...out].map(([id, label]) => ({ id, label }));
}

/**
 * Where an email for a person goes. While the team's emails are switched
 * off (the first days), everything goes to Mayur with a "Preview" banner.
 */
export function addressFor(person, plan) {
  if (plan.emailsToTeam && person?.email) return { to: person.email, preview: null };
  if (!plan.owner?.email) return null;
  if (person && person.email.toLowerCase() === plan.owner.email.toLowerCase()) return { to: plan.owner.email, preview: null };
  return { to: plan.owner.email, preview: person ? { name: person.name, email: person.email } : null };
}

/** Feedback grouped by who filmed it; key null = could not tell. */
export function byPerson(reviews) {
  const groups = new Map();
  for (const r of reviews) {
    const key = r.filmedById ?? null;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return groups;
}

/** CHECKER_EXTRA_FOLDERS: "folderId" or "folderId=person@email", comma separated. */
export function extraFoldersFrom(text) {
  return String(text ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [id, email] = part.split("=").map((s) => s.trim());
      return { id, email: email || null };
    })
    .filter((f) => /^[A-Za-z0-9_-]{10,80}$/.test(f.id));
}
