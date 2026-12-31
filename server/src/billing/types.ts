import type { CheckoutKind, CheckoutStart } from '../../../src/shared/api.ts'
import type { UserRow } from '../db.ts'

export interface Billing {
  startCheckout(user: UserRow, item: { kind: CheckoutKind; id: string }): Promise<CheckoutStart>
  /** URL where the customer can update payment details, see invoices or cancel. */
  portal(user: UserRow): Promise<string>
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** Minimal branded page shown in the customer's browser after checkout. */
export function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Proxify</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(circle at 30% 20%,#2a1250,#0c0818 60%);color:#ece8f7;font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
.card{width:min(440px,90vw);padding:36px;border-radius:20px;background:rgba(24,16,44,.85);border:1px solid rgba(167,139,250,.25);box-shadow:0 30px 80px rgba(0,0,0,.5);text-align:center}
.logo{width:56px;height:56px;margin:0 auto 18px;border-radius:16px;background:linear-gradient(135deg,#f5f0ff,#a78bfa 35%,#6d28d9 65%,#e9d5ff);box-shadow:0 8px 30px rgba(139,92,246,.45)}
h1{font-size:22px;margin:0 0 8px}p{color:#b8afd1;margin:0 0 18px}
button{border:0;border-radius:12px;padding:12px 18px;font:600 15px system-ui;cursor:pointer;color:#fff;background:linear-gradient(135deg,#8b5cf6,#6d28d9);width:100%;margin-top:8px}
button.ghost{background:transparent;border:1px solid rgba(167,139,250,.35);color:#d8ccff}.price{font-size:28px;font-weight:700;margin:8px 0 18px}.tag{display:inline-block;padding:3px 10px;border-radius:99px;background:rgba(250,204,21,.15);color:#fde68a;font-size:12px;margin-bottom:14px}
</style></head><body><div class="card"><div class="logo"></div>${body}</div></body></html>`
}

export { esc }
