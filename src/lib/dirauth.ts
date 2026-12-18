import type { Env, Site } from '../types'

// Directory accounts log in with a one-time link sent by email; a session cookie keeps them logged in.
// Only hashes of tokens and session ids are stored, so a leaked database can't be used to log in.

export const SESSION_COOKIE = 'dir_session'
const SESSION_DAYS = 30
const LINK_MINUTES = 60

export type Owner = { id: number; site_id: number; email: string; name: string; stripe_customer_id: string; last_login_at: string | null }

const hex = (buf: ArrayBuffer | Uint8Array) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')

export function randomToken(bytes = 32) {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)))
}

export async function sha256(s: string) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
}

export function normEmail(e: string) {
  const v = String(e || '')
    .trim()
    .toLowerCase()
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) && v.length <= 200 ? v : ''
}

export async function ownerByEmail(env: Env, siteId: number, email: string) {
  return env.DB.prepare('SELECT * FROM dir_owners WHERE site_id = ? AND email = ?').bind(siteId, email).first<Owner>()
}

export async function findOrCreateOwner(env: Env, siteId: number, email: string, name = '') {
  const r = await env.DB.prepare(
    `INSERT INTO dir_owners (site_id, email, name) VALUES (?, ?, ?)
     ON CONFLICT (site_id, email) DO UPDATE SET name = CASE WHEN dir_owners.name = '' THEN excluded.name ELSE dir_owners.name END
     RETURNING *`,
  )
    .bind(siteId, email, name)
    .first<Owner>()
  return r!
}

/** Creates a login link for an owner. Returns the full URL. */
export async function createLoginLink(env: Env, origin: string, base: string, owner: Pick<Owner, 'id'>, next = '', minutes = LINK_MINUTES) {
  const token = randomToken()
  await env.DB.prepare(`INSERT INTO dir_login_tokens (token_hash, owner_id, next, expires_at) VALUES (?, ?, ?, datetime('now', ?))`)
    .bind(await sha256(token), owner.id, safeNext(next), `+${minutes} minutes`)
    .run()
  return `${origin}${base}/account/login?token=${token}`
}

/** Uses a login token once. Returns the owner and where to send them. */
export async function consumeLoginToken(env: Env, siteId: number, token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) return null
  const h = await sha256(token)
  const row = await env.DB.prepare(
    `UPDATE dir_login_tokens SET used_at = datetime('now')
     WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now') RETURNING owner_id, next`,
  )
    .bind(h)
    .first<{ owner_id: number; next: string }>()
  if (!row) return null
  const owner = await env.DB.prepare('SELECT * FROM dir_owners WHERE id = ? AND site_id = ?').bind(row.owner_id, siteId).first<Owner>()
  return owner ? { owner, next: row.next } : null
}

export async function startSession(env: Env, ownerId: number) {
  const id = randomToken()
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO dir_sessions (id_hash, owner_id, expires_at) VALUES (?, ?, datetime('now', ?))`).bind(
      await sha256(id),
      ownerId,
      `+${SESSION_DAYS} days`,
    ),
    env.DB.prepare(`UPDATE dir_owners SET last_login_at = datetime('now') WHERE id = ?`).bind(ownerId),
    // tidy up old rows now and then
    env.DB.prepare(`DELETE FROM dir_sessions WHERE expires_at < datetime('now')`),
    env.DB.prepare(`DELETE FROM dir_login_tokens WHERE expires_at < datetime('now', '-1 day')`),
  ])
  return id
}

export function sessionCookie(id: string, path: string, secure: boolean) {
  return `${SESSION_COOKIE}=${id}; Path=${path || '/'}; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`
}

export function clearCookie(path: string) {
  return `${SESSION_COOKIE}=; Path=${path || '/'}; HttpOnly; SameSite=Lax; Max-Age=0`
}

export async function currentOwner(env: Env, site: Site, req: Request): Promise<Owner | null> {
  const id = (req.headers.get('cookie') || '').match(new RegExp(`${SESSION_COOKIE}=([a-f0-9]{64})`))?.[1]
  if (!id) return null
  return env.DB.prepare(
    `SELECT o.* FROM dir_sessions s JOIN dir_owners o ON o.id = s.owner_id
     WHERE s.id_hash = ? AND s.expires_at > datetime('now') AND o.site_id = ?`,
  )
    .bind(await sha256(id), site.id)
    .first<Owner>()
}

export async function endSession(env: Env, req: Request) {
  const id = (req.headers.get('cookie') || '').match(new RegExp(`${SESSION_COOKIE}=([a-f0-9]{64})`))?.[1]
  if (id)
    await env.DB.prepare('DELETE FROM dir_sessions WHERE id_hash = ?')
      .bind(await sha256(id))
      .run()
}

/** Only same-site paths are allowed as a post-login destination. */
export function safeNext(next: string) {
  return /^\/(?!\/)[\w\-/?=&.%]*$/.test(next || '') ? next : ''
}

/** Sends one email through Resend. Returns false (and logs why) when it can't. */
export async function sendEmail(env: Env, site: Site, to: string, subject: string, html: string): Promise<boolean> {
  if (!env.RESEND_API_KEY || !site.settings.email_from) {
    console.log(`directory email to ${to} not sent: ${!env.RESEND_API_KEY ? 'RESEND_API_KEY secret' : 'email_from setting'} missing. Subject: ${subject}`)
    return false
  }
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: site.settings.email_from, to: [to], subject, html }),
    })
    if (!r.ok) console.error(`directory email to ${to} rejected by Resend (${r.status}): ${(await r.text()).slice(0, 300)}`)
    return r.ok
  } catch (e) {
    console.error(`directory email to ${to}: could not reach Resend: ${e}`)
    return false
  }
}

export function emailShell(site: Site, inner: string, footer = '') {
  const c = site.theme.colors || {}
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#1f2330;font-size:15px;line-height:1.55">
  <div style="background:${c.dark || '#14213d'};color:#fff;padding:18px 24px;border-radius:8px 8px 0 0;font-weight:700;font-size:18px">${site.name}</div>
  <div style="border:1px solid #e6e3e1;border-top:0;padding:24px;border-radius:0 0 8px 8px">${inner}</div>
  <p style="color:#888;font-size:12px;text-align:center">${footer || site.domain}</p></div>`
}

export function emailButton(site: Site, href: string, label: string) {
  const c = site.theme.colors || {}
  return `<p style="margin:24px 0"><a href="${href}" style="background:${c.primary || '#fca311'};color:${c.primary_text || '#14213d'};padding:13px 26px;border-radius:8px;text-decoration:none;font-weight:700;display:inline-block">${label}</a></p>`
}
