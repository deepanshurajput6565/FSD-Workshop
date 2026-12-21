import nodemailer from "nodemailer";

let emailTransport;

export async function sendLeaveDecisionEmail({ to, employeeName, type, status, startDate, endDate }) {
  if (!process.env.SMTP_HOST) return false;
  const from = process.env.EMAIL_FROM || process.env.SMTP_USER;
  if (!from) throw new Error("Set EMAIL_FROM or SMTP_USER before sending leave emails.");
  const port = Number(process.env.SMTP_PORT || 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SMTP_PORT must be a valid TCP port.");
  emailTransport ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: process.env.SMTP_SECURE === "true",
    ...(process.env.SMTP_USER && process.env.SMTP_PASSWORD
      ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } }
      : {}),
  });
  await emailTransport.sendMail({
    from,
    to,
    subject: `Your ${type.toLowerCase()} leave request was ${status}`,
    text: [
      `Hello ${employeeName},`,
      "",
      `Your ${type.toLowerCase()} leave request from ${startDate.toLocaleDateString()} to ${endDate.toLocaleDateString()} was ${status}.`,
      "",
      "Sign in to PeopleDesk to view your leave history.",
    ].join("\n"),
  });
  return true;
}
