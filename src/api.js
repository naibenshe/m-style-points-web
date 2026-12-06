import { ApiError, clientIp, fail, json, matchRoute, parseYuan, readJson, requireString } from './http.js'
import { createSession, deleteSession, hashPassword, randomCode, readSession, validatePassword, verifyPassword } from './auth.js'
import { assertNotLocked, clearAttempts, DEFAULT_SETTINGS, loadSettings, recordAttempt, saveSettingStatement } from './db.js'
import { readBalance } from './points.js'
import { POOL_LABELS } from './rebate.js'
import {
  adjustPoints, cancelRedemption, createConsumption, createRedemption, previewRevoke, promotePosition,
  revokeConsumption, sweepExpiredPoints, sweepExpiredRedemptions, verifyRedemption
} from './services.js'

const MINUTE = 60000
const DAY = 86400000
const maskPhone = phone => String(phone).replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2')

// ---------------- 通用 ----------------

async function publicConfig({ db }) {
  const settings = await loadSettings(db)
  const { results: products } = await db.prepare('SELECT id, name, brand, points, image, tag FROM products WHERE active = 1 ORDER BY sort, id').all()
  return json({
    products,
    contact: settings.contact,
    frontend: settings.frontend,
    texts: settings.texts,
    validity: { pointsDays: settings.validity.pointsDays, redemptionDays: settings.validity.redemptionDays },
    maxContributions: settings.rebate.maxContributions,
    rebatePercent: Math.round(settings.rebate.ratio * 1000) / 10,
    capPercent: Math.round(settings.rebate.capRate * 1000) / 10
  })
}

// ---------------- 会员 ----------------

async function memberLogin({ db, request, now }) {
  const body = await readJson(request)
  const phone = String(body.phone ?? '').trim()
  if (!/^1\d{10}$/.test(phone)) fail(400, '请输入正确的手机号')
  const ipKey = `login:ip:${clientIp(request)}`
  await assertNotLocked(db, ipKey, 30, now, '登录过于频繁')
  await recordAttempt(db, ipKey, 10 * MINUTE, now)
  await db.prepare('INSERT OR IGNORE INTO members (phone, name, created_at) VALUES (?, ?, ?)')
    .bind(phone, `会员${phone.slice(-4)}`, now).run()
  const member = await db.prepare('SELECT id, name, phone FROM members WHERE phone = ?').bind(phone).first()
  await db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run()
  const token = await createSession(db, 'member', member.id, now)
  return json({ token, member: { id: member.id, name: member.name, phone: maskPhone(member.phone) } })
}

async function requireMember(ctx) {
  const session = await readSession(ctx.db, ctx.request, 'member', ctx.now)
  if (!session) fail(401, '登录已过期，请重新登录')
  const member = await ctx.db.prepare('SELECT * FROM members WHERE id = ?').bind(session.subjectId).first()
  if (!member) fail(401, '登录已过期，请重新登录')
  return member
}

async function memberOverview(ctx) {
  const member = await requireMember(ctx)
  const { db, now } = ctx
  await sweepExpiredRedemptions(db, now, member.id)
  await sweepExpiredPoints(db, member.id, now)
  const settings = await loadSettings(db)
  const { results: positions } = await db.prepare(
    `SELECT p.id, p.cap, p.received, p.contributions, p.status, p.created_at, p.finished_at, c.amount
     FROM positions p JOIN consumptions c ON c.id = p.consumption_id
     WHERE p.member_id = ? AND p.status != 'revoked'
     ORDER BY (p.status = 'open') DESC, p.created_at DESC LIMIT 20`
  ).bind(member.id).all()
  const { results: consumptions } = await db.prepare(
    'SELECT id, amount, status, created_at FROM consumptions WHERE member_id = ? ORDER BY created_at DESC LIMIT 30'
  ).bind(member.id).all()
  const { results: redemptions } = await db.prepare(
    'SELECT id, code, kind, title, points, status, created_at, expires_at FROM redemptions WHERE member_id = ? ORDER BY created_at DESC LIMIT 30'
  ).bind(member.id).all()
  const { results: events } = await db.prepare(
    'SELECT delta, kind, note, created_at FROM point_events WHERE member_id = ? ORDER BY created_at DESC, id DESC LIMIT 50'
  ).bind(member.id).all()
  const soon = await db.prepare(
    'SELECT COALESCE(SUM(remaining), 0) AS amount, MIN(expires_at) AS at FROM point_lots WHERE member_id = ? AND remaining > 0 AND expires_at IS NOT NULL AND expires_at > ? AND expires_at <= ?'
  ).bind(member.id, now, now + 7 * DAY).first()
  return json({
    member: { id: member.id, name: member.name, phone: maskPhone(member.phone) },
    balance: await readBalance(db, member.id, now),
    expiringSoon: soon.amount > 0 ? { amount: soon.amount, at: soon.at } : null,
    maxContributions: settings.rebate.maxContributions,
    positions,
    consumptions,
    redemptions,
    events
  })
}

async function updateMember(ctx) {
  const member = await requireMember(ctx)
  const body = await readJson(ctx.request)
  const name = requireString(body.name, '名字', { min: 1, max: 20 })
  await ctx.db.prepare('UPDATE members SET name = ? WHERE id = ?').bind(name, member.id).run()
  return json({ ok: true, name })
}

async function memberLogout(ctx) {
  const session = await readSession(ctx.db, ctx.request, 'member', ctx.now)
  if (session) await deleteSession(ctx.db, session.tokenHash)
  return json({ ok: true })
}

async function submitEntry(ctx) {
  const member = await requireMember(ctx)
  const { db, request, now } = ctx
  const body = await readJson(request)
  const code = String(body.code ?? '').trim()
  const memberKey = `entry:m:${member.id}`
  const ipKey = `entry:ip:${clientIp(request)}`
  await assertNotLocked(db, memberKey, 5, now, '入账码错误次数过多')
  await assertNotLocked(db, ipKey, 20, now, '入账码错误次数过多')
  const row = /^\d{4}$/.test(code)
    ? await db.prepare('SELECT id, store_id, amount, created_by FROM entry_codes WHERE code = ? AND used_at IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1')
      .bind(code, now).first()
    : null
  if (!row) {
    await recordAttempt(db, memberKey, 15 * MINUTE, now)
    await recordAttempt(db, ipKey, 15 * MINUTE, now)
    fail(400, '入账码无效或已过期，请向收银员确认')
  }
  const result = await createConsumption(db, {
    memberId: member.id, storeId: row.store_id, amount: row.amount, createdBy: row.created_by, entryCodeId: row.id
  }, now)
  await clearAttempts(db, memberKey)
  return json({ ok: true, amount: result.amount, balance: await readBalance(db, member.id, now) })
}

async function memberRedeem(ctx) {
  const member = await requireMember(ctx)
  const { db, request, now } = ctx
  const body = await readJson(request)
  const key = `redeem:m:${member.id}`
  await assertNotLocked(db, key, 5, now, '手机号后四位错误次数过多')
  if (String(body.phoneLast4 ?? '') !== member.phone.slice(-4)) {
    await recordAttempt(db, key, 15 * MINUTE, now)
    fail(400, '手机号后四位不正确')
  }
  await clearAttempts(db, key)
  let product = null
  let amount = null
  if (body.kind === 'product') {
    product = await db.prepare('SELECT id, name, points FROM products WHERE id = ? AND active = 1').bind(Number(body.productId)).first()
    if (!product) fail(404, '商品不存在或已下架')
  } else if (body.kind === 'cash') {
    amount = parseYuan(body.amount, '兑换数量')
  } else {
    fail(400, '兑换类型不正确')
  }
  const result = await createRedemption(db, { memberId: member.id, kind: body.kind, product, amount }, now)
  return json(result)
}

// ---------------- 员工 / 后台 ----------------

async function staffLogin({ db, request, now }) {
  const body = await readJson(request)
  const username = String(body.username ?? '').trim()
  const ipKey = `staff:ip:${clientIp(request)}`
  const userKey = `staff:u:${username}`
  await assertNotLocked(db, ipKey, 10, now, '登录失败次数过多')
  await assertNotLocked(db, userKey, 5, now, '登录失败次数过多')
  const staff = await db.prepare('SELECT * FROM staff WHERE username = ?').bind(username).first()
  const ok = staff && staff.active && await verifyPassword(String(body.password ?? ''), staff.password_hash, staff.password_salt)
  if (!ok) {
    await recordAttempt(db, ipKey, 15 * MINUTE, now)
    await recordAttempt(db, userKey, 15 * MINUTE, now)
    fail(401, '用户名或密码错误')
  }
  await clearAttempts(db, userKey)
  const token = await createSession(db, 'staff', staff.id, now)
  return json({ token, staff: publicStaff(staff) })
}

const publicStaff = staff => ({
  id: staff.id, username: staff.username, displayName: staff.display_name, role: staff.role, storeId: staff.store_id, active: !!staff.active
})

async function requireStaff(ctx, { owner = false } = {}) {
  const session = await readSession(ctx.db, ctx.request, 'staff', ctx.now)
  if (!session) fail(401, '登录已过期，请重新登录')
  const staff = await ctx.db.prepare('SELECT * FROM staff WHERE id = ?').bind(session.subjectId).first()
  if (!staff || !staff.active) fail(401, '账号已停用')
  if (owner && staff.role !== 'owner') fail(403, '只有老板账号可以操作')
  staff.sessionHash = session.tokenHash
  return staff
}

/** 收银员只能操作自己门店；老板可指定门店 */
async function resolveStore(ctx, staff, requested) {
  const storeId = staff.role === 'owner' ? (requested || 'main') : staff.store_id
  const store = await ctx.db.prepare('SELECT id, active FROM stores WHERE id = ?').bind(storeId).first()
  if (!store || !store.active) fail(400, '门店不存在或已停用')
  return storeId
}

async function staffMe(ctx) {
  const staff = await requireStaff(ctx)
  const { results: stores } = await ctx.db.prepare('SELECT id, name, active FROM stores ORDER BY created_at, id').all()
  return json({ staff: publicStaff(staff), stores })
}

async function staffLogout(ctx) {
  const staff = await requireStaff(ctx)
  await deleteSession(ctx.db, staff.sessionHash)
  return json({ ok: true })
}

async function changePassword(ctx) {
  const staff = await requireStaff(ctx)
  const body = await readJson(ctx.request)
  if (!await verifyPassword(String(body.oldPassword ?? ''), staff.password_hash, staff.password_salt)) fail(400, '原密码不正确')
  const { hash, salt } = await hashPassword(validatePassword(body.newPassword))
  await ctx.db.batch([
    ctx.db.prepare('UPDATE staff SET password_hash = ?, password_salt = ? WHERE id = ?').bind(hash, salt, staff.id),
    ctx.db.prepare("DELETE FROM sessions WHERE kind = 'staff' AND subject_id = ? AND token_hash != ?").bind(staff.id, staff.sessionHash)
  ])
  return json({ ok: true })
}

async function createEntryCode(ctx) {
  const staff = await requireStaff(ctx)
  const { db, request, now } = ctx
  const body = await readJson(request)
  const amount = parseYuan(body.amount, '消费金额')
  const storeId = await resolveStore(ctx, staff, body.storeId)
  const settings = await loadSettings(db)
  const expiresAt = now + Number(settings.validity.entryCodeMinutes || 10) * MINUTE
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const code = randomCode(4, '0123456789')
    const clash = await db.prepare('SELECT 1 FROM entry_codes WHERE code = ? AND used_at IS NULL AND expires_at > ?').bind(code, now).first()
    if (clash) continue
    await db.prepare('INSERT INTO entry_codes (code, store_id, amount, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(code, storeId, amount, staff.id, now, expiresAt).run()
    return json({ code, amount, expiresAt })
  }
  fail(503, '入账码暂时用完，请稍后再试')
}

async function listEntryCodes(ctx) {
  const staff = await requireStaff(ctx)
  const url = new URL(ctx.request.url)
  const storeId = await resolveStore(ctx, staff, url.searchParams.get('storeId'))
  const { results } = await ctx.db.prepare(
    `SELECT e.id, e.code, e.amount, e.created_at, e.expires_at, e.used_at, m.name AS member_name, m.phone
     FROM entry_codes e LEFT JOIN consumptions c ON c.id = e.consumption_id LEFT JOIN members m ON m.id = c.member_id
     WHERE e.store_id = ? AND e.created_at > ? ORDER BY e.id DESC LIMIT 30`
  ).bind(storeId, ctx.now - DAY).all()
  return json({ codes: results.map(row => ({ ...row, phone: row.phone ? maskPhone(row.phone) : null })) })
}

async function cancelEntryCode(ctx) {
  const staff = await requireStaff(ctx)
  const row = await ctx.db.prepare('SELECT store_id FROM entry_codes WHERE id = ? AND used_at IS NULL').bind(Number(ctx.params.id)).first()
  if (!row) fail(400, '入账码已使用或不存在')
  if (staff.role !== 'owner' && row.store_id !== staff.store_id) fail(403, '不能操作其他门店')
  await ctx.db.prepare('UPDATE entry_codes SET expires_at = ? WHERE id = ? AND used_at IS NULL').bind(ctx.now, Number(ctx.params.id)).run()
  return json({ ok: true })
}

async function listConsumptions(ctx) {
  const staff = await requireStaff(ctx)
  const url = new URL(ctx.request.url)
  const storeId = await resolveStore(ctx, staff, url.searchParams.get('storeId'))
  const memberId = Number(url.searchParams.get('memberId')) || null
  const query = memberId
    ? ctx.db.prepare(`SELECT c.*, m.name AS member_name, m.phone, s.display_name AS staff_name FROM consumptions c
        JOIN members m ON m.id = c.member_id LEFT JOIN staff s ON s.id = c.created_by
        WHERE c.member_id = ? ${staff.role === 'owner' ? '' : 'AND c.store_id = ?'} ORDER BY c.id DESC LIMIT 100`)
      .bind(...(staff.role === 'owner' ? [memberId] : [memberId, storeId]))
    : ctx.db.prepare(`SELECT c.*, m.name AS member_name, m.phone, s.display_name AS staff_name FROM consumptions c
        JOIN members m ON m.id = c.member_id LEFT JOIN staff s ON s.id = c.created_by
        WHERE c.store_id = ? ORDER BY c.id DESC LIMIT 100`).bind(storeId)
  const { results } = await query.all()
  return json({
    consumptions: results.map(row => ({ ...row, phone: maskPhone(row.phone), poolLabel: POOL_LABELS[row.pool] }))
  })
}

async function loadConsumptionForStaff(ctx, staff) {
  const consumption = await ctx.db.prepare('SELECT * FROM consumptions WHERE id = ?').bind(Number(ctx.params.id)).first()
  if (!consumption) fail(404, '消费记录不存在')
  if (staff.role !== 'owner') {
    if (consumption.store_id !== staff.store_id) fail(403, '不能操作其他门店')
    if (ctx.now - consumption.created_at > DAY) fail(403, '超过 24 小时的消费只能由老板撤销或修改')
  }
  return consumption
}

async function revokePreview(ctx) {
  const staff = await requireStaff(ctx)
  const consumption = await loadConsumptionForStaff(ctx, staff)
  const preview = await previewRevoke(ctx.db, consumption.id)
  return json({ ...preview, outgoing: preview.outgoing.map(row => ({ ...row, phone: maskPhone(row.phone) })) })
}

async function revoke(ctx) {
  const staff = await requireStaff(ctx)
  const consumption = await loadConsumptionForStaff(ctx, staff)
  return json(await revokeConsumption(ctx.db, consumption.id, staff, ctx.now))
}

/** 修改金额 = 撤销原消费 + 以新金额重新入账（新记录排到队尾） */
async function amend(ctx) {
  const staff = await requireStaff(ctx)
  const consumption = await loadConsumptionForStaff(ctx, staff)
  const body = await readJson(ctx.request)
  const amount = parseYuan(body.amount, '新金额')
  if (consumption.status !== 'active') fail(400, '这笔消费已经撤销过了')
  await revokeConsumption(ctx.db, consumption.id, staff, ctx.now)
  const result = await createConsumption(ctx.db, {
    memberId: consumption.member_id, storeId: consumption.store_id, amount, createdBy: staff.id,
    note: `由消费 #${consumption.id} 修改金额而来`
  }, ctx.now)
  return json(result)
}

async function findRedemption(ctx) {
  await requireStaff(ctx)
  await sweepExpiredRedemptions(ctx.db, ctx.now)
  const code = String(ctx.params.code).trim().toUpperCase()
  const row = await ctx.db.prepare(
    `SELECT r.*, m.name AS member_name, m.phone FROM redemptions r JOIN members m ON m.id = r.member_id WHERE r.code = ?`
  ).bind(code).first()
  if (!row) fail(404, '兑换码不存在')
  return json({ redemption: { ...row, phone: maskPhone(row.phone) } })
}

async function verify(ctx) {
  const staff = await requireStaff(ctx)
  return json(await verifyRedemption(ctx.db, String(ctx.params.code).trim().toUpperCase(), staff, ctx.now))
}

async function cancelRedemptionRoute(ctx) {
  const staff = await requireStaff(ctx, { owner: true })
  const row = await ctx.db.prepare('SELECT id FROM redemptions WHERE code = ?').bind(String(ctx.params.code).trim().toUpperCase()).first()
  if (!row) fail(404, '兑换码不存在')
  return json(await cancelRedemption(ctx.db, row.id, staff, ctx.now))
}

async function listRedemptions(ctx) {
  await requireStaff(ctx)
  await sweepExpiredRedemptions(ctx.db, ctx.now)
  const url = new URL(ctx.request.url)
  const status = url.searchParams.get('status')
  const { results } = await ctx.db.prepare(
    `SELECT r.*, m.name AS member_name, m.phone FROM redemptions r JOIN members m ON m.id = r.member_id
     ${status ? 'WHERE r.status = ?' : ''} ORDER BY r.id DESC LIMIT 100`
  ).bind(...(status ? [status] : [])).all()
  return json({ redemptions: results.map(row => ({ ...row, phone: maskPhone(row.phone) })) })
}

async function searchMembers(ctx) {
  await requireStaff(ctx)
  const q = String(new URL(ctx.request.url).searchParams.get('q') || '').trim()
  const like = `%${q.replace(/[%_]/g, '')}%`
  const { results } = await ctx.db.prepare(
    `SELECT id, name, phone, created_at FROM members ${q ? 'WHERE phone LIKE ? OR name LIKE ?' : ''} ORDER BY id DESC LIMIT 50`
  ).bind(...(q ? [like, like] : [])).all()
  const members = []
  for (const row of results) members.push({ ...row, balance: await readBalance(ctx.db, row.id, ctx.now) })
  return json({ members })
}

async function memberDetail(ctx) {
  const staff = await requireStaff(ctx)
  const id = Number(ctx.params.id)
  await sweepExpiredPoints(ctx.db, id, ctx.now)
  const member = await ctx.db.prepare('SELECT id, name, phone, debt, created_at FROM members WHERE id = ?').bind(id).first()
  if (!member) fail(404, '会员不存在')
  const { results: positions } = await ctx.db.prepare(
    `SELECT p.*, c.amount, c.pool FROM positions p JOIN consumptions c ON c.id = p.consumption_id
     WHERE p.member_id = ? AND p.status != 'revoked' ORDER BY (p.status = 'open') DESC, p.id DESC LIMIT 50`
  ).bind(id).all()
  const { results: events } = await ctx.db.prepare(
    'SELECT * FROM point_events WHERE member_id = ? ORDER BY id DESC LIMIT 100'
  ).bind(id).all()
  const { results: redemptions } = await ctx.db.prepare(
    'SELECT * FROM redemptions WHERE member_id = ? ORDER BY id DESC LIMIT 50'
  ).bind(id).all()
  return json({
    member: { ...member, phone: staff.role === 'owner' ? member.phone : maskPhone(member.phone) },
    balance: await readBalance(ctx.db, id, ctx.now),
    positions: positions.map(row => ({ ...row, poolLabel: POOL_LABELS[row.pool] })),
    events,
    redemptions
  })
}

async function adjustMemberPoints(ctx) {
  const staff = await requireStaff(ctx, { owner: true })
  const body = await readJson(ctx.request)
  const text = String(body.delta ?? '').trim()
  const negative = text.startsWith('-')
  const delta = parseYuan(negative ? text.slice(1) : text, '调整积分') * (negative ? -1 : 1)
  const note = requireString(body.note, '调整原因', { min: 1, max: 100 })
  return json(await adjustPoints(ctx.db, Number(ctx.params.id), delta, `人工调整：${note}`, staff, ctx.now))
}

async function listQueues(ctx) {
  const staff = await requireStaff(ctx)
  const settings = await loadSettings(ctx.db)
  const storeId = await resolveStore(ctx, staff, new URL(ctx.request.url).searchParams.get('storeId'))
  const prefix = settings.rebate.queueScope === 'chain' ? 'chain:' : `store:${storeId}:`
  const queues = {}
  for (const pool of ['small', 'medium', 'large']) {
    const { results } = await ctx.db.prepare(
      `SELECT p.id, p.cap, p.received, p.contributions, p.created_at, p.seq, c.amount, m.id AS member_id, m.name, m.phone
       FROM positions p JOIN consumptions c ON c.id = p.consumption_id JOIN members m ON m.id = p.member_id
       WHERE p.queue_key = ? AND p.status = 'open' ORDER BY p.seq, p.id LIMIT 200`
    ).bind(`${prefix}${pool}`).all()
    queues[pool] = { label: POOL_LABELS[pool], positions: results.map(row => ({ ...row, phone: maskPhone(row.phone) })) }
  }
  return json({ queues, scope: settings.rebate.queueScope, maxContributions: settings.rebate.maxContributions })
}

async function promote(ctx) {
  await requireStaff(ctx, { owner: true })
  return json(await promotePosition(ctx.db, Number(ctx.params.id), ctx.now))
}

async function getSettings(ctx) {
  await requireStaff(ctx, { owner: true })
  return json({ settings: await loadSettings(ctx.db), defaults: DEFAULT_SETTINGS.texts })
}

function numberIn(value, field, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < min || n > max) fail(400, `${field}应在 ${min} 到 ${max} 之间`)
  return n
}

async function putSettings(ctx) {
  await requireStaff(ctx, { owner: true })
  const body = await readJson(ctx.request)
  const current = await loadSettings(ctx.db)
  const statements = []
  if (body.rebate) {
    const r = body.rebate
    const rebate = {
      ratio: numberIn(r.ratio, '返现比例', 0, 1),
      maxContributions: Math.round(numberIn(r.maxContributions, '返现笔数', 1, 100)),
      capRate: numberIn(r.capRate, '上限比例', 0.01, 10),
      carryOverflow: !!r.carryOverflow,
      selfRebate: !!r.selfRebate,
      smallMax: Math.round(numberIn(r.smallMax, '小池上限', 1, 1e9)),
      mediumMax: Math.round(numberIn(r.mediumMax, '中池上限', 1, 1e9)),
      queueScope: r.queueScope === 'chain' ? 'chain' : 'store'
    }
    if (rebate.mediumMax <= rebate.smallMax) fail(400, '中池上限必须大于小池上限')
    statements.push(saveSettingStatement(ctx.db, 'rebate', rebate))
  }
  if (body.validity) {
    statements.push(saveSettingStatement(ctx.db, 'validity', {
      pointsDays: Math.round(numberIn(body.validity.pointsDays, '积分有效期', 0, 36500)),
      redemptionDays: Math.round(numberIn(body.validity.redemptionDays, '兑换码有效期', 0, 36500)),
      entryCodeMinutes: Math.round(numberIn(body.validity.entryCodeMinutes ?? current.validity.entryCodeMinutes, '入账码有效时间', 1, 1440))
    }))
  }
  if (body.contact) {
    statements.push(saveSettingStatement(ctx.db, 'contact', {
      phone: String(body.contact.phone ?? '').slice(0, 30),
      address: String(body.contact.address ?? '').slice(0, 100),
      hours: String(body.contact.hours ?? '').slice(0, 50)
    }))
  }
  if (body.frontend) {
    statements.push(saveSettingStatement(ctx.db, 'frontend', {
      homeHeroImage: String(body.frontend.homeHeroImage || DEFAULT_SETTINGS.frontend.homeHeroImage).slice(0, 500)
    }))
  }
  if (body.texts) {
    const texts = {}
    for (const key of Object.keys(DEFAULT_SETTINGS.texts)) {
      const value = String(body.texts[key] ?? '').trim().slice(0, 500)
      texts[key] = value || DEFAULT_SETTINGS.texts[key]
    }
    statements.push(saveSettingStatement(ctx.db, 'texts', texts))
  }
  if (statements.length) await ctx.db.batch(statements)
  return json({ settings: await loadSettings(ctx.db), defaults: DEFAULT_SETTINGS.texts })
}

async function listProducts(ctx) {
  await requireStaff(ctx)
  const { results } = await ctx.db.prepare('SELECT * FROM products ORDER BY sort, id').all()
  return json({ products: results })
}

function productFields(body) {
  return {
    name: requireString(body.name, '商品名称', { max: 30 }),
    brand: String(body.brand ?? '').trim().slice(0, 30),
    points: parseYuan(body.points, '所需积分'),
    image: String(body.image ?? '').trim().slice(0, 500),
    tag: String(body.tag ?? '').trim().slice(0, 20),
    sort: Math.round(Number(body.sort) || 0),
    active: body.active === false ? 0 : 1
  }
}

async function createProduct(ctx) {
  await requireStaff(ctx, { owner: true })
  const p = productFields(await readJson(ctx.request))
  await ctx.db.prepare('INSERT INTO products (name, brand, points, image, tag, sort, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(p.name, p.brand, p.points, p.image, p.tag, p.sort, p.active, ctx.now).run()
  return json({ ok: true })
}

async function updateProduct(ctx) {
  await requireStaff(ctx, { owner: true })
  const p = productFields(await readJson(ctx.request))
  await ctx.db.prepare('UPDATE products SET name = ?, brand = ?, points = ?, image = ?, tag = ?, sort = ?, active = ? WHERE id = ?')
    .bind(p.name, p.brand, p.points, p.image, p.tag, p.sort, p.active, Number(ctx.params.id)).run()
  return json({ ok: true })
}

async function listStaff(ctx) {
  await requireStaff(ctx, { owner: true })
  const { results } = await ctx.db.prepare('SELECT * FROM staff ORDER BY id').all()
  return json({ staff: results.map(publicStaff) })
}

async function createStaff(ctx) {
  await requireStaff(ctx, { owner: true })
  const body = await readJson(ctx.request)
  const username = requireString(body.username, '用户名', { min: 3, max: 30 })
  if (!/^[A-Za-z0-9_.-]+$/.test(username)) fail(400, '用户名只能包含字母、数字和 _ . -')
  const displayName = requireString(body.displayName, '姓名', { max: 20 })
  const store = await ctx.db.prepare('SELECT id FROM stores WHERE id = ?').bind(String(body.storeId || 'main')).first()
  if (!store) fail(400, '门店不存在')
  const { hash, salt } = await hashPassword(validatePassword(body.password))
  try {
    await ctx.db.prepare("INSERT INTO staff (username, display_name, password_hash, password_salt, role, store_id, created_at) VALUES (?, ?, ?, ?, 'cashier', ?, ?)")
      .bind(username, displayName, hash, salt, store.id, ctx.now).run()
  } catch (error) {
    if (/UNIQUE/i.test(String(error.message))) fail(400, '用户名已被使用')
    throw error
  }
  return json({ ok: true })
}

async function updateStaff(ctx) {
  const owner = await requireStaff(ctx, { owner: true })
  const id = Number(ctx.params.id)
  const body = await readJson(ctx.request)
  const target = await ctx.db.prepare('SELECT * FROM staff WHERE id = ?').bind(id).first()
  if (!target) fail(404, '账号不存在')
  const statements = []
  if (body.active !== undefined) {
    if (id === owner.id && !body.active) fail(400, '不能停用自己的账号')
    statements.push(ctx.db.prepare('UPDATE staff SET active = ? WHERE id = ?').bind(body.active ? 1 : 0, id))
    if (!body.active) statements.push(ctx.db.prepare("DELETE FROM sessions WHERE kind = 'staff' AND subject_id = ?").bind(id))
  }
  if (body.password) {
    const { hash, salt } = await hashPassword(validatePassword(body.password))
    statements.push(ctx.db.prepare('UPDATE staff SET password_hash = ?, password_salt = ? WHERE id = ?').bind(hash, salt, id))
    statements.push(ctx.db.prepare("DELETE FROM sessions WHERE kind = 'staff' AND subject_id = ?").bind(id))
  }
  if (body.storeId && target.role === 'cashier') {
    const store = await ctx.db.prepare('SELECT id FROM stores WHERE id = ?').bind(String(body.storeId)).first()
    if (!store) fail(400, '门店不存在')
    statements.push(ctx.db.prepare('UPDATE staff SET store_id = ? WHERE id = ?').bind(store.id, id))
  }
  if (body.displayName) statements.push(ctx.db.prepare('UPDATE staff SET display_name = ? WHERE id = ?').bind(requireString(body.displayName, '姓名', { max: 20 }), id))
  if (statements.length) await ctx.db.batch(statements)
  return json({ ok: true })
}

async function createStore(ctx) {
  await requireStaff(ctx, { owner: true })
  const body = await readJson(ctx.request)
  const name = requireString(body.name, '门店名称', { max: 30 })
  const id = `s${randomCode(6, 'abcdefghijkmnpqrstuvwxyz23456789')}`
  await ctx.db.prepare('INSERT INTO stores (id, name, created_at) VALUES (?, ?, ?)').bind(id, name, ctx.now).run()
  return json({ ok: true, id })
}

async function updateStore(ctx) {
  await requireStaff(ctx, { owner: true })
  const body = await readJson(ctx.request)
  const id = String(ctx.params.id)
  if (body.name) await ctx.db.prepare('UPDATE stores SET name = ? WHERE id = ?').bind(requireString(body.name, '门店名称', { max: 30 }), id).run()
  if (body.active !== undefined) {
    if (id === 'main' && !body.active) fail(400, '总店不能停用')
    await ctx.db.prepare('UPDATE stores SET active = ? WHERE id = ?').bind(body.active ? 1 : 0, id).run()
  }
  return json({ ok: true })
}

async function stats(ctx) {
  const staff = await requireStaff(ctx)
  const storeId = await resolveStore(ctx, staff, new URL(ctx.request.url).searchParams.get('storeId'))
  const since = ctx.now - (ctx.now + 8 * 3600000) % DAY // 北京时间今天 0 点
  const today = await ctx.db.prepare(
    "SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS amount FROM consumptions WHERE store_id = ? AND status = 'active' AND created_at >= ?"
  ).bind(storeId, since).first()
  const pending = await ctx.db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(points), 0) AS points FROM redemptions WHERE status = 'pending'").first()
  const members = await ctx.db.prepare('SELECT COUNT(*) AS count FROM members').first()
  return json({ today, pendingRedemptions: pending, members: members.count })
}

const routes = [
  ['GET', '/api/config', publicConfig],
  ['POST', '/api/login', memberLogin],
  ['POST', '/api/logout', memberLogout],
  ['GET', '/api/me', memberOverview],
  ['PATCH', '/api/me', updateMember],
  ['POST', '/api/entries', submitEntry],
  ['POST', '/api/redemptions', memberRedeem],

  ['POST', '/api/admin/login', staffLogin],
  ['POST', '/api/admin/logout', staffLogout],
  ['GET', '/api/admin/me', staffMe],
  ['POST', '/api/admin/password', changePassword],
  ['GET', '/api/admin/stats', stats],
  ['GET', '/api/admin/entry-codes', listEntryCodes],
  ['POST', '/api/admin/entry-codes', createEntryCode],
  ['POST', '/api/admin/entry-codes/:id/cancel', cancelEntryCode],
  ['GET', '/api/admin/consumptions', listConsumptions],
  ['GET', '/api/admin/consumptions/:id/revoke-preview', revokePreview],
  ['POST', '/api/admin/consumptions/:id/revoke', revoke],
  ['POST', '/api/admin/consumptions/:id/amend', amend],
  ['GET', '/api/admin/redemptions', listRedemptions],
  ['GET', '/api/admin/redemptions/:code', findRedemption],
  ['POST', '/api/admin/redemptions/:code/verify', verify],
  ['POST', '/api/admin/redemptions/:code/cancel', cancelRedemptionRoute],
  ['GET', '/api/admin/members', searchMembers],
  ['GET', '/api/admin/members/:id', memberDetail],
  ['POST', '/api/admin/members/:id/adjust', adjustMemberPoints],
  ['GET', '/api/admin/queues', listQueues],
  ['POST', '/api/admin/positions/:id/promote', promote],
  ['GET', '/api/admin/settings', getSettings],
  ['PUT', '/api/admin/settings', putSettings],
  ['GET', '/api/admin/products', listProducts],
  ['POST', '/api/admin/products', createProduct],
  ['PUT', '/api/admin/products/:id', updateProduct],
  ['GET', '/api/admin/staff', listStaff],
  ['POST', '/api/admin/staff', createStaff],
  ['PUT', '/api/admin/staff/:id', updateStaff],
  ['POST', '/api/admin/stores', createStore],
  ['PUT', '/api/admin/stores/:id', updateStore]
]

export async function handleApi(request, env) {
  const url = new URL(request.url)
  const match = matchRoute(routes, request.method, url.pathname)
  if (!match) return json({ error: '接口不存在' }, 404)
  if (match.methodNotAllowed) return json({ error: '不支持的请求方式' }, 405)
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    // 只接受 JSON 请求，挡住跨站表单提交
    const type = request.headers.get('content-type') || ''
    if (!type.includes('application/json')) return json({ error: '请求格式错误' }, 415)
  }
  const ctx = { request, env, db: env.DB, params: match.params, now: env.clock ? env.clock() : Date.now() }
  try {
    return await match.handler(ctx)
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message, ...error.extra }, error.status)
    console.error(error)
    return json({ error: '服务器出错了，请稍后再试' }, 500)
  }
}
