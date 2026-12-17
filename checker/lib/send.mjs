// Sends one email. Which way depends on the secrets Mayur sets:
//   RESEND_API_KEY            → Resend (needs nomadgao.com verified there)
//   SMTP_USER + SMTP_PASS     → Gmail (an app password on a NomadGao Gmail)
//   neither, or EMAIL_MODE=files → writes each email as an .html file (a dry run)
// CHECKER_FROM sets the sender, e.g. "Reel Studio <reels@nomadgao.com>".
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** @param {Record<string, string | undefined>} [env] */
export function mailMode(env = process.env) {
  if (env.EMAIL_MODE === "files") return "files";
  if (env.RESEND_API_KEY) return "resend";
  if (env.SMTP_USER && env.SMTP_PASS) return "smtp";
  return "files";
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "email";

/** @param {Record<string, string | undefined>} [env] */
export function mailer(env = process.env) {
  const mode = mailMode(env);
  const from = env.CHECKER_FROM || (env.SMTP_USER ? `Reel Studio <${env.SMTP_USER}>` : "Reel Studio <reels@nomadgao.com>");
  let smtp;
  let count = 0;

  async function send({ to, subject, html, text }) {
    count += 1;
    if (mode === "files") {
      const dir = env.EMAIL_DIR || "emails-out";
      await mkdir(dir, { recursive: true });
      const path = join(dir, `${String(count).padStart(2, "0")}-${slug(subject)}.html`);
      await writeFile(path, `<!-- To: ${to} | Subject: ${subject} -->\n${html}`);
      return { ok: true, id: path };
    }
    if (mode === "resend") {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [to], subject, html, text }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Resend refused the email (${res.status}): ${body.message ?? ""}`);
      return { ok: true, id: body.id };
    }
    if (!smtp) {
      const { createTransport } = await import("nodemailer");
      smtp = createTransport({
        host: env.SMTP_HOST || "smtp.gmail.com",
        port: Number(env.SMTP_PORT || 465),
        secure: Number(env.SMTP_PORT || 465) === 465,
        auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
      });
    }
    const info = await smtp.sendMail({ from, to, subject, html, text });
    return { ok: true, id: info.messageId };
  }
  return { mode, send };
}
