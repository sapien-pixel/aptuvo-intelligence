import { BRAND } from "@tributary/schema";
import { Resend } from "resend";
import { env } from "./env";

type Sender = (to: string, url: string) => Promise<void>;

let override: Sender | null = null;

/** Test seam: capture sign-in links instead of sending or logging them. */
export function __setEmailSenderForTests(sender: Sender | null) {
  override = sender;
}

let resend: Resend | undefined;

export async function sendSignInEmail(to: string, url: string): Promise<void> {
  if (override) return override(to, url);

  const { RESEND_API_KEY, EMAIL_FROM } = env();
  if (!RESEND_API_KEY) {
    console.log(`[dev] magic link for ${to}: ${url}`);
    return;
  }

  resend ??= new Resend(RESEND_API_KEY);
  const subject = `Sign in to ${BRAND.name}`;
  const { error } = await resend.emails.send({
    from: EMAIL_FROM,
    to,
    subject,
    text: `${subject}\n\nOpen this link to sign in. It expires in 10 minutes and works once:\n\n${url}\n\nIf you didn't request this, you can ignore this email.`,
    html: signInHtml(url),
  });
  if (error) throw new Error(`Resend failed to send sign-in email: ${error.message}`);
}

function signInHtml(url: string) {
  const href = url.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#0f172a">
<h1 style="font-size:20px;margin:0 0 16px">Sign in to ${BRAND.name}</h1>
<p style="margin:0 0 24px">Click the button below to sign in. The link expires in 10 minutes and works once.</p>
<p style="margin:0 0 24px"><a href="${href}" style="display:inline-block;background:#0f172a;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Sign in</a></p>
<p style="font-size:13px;color:#475569;margin:0">If you didn't request this, you can ignore this email.</p>
</div>`;
}
