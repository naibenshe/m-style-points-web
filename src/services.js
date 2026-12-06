// 业务操作：入账、撤销、插队、兑换、过期处理。每个写操作都走 transact() 保证并发安全。
import { allocateRebate, capFor, isFinished, poolFor, queueKeyFor } from './rebate.js'
import { idAllocator, loadSettings, transact } from './db.js'
import { Ledger, pointsExpiry } from './points.js'
import { randomCode } from './auth.js'
import { fail } from './http.js'

const ID_TABLES = ['consumptions', 'positions', 'rebates', 'point_lots', 'point_events', 'redemptions']
const yuan = cents => (cents / 100).toFixed(2)

/**
 * 新增一笔消费：排队 + 计算返现 + 给相关会员加积分。
 * entryCodeId 不为空时，同时把入账码标记为已使用（若已被用过则失败）。
 */
export async function createConsumption(db, { memberId, storeId, amount, createdBy = null, entryCodeId = null, note = null }, now) {
  const settings = await loadSettings(db)
  const rebate = settings.rebate
  const pool = poolFor(amount, rebate)
  const queueKey = queueKeyFor(storeId, pool, rebate)
  const keys = [`q:${queueKey}`, `m:${memberId}`]
  if (entryCodeId) keys.push(`code:${entryCodeId}`)

  return transact(db, keys, async () => {
    if (entryCodeId) {
      const code = await db.prepare('SELECT used_at, expires_at FROM entry_codes WHERE id = ?').bind(entryCodeId).first()
      if (!code || code.used_at || code.expires_at <= now) fail(400, '入账码无效或已使用')
    }
    const nextId = await idAllocator(db, ID_TABLES)
    const ledger = new Ledger(db, now, nextId)
    const { results: queue } = await db.prepare(
      "SELECT id, member_id, cap, received, contributions FROM positions WHERE queue_key = ? AND status = 'open' ORDER BY seq, id"
    ).bind(queueKey).all()
    const maxSeq = await db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM positions WHERE queue_key = ?').bind(queueKey).first()

    const consumptionId = nextId('consumptions')
    const positionId = nextId('positions')
    const cap = capFor(amount, rebate)
    const result = allocateRebate(queue, { id: positionId, cap }, amount, rebate)
    const owners = new Map(queue.map(position => [position.id, position.member_id]))
    owners.set(positionId, memberId)

    const statements = []
    if (entryCodeId) {
      statements.push(db.prepare('UPDATE entry_codes SET used_at = ?, consumption_id = ? WHERE id = ? AND used_at IS NULL')
        .bind(now, consumptionId, entryCodeId))
    }
    statements.push(db.prepare(
      'INSERT INTO consumptions (id, member_id, store_id, amount, pool, queue_key, entry_code_id, created_by, created_at, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(consumptionId, memberId, storeId, amount, pool, queueKey, entryCodeId, createdBy, now, note))

    for (const position of result.positions) {
      const status = position.finished ? 'done' : 'open'
      if (position.id === positionId) {
        statements.push(db.prepare(
          'INSERT INTO positions (id, consumption_id, member_id, queue_key, seq, cap, received, contributions, status, created_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(positionId, consumptionId, memberId, queueKey, maxSeq.seq + 1, cap, position.received, position.contributions, status, now, position.finished ? now : null))
      } else {
        statements.push(db.prepare('UPDATE positions SET received = ?, contributions = ?, status = ?, finished_at = ? WHERE id = ?')
          .bind(position.received, position.contributions, status, position.finished ? now : null, position.id))
      }
    }

    const expiresAt = pointsExpiry(settings, now)
    // 新位置必须先插入，返现流水才能引用它，所以返现流水放在位置语句之后
    for (const allocation of result.allocations) {
      const rebateId = nextId('rebates')
      statements.push(db.prepare(
        'INSERT INTO rebates (id, from_consumption_id, to_position_id, amount, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(rebateId, consumptionId, allocation.positionId, allocation.amount, allocation.kind, now))
      const percent = Math.round(rebate.ratio * 100)
      const note = allocation.kind === 'carry' ? '超出上限结转返现'
        : allocation.kind === 'self' ? `本人消费返积分（消费 ¥${yuan(amount)} 的 ${percent}%）`
          : `排队返现（消费 ¥${yuan(amount)} 的 ${percent}%）`
      await ledger.credit(owners.get(allocation.positionId), allocation.amount, { source: 'rebate', refId: rebateId, note, expiresAt })
    }

    return {
      statements: [...statements, ...ledger.flush()],
      keys: ledger.memberKeys(),
      result: { consumptionId, positionId, amount, pool, allocations: result.allocations }
    }
  })
}

/** 撤销一笔消费：收回它发出的返现、收回它的位置已收到的返现、作废它的位置 */
export async function revokeConsumption(db, consumptionId, staff, now) {
  const consumption = await db.prepare('SELECT * FROM consumptions WHERE id = ?').bind(consumptionId).first()
  if (!consumption) fail(404, '消费记录不存在')
  return transact(db, [`q:${consumption.queue_key}`, `m:${consumption.member_id}`, `c:${consumptionId}`], async () => {
    const current = await db.prepare('SELECT status FROM consumptions WHERE id = ?').bind(consumptionId).first()
    if (current.status !== 'active') fail(400, '这笔消费已经撤销过了')
    const settings = await loadSettings(db)
    const nextId = await idAllocator(db, ID_TABLES)
    const ledger = new Ledger(db, now, nextId)
    const statements = []
    const affected = []

    // 1. 这笔消费发给别人的返现
    const { results: outgoing } = await db.prepare(
      `SELECT r.id, r.amount, r.kind, p.id AS position_id, p.member_id, p.cap, p.received, p.contributions, p.status
       FROM rebates r JOIN positions p ON p.id = r.to_position_id
       WHERE r.from_consumption_id = ? AND r.status = 'active' AND p.consumption_id != ?`
    ).bind(consumptionId, consumptionId).all()
    const positionState = new Map()
    for (const row of outgoing) {
      const position = positionState.get(row.position_id) || { id: row.position_id, cap: row.cap, received: row.received, contributions: row.contributions, status: row.status }
      positionState.set(row.position_id, position)
      position.received -= row.amount
      if (row.kind !== 'carry') position.contributions -= 1
      statements.push(db.prepare("UPDATE rebates SET status = 'reversed' WHERE id = ?").bind(row.id))
      await ledger.debit(row.member_id, row.amount, { kind: 'revoke', note: `消费 #${consumptionId} 撤销，收回返现`, refId: consumptionId, allowDebt: true, createdBy: staff.id })
      affected.push({ memberId: row.member_id, amount: row.amount })
    }

    // 2. 这笔消费自己的位置收到的返现
    const own = await db.prepare('SELECT id FROM positions WHERE consumption_id = ?').bind(consumptionId).first()
    if (own) {
      positionState.delete(own.id)
      const { results: incoming } = await db.prepare("SELECT id, amount FROM rebates WHERE to_position_id = ? AND status = 'active'").bind(own.id).all()
      const total = incoming.reduce((sum, row) => sum + row.amount, 0)
      for (const row of incoming) statements.push(db.prepare("UPDATE rebates SET status = 'reversed' WHERE id = ?").bind(row.id))
      if (total > 0) {
        await ledger.debit(consumption.member_id, total, { kind: 'revoke', note: `消费 #${consumptionId} 撤销，收回该笔排队已得返现`, refId: consumptionId, allowDebt: true, createdBy: staff.id })
        affected.push({ memberId: consumption.member_id, amount: total })
      }
      statements.push(db.prepare("UPDATE positions SET status = 'revoked', finished_at = ? WHERE id = ?").bind(now, own.id))
    }

    for (const position of positionState.values()) {
      if (position.status === 'revoked') continue
      const finished = isFinished(position, settings.rebate)
      statements.push(db.prepare('UPDATE positions SET received = ?, contributions = ?, status = ?, finished_at = ? WHERE id = ?')
        .bind(position.received, position.contributions, finished ? 'done' : 'open', finished ? now : null, position.id))
    }

    statements.push(db.prepare("UPDATE consumptions SET status = 'revoked', revoked_at = ?, revoked_by = ? WHERE id = ?")
      .bind(now, staff.id, consumptionId))

    return {
      statements: [...statements, ...ledger.flush()],
      keys: ledger.memberKeys(),
      result: { consumptionId, affected }
    }
  })
}

/** 预览撤销会影响谁（给后台确认弹窗用） */
export async function previewRevoke(db, consumptionId) {
  const { results: outgoing } = await db.prepare(
    `SELECT p.member_id, m.name, m.phone, SUM(r.amount) AS amount FROM rebates r
     JOIN positions p ON p.id = r.to_position_id JOIN members m ON m.id = p.member_id
     WHERE r.from_consumption_id = ? AND r.status = 'active' AND p.consumption_id != ? GROUP BY p.member_id`
  ).bind(consumptionId, consumptionId).all()
  const incoming = await db.prepare(
    `SELECT COALESCE(SUM(r.amount), 0) AS amount FROM rebates r JOIN positions p ON p.id = r.to_position_id
     WHERE p.consumption_id = ? AND r.status = 'active'`
  ).bind(consumptionId).first()
  return { outgoing, incoming: incoming.amount }
}

/** 管理员插队：把某个位置调到所在队伍最前面 */
export async function promotePosition(db, positionId, now) {
  const position = await db.prepare('SELECT queue_key FROM positions WHERE id = ?').bind(positionId).first()
  if (!position) fail(404, '排队位置不存在')
  return transact(db, [`q:${position.queue_key}`], async () => {
    const current = await db.prepare('SELECT status FROM positions WHERE id = ?').bind(positionId).first()
    if (current.status !== 'open') fail(400, '这个位置已经结束，不能插队')
    const min = await db.prepare("SELECT MIN(seq) AS seq FROM positions WHERE queue_key = ? AND status = 'open'").bind(position.queue_key).first()
    return {
      statements: [db.prepare('UPDATE positions SET seq = ? WHERE id = ?').bind((min.seq ?? 1) - 1, positionId)],
      result: { positionId }
    }
  })
}

const REDEEM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** 客户兑换：商品或金豆，冻结积分并生成兑换码 */
export async function createRedemption(db, { memberId, kind, product, amount }, now) {
  const settings = await loadSettings(db)
  return transact(db, [`m:${memberId}`], async () => {
    const nextId = await idAllocator(db, ID_TABLES)
    const ledger = new Ledger(db, now, nextId)
    const id = nextId('redemptions')
    const points = kind === 'product' ? product.points : amount
    const title = kind === 'product' ? product.name : `积分兑换金豆 ${(amount / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })} 个`
    await ledger.debit(memberId, points, { kind: 'redeem', note: title, refId: id })
    const days = Number(settings.validity.redemptionDays)
    const code = randomCode(8, REDEEM_ALPHABET)
    const expiresAt = days > 0 ? now + days * 86400000 : null
    return {
      statements: [
        db.prepare('INSERT INTO redemptions (id, code, member_id, kind, product_id, title, points, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(id, code, memberId, kind, product?.id ?? null, title, points, now, expiresAt),
        ...ledger.flush()
      ],
      result: { id, code, title, points, expiresAt, balance: await ledger.balance(memberId) }
    }
  })
}

/** 核销兑换码 */
export async function verifyRedemption(db, code, staff, now) {
  const redemption = await db.prepare('SELECT id FROM redemptions WHERE code = ?').bind(code).first()
  if (!redemption) fail(404, '兑换码不存在')
  return transact(db, [`r:${redemption.id}`], async () => {
    const row = await db.prepare('SELECT * FROM redemptions WHERE id = ?').bind(redemption.id).first()
    if (row.status === 'redeemed') fail(400, '这个兑换码已经核销过了')
    if (row.status !== 'pending') fail(400, '这个兑换码已失效')
    if (row.expires_at !== null && row.expires_at <= now) fail(400, '这个兑换码已过期')
    return {
      statements: [db.prepare("UPDATE redemptions SET status = 'redeemed', handled_at = ?, handled_by = ?, store_id = ? WHERE id = ?")
        .bind(now, staff.id, staff.store_id || 'main', row.id)],
      result: { id: row.id }
    }
  })
}

/** 作废兑换码并退回积分（管理员取消或过期） */
async function closeRedemption(db, redemptionId, status, staffId, now) {
  const head = await db.prepare('SELECT member_id FROM redemptions WHERE id = ?').bind(redemptionId).first()
  if (!head) fail(404, '兑换码不存在')
  return transact(db, [`r:${redemptionId}`, `m:${head.member_id}`], async () => {
    const row = await db.prepare('SELECT * FROM redemptions WHERE id = ?').bind(redemptionId).first()
    if (row.status !== 'pending') fail(400, '这个兑换码已经处理过了')
    const settings = await loadSettings(db)
    const nextId = await idAllocator(db, ID_TABLES)
    const ledger = new Ledger(db, now, nextId)
    const note = status === 'expired' ? `兑换码过期，退回积分（${row.title}）` : `兑换取消，退回积分（${row.title}）`
    await ledger.credit(row.member_id, row.points, { source: 'refund', kind: 'refund', refId: row.id, note, expiresAt: pointsExpiry(settings, now), createdBy: staffId })
    return {
      statements: [
        db.prepare('UPDATE redemptions SET status = ?, handled_at = ?, handled_by = ? WHERE id = ?').bind(status, now, staffId, row.id),
        ...ledger.flush()
      ],
      result: { id: row.id }
    }
  })
}

export const cancelRedemption = (db, redemptionId, staff, now) => closeRedemption(db, redemptionId, 'cancelled', staff.id, now)

/** 处理过期兑换码（惰性执行：在相关请求时顺带处理） */
export async function sweepExpiredRedemptions(db, now, memberId = null) {
  const query = memberId
    ? db.prepare("SELECT id FROM redemptions WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ? AND member_id = ? LIMIT 20").bind(now, memberId)
    : db.prepare("SELECT id FROM redemptions WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ? LIMIT 20").bind(now)
  const { results } = await query.all()
  for (const row of results) {
    try {
      await closeRedemption(db, row.id, 'expired', null, now)
    } catch (error) {
      // 并发时可能已被别的请求处理，忽略
    }
  }
}

/** 把会员已过期的积分批次写成明细（惰性执行） */
export async function sweepExpiredPoints(db, memberId, now) {
  const expired = await db.prepare('SELECT 1 FROM point_lots WHERE member_id = ? AND remaining > 0 AND expires_at IS NOT NULL AND expires_at <= ? LIMIT 1')
    .bind(memberId, now).first()
  if (!expired) return
  await transact(db, [`m:${memberId}`], async () => {
    const ledger = new Ledger(db, now, await idAllocator(db, ID_TABLES))
    await ledger.load(memberId)
    return { statements: ledger.flush(), result: null }
  })
}

/** 管理员手动调整积分 */
export async function adjustPoints(db, memberId, delta, note, staff, now) {
  const settings = await loadSettings(db)
  return transact(db, [`m:${memberId}`], async () => {
    const ledger = new Ledger(db, now, await idAllocator(db, ID_TABLES))
    if (delta > 0) await ledger.credit(memberId, delta, { source: 'adjust', kind: 'adjust', note, expiresAt: pointsExpiry(settings, now), createdBy: staff.id })
    else await ledger.debit(memberId, -delta, { kind: 'adjust', note, createdBy: staff.id })
    return { statements: ledger.flush(), result: { balance: await ledger.balance(memberId) } }
  })
}
