export interface MailMessage {
  to: string
  subject: string
  text: string
  html: string
}

export interface Mailer {
  send(msg: MailMessage): Promise<void>
}

export type MailProvider = 'console' | 'resend' | 'postmark'

/** Development only: prints emails to the server log instead of sending them. */
export class ConsoleMailer implements Mailer {
  async send(msg: MailMessage): Promise<void> {
    console.log(`\n[mail] To: ${msg.to}\n[mail] Subject: ${msg.subject}\n${msg.text}\n`)
  }
}

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000)
  })
  if (!res.ok) throw new Error(`Mail provider responded ${res.status}: ${(await res.text()).slice(0, 300)}`)
}

export class ResendMailer implements Mailer {
  constructor(
    private readonly apiKey: string,
    private readonly from: string
  ) {}

  send(msg: MailMessage): Promise<void> {
    return post('https://api.resend.com/emails', { Authorization: `Bearer ${this.apiKey}` }, { from: this.from, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html })
  }
}

export class PostmarkMailer implements Mailer {
  constructor(
    private readonly serverToken: string,
    private readonly from: string
  ) {}

  send(msg: MailMessage): Promise<void> {
    return post(
      'https://api.postmarkapp.com/email',
      { 'X-Postmark-Server-Token': this.serverToken },
      { From: this.from, To: msg.to, Subject: msg.subject, TextBody: msg.text, HtmlBody: msg.html, MessageStream: 'outbound' }
    )
  }
}

export function createMailer(provider: MailProvider, apiKey: string, from: string): Mailer {
  if (provider === 'resend') return new ResendMailer(apiKey, from)
  if (provider === 'postmark') return new PostmarkMailer(apiKey, from)
  return new ConsoleMailer()
}

const escape = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** A code email that renders well in every client: inline styles, one column, no images. */
export function codeEmail(to: string, purpose: 'verify' | 'reset', code: string, minutes: number): MailMessage {
  const verify = purpose === 'verify'
  const subject = verify ? `${code} is your Proxify verification code` : `${code} is your Proxify password reset code`
  const lead = verify ? 'Enter this code in Proxify to verify your email address:' : 'Enter this code in Proxify to choose a new password:'
  const footer = verify
    ? "If you didn't create a Proxify account, you can ignore this email."
    : "If you didn't ask to reset your password, you can ignore this email. Your password won't change."
  const text = `${lead}\n\n    ${code}\n\nThe code expires in ${minutes} minutes.\n\n${footer}\n\nProxify`
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f2fb;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f2fb;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:460px;background:#ffffff;border-radius:14px;padding:32px">
<tr><td style="font-size:20px;font-weight:700;color:#5b21b6;padding-bottom:20px">Proxify</td></tr>
<tr><td style="font-size:15px;line-height:22px;color:#1f1d2b;padding-bottom:16px">${escape(lead)}</td></tr>
<tr><td style="font-size:32px;font-weight:700;letter-spacing:8px;color:#1f1d2b;background:#f1ecff;border-radius:10px;padding:16px 0;text-align:center;font-family:Consolas,Menlo,monospace">${escape(code)}</td></tr>
<tr><td style="font-size:13px;line-height:20px;color:#6b6880;padding-top:16px">The code expires in ${minutes} minutes.</td></tr>
<tr><td style="font-size:13px;line-height:20px;color:#6b6880;padding-top:16px">${escape(footer)}</td></tr>
</table>
<div style="font-size:12px;color:#8e8aa3;padding-top:16px">Sent to ${escape(to)}</div>
</td></tr></table></body></html>`
  return { to, subject, text, html }
}
