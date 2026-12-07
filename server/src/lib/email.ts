import { Resend } from 'resend';
import { isSelfHosted, mailTransport } from './instance';

// Lazy-initialize so dotenv has a chance to load before this runs
let _resend: Resend | null = null;
function getResend() {
  if (!_resend) _resend = new Resend(process.env.RESEND_API_KEY);
  return _resend;
}

// Any SMTP server, for a self-hosted install that does not use Resend.
// SMTP_PORT defaults to 587; 465 is implicit TLS.
let _smtp: import('nodemailer').Transporter | null = null;
function getSmtp() {
  if (!_smtp) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const nodemailer = require('nodemailer') as typeof import('nodemailer');
    const port = Number(process.env.SMTP_PORT || 587);
    _smtp = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
    });
  }
  return _smtp;
}

interface SendEmailOptions {
  to: string;
  subject: string;
  html: string;
  /**
   * Plain-text alternative, sent alongside the HTML.
   *
   * Optional, and worth passing on anything going to more than a handful of
   * people. An HTML-only message is a bulk-mail signal: real correspondence is
   * multipart, and clients that cannot render HTML get nothing at all without
   * it. Costs nothing visually, since any client that can show the HTML will.
   */
  text?: string;
  // Overrides the default hello@symplax.com sender - e.g. founder-voice
  // product updates sent from a separately-verified address. The domain
  // must be verified in Resend or the send will fail/land in spam; this
  // does not verify anything itself, it only lets a caller opt out of the
  // global default per-send.
  fromName?: string;
  fromAddress?: string;
}

/**
 * Only the live server sends mail. A local server shares the Resend key, and
 * its monitors run against local data, so on 2026-11-14 it sent 85 alerts in
 * a morning about apps that only exist on a laptop and nearly hit Resend's
 * daily cap, which would have blocked real receipts and password resets.
 *
 * Off production a message is printed instead, so a verification code or a
 * reset link can still be read from the terminal. Set DEV_EMAIL_TO to have
 * every message delivered to that one address instead, to see how it looks.
 */
export function localEmailTarget(env: NodeJS.ProcessEnv = process.env): 'send' | 'print' | string {
  // A self-hosted install with no mail set up prints too, so its admin can
  // read a reset link from the API's logs instead of losing it.
  if (isSelfHosted(env) && mailTransport(env) === 'none') return 'print';
  if (env.NODE_ENV === 'production') return 'send';
  return env.DEV_EMAIL_TO?.trim() || 'print';
}

export async function sendEmail({ to, subject, html, text, fromName: fromNameOverride, fromAddress: fromAddressOverride }: SendEmailOptions) {
  const target = localEmailTarget();
  if (target === 'print') {
    const body = (text || html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<a [^>]*href="([^"]+)"[^>]*>/gi, ' $1 ').replace(/<[^>]+>/g, ' '))
      .replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
    console.log(`[Email] not sent (${isSelfHosted() ? 'no mail set up' : 'local server'}). To: ${to} | ${subject}\n        ${body.slice(0, 800)}`);
    return { success: true, data: null };
  }
  if (target !== 'send') {
    subject = `[local, for ${to}] ${subject}`;
    to = target;
  }
  try {
    const fromName = fromNameOverride || process.env.EMAIL_FROM_NAME || 'Symplax';
    const fromAddress = fromAddressOverride || process.env.EMAIL_FROM_ADDRESS || 'hello@symplax.com';

    if (mailTransport() === 'smtp') {
      const info = await getSmtp().sendMail({ from: `${fromName} <${fromAddress}>`, to, subject, html, ...(text ? { text } : {}) });
      return { success: true, data: { id: info.messageId } };
    }

    const { data, error } = await getResend().emails.send({
      from: `${fromName} <${fromAddress}>`,
      to,
      subject,
      html,
      ...(text ? { text } : {}),
    });

    if (error) {
      console.error('[Email] Resend error:', error);
      return { success: false, error };
    }

    return { success: true, data };
  } catch (err) {
    console.error('[Email] Unexpected error:', err);
    return { success: false, error: err };
  }
}

/* * * Premium Email Template Wrapper */
export function emailLayout(content: string, footer?: string) {
  const defaultFooter = `
    This email was sent to you because you're a valued member of the Symplax community. 
    Our support team will never ask for your password in an email.
  `;
  const footerContent = footer || defaultFooter;

  return `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <meta name="color-scheme" content="light dark">
        <meta name="supported-color-schemes" content="light dark">
        <meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no">
        <style>
          :root { color-scheme: light dark; supported-color-schemes: light dark; }
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #334155; margin: 0; padding: 0; -webkit-font-smoothing: antialiased; }
          .wrapper { width: 100%; table-layout: fixed; background-color: #f8fafc; padding: 40px 0; }
          .container { max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06); border: 1px solid #e2e8f0; }
          .header { padding: 32px 40px 0; text-align: left; }
          .logo { width: 40px; height: 40px; }
          .content { padding: 32px 40px 40px; }
          .title { font-size: 20px; font-weight: 700; color: #1e293b; margin: 0 0 24px; }
          .text { font-size: 15px; line-height: 24px; color: #475569; margin: 0 0 20px; }

          /* Steps Section */
          .steps-container { margin: 32px 0; border-top: 1px solid #f1f5f9; padding-top: 32px; }
          .steps-title { font-size: 12px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.1em; margin-bottom: 24px; text-align: center; }
          .step-row { margin-bottom: 20px; display: table; width: 100%; }
          .step-icon-cell { display: table-cell; width: 44px; vertical-align: middle; }
          .step-icon-inner { width: 32px; height: 32px; border-radius: 50%; background-color: #f1fcf9; display: table; }
          .step-icon-center { display: table-cell; width: 32px; height: 32px; vertical-align: middle; text-align: center; }
          .step-text-cell { display: table-cell; vertical-align: middle; font-size: 15px; font-weight: 600; color: #334155; padding-left: 12px; }

          /* A neutral colored info callout - currently only used by the
             welcome email's "Ready to build?" box. Kept as its own class
             (rather than the per-template inline background/border/text
             colors the danger/success/warning boxes below still use) so it
             has a real dark-mode counterpart instead of just surviving via
             the light-only fallback the other colored boxes still rely on. */
          .tone-info { background-color: #f0f9ff; border-color: #bae6fd; }
          .tone-info .warning-text { color: #075985; }
          .tone-info .warning-bold { color: #0c4a6e; }

          @media (prefers-color-scheme: dark) {
            body, .wrapper { background-color: #0f172a; }
            .container { background-color: #1e293b; border-color: #334155; }
            .title { color: #f1f5f9; }
            .text { color: #cbd5e1; }
            .steps-title { color: #94a3b8; }
            .step-text-cell { color: #e2e8f0; }
            .step-icon-inner { background-color: #0f2f26; }
            .footer-text { color: #64748b; border-top-color: #334155; }
            .tone-info { background-color: #0c2d48; border-color: #1e4a6e; }
            .tone-info .warning-text { color: #bae6fd; }
            .tone-info .warning-bold { color: #e0f2fe; }
            /* Some clients re-color <a> tags in dark mode using their own
               heuristic and only respect an explicitly dark-scoped color,
               ignoring a base-level color even with !important. */
            .button { color: #ffffff !important; }
          }

          /* OTP Section */
          .otp-container { background-color: #f0fdfa; border: 2px solid #99f6e4; border-radius: 12px; padding: 32px; text-align: center; margin: 32px 0; }
          .otp-label { font-size: 12px; font-weight: 700; color: #0d9488; text-transform: uppercase; letter-spacing: 0.1em; margin-bottom: 16px; display: block; }
          .otp-box { background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; display: inline-block; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
          .otp-code { font-size: 32px; font-weight: 700; color: #0d9488; letter-spacing: 2px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
          .otp-expiry { font-size: 13px; color: #64748b; margin-top: 16px; text-align: center; }
          
          /* Warning Box */
          .warning-box { background-color: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 16px; margin: 24px 0; display: table; width: 100%; box-sizing: border-box; }
          .warning-icon { display: table-cell; width: 24px; vertical-align: top; padding-right: 12px; color: #d97706; font-size: 20px; font-weight: bold; }
          .warning-text { display: table-cell; font-size: 13px; line-height: 20px; color: #92400e; }
          .warning-bold { font-weight: 700; color: #78350f; }
          
          /* Footer */
          .footer { padding: 0 40px 40px; text-align: center; }
          .footer-text { font-size: 13px; color: #94a3b8; line-height: 20px; margin: 0; border-top: 1px solid #f1f5f9; padding-top: 24px; text-align: center; }
          
          .button { background-color: #10b981; color: #ffffff !important; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-size: 15px; font-weight: 600; display: inline-block; text-align: center; }
          
          @media only screen and (max-width: 600px) {
            .container { margin-top: 0; border-radius: 0; width: 100% !important; }
            .content { padding: 24px 20px 32px; }
            .header { padding: 24px 20px 0; }
            .footer { padding: 0 20px 32px; }
          }
        </style>
      </head>
      <body>
        <div class="wrapper">
          <div class="container">
            <div class="header">
              <img src="https://res.cloudinary.com/dioiyb833/image/upload/v1773764909/symplax-icon_wmmdcc.png" alt="Symplax" class="logo" />
            </div>
            <div class="content">
              ${content}
            </div>
            <div class="footer">
              <p class="footer-text">
                ${footerContent}
                <br /><br />
                &copy; ${new Date().getFullYear()} Symplax. All rights reserved.
              </p>
            </div>
          </div>
        </div>
      </body>
    </html>
  `;
}
