// 密码哈希与会话令牌（Cloudflare Workers 和 Node 18+ 都自带 Web Crypto）
import { fail } from './http.js'

const PBKDF2_ITERATIONS = 100000 // Cloudflare Workers 允许的上限
const encoder = new TextEncoder()

const toHex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
const fromHex = hex => new Uint8Array(hex.match(/.{2}/g).map(h => parseInt(h, 16)))

export function randomHex(bytes = 32) {
  const array = new Uint8Array(bytes)
  crypto.getRandomValues(array)
  return toHex(array)
}

export function randomCode(length, alphabet) {
  const array = new Uint32Array(length)
  crypto.getRandomValues(array)
  return Array.from(array, n => alphabet[n % alphabet.length]).join('')
}

export async function sha256(text) {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
}

export async function hashPassword(password, saltHex = randomHex(16)) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(saltHex), iterations: PBKDF2_ITERATIONS },
    key,
    256
  )
  return { hash: toHex(bits), salt: saltHex }
}

export async function verifyPassword(password, hash, salt) {
  const computed = await hashPassword(password, salt)
  let diff = computed.hash.length ^ hash.length
  for (let i = 0; i < Math.min(computed.hash.length, hash.length); i += 1) {
    diff |= computed.hash.charCodeAt(i) ^ hash.charCodeAt(i)
  }
  return diff === 0
}

export function validatePassword(password) {
  const text = String(password ?? '')
  if (text.length < 8 || text.length > 64) fail(400, '密码长度应为 8-64 位')
  return text
}

const SESSION_DAYS = { member: 180, staff: 7 }

export async function createSession(db, kind, subjectId, now) {
  const token = randomHex(32)
  await db.prepare('INSERT INTO sessions (token_hash, kind, subject_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(await sha256(token), kind, subjectId, now + SESSION_DAYS[kind] * 86400000, now)
    .run()
  return token
}

export async function readSession(db, request, kind, now) {
  const header = request.headers.get('authorization') || ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  if (!token) return null
  const row = await db.prepare('SELECT subject_id, expires_at FROM sessions WHERE token_hash = ? AND kind = ?')
    .bind(await sha256(token), kind)
    .first()
  if (!row || row.expires_at < now) return null
  return { subjectId: row.subject_id, tokenHash: await sha256(token) }
}

export async function deleteSession(db, tokenHash) {
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run()
}
