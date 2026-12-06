// 积分账本：按批次记账，支持有效期（先扣最早过期的批次）和欠分（撤销已花掉的返现时）。
import { fail } from './http.js'

const sortLots = (a, b) => {
  const ea = a.expires_at ?? Infinity
  const eb = b.expires_at ?? Infinity
  return ea - eb || a.id - b.id
}

export function pointsExpiry(settings, now) {
  const days = Number(settings.validity.pointsDays)
  return days > 0 ? now + days * 86400000 : null
}

export class Ledger {
  constructor(db, now, nextId) {
    this.db = db
    this.now = now
    this.nextId = nextId
    this.members = new Map()
    this.statements = []
  }

  async load(memberId) {
    if (this.members.has(memberId)) return this.members.get(memberId)
    const member = await this.db.prepare('SELECT id, debt FROM members WHERE id = ?').bind(memberId).first()
    if (!member) fail(404, '会员不存在')
    const { results } = await this.db.prepare('SELECT id, remaining, expires_at FROM point_lots WHERE member_id = ? AND remaining > 0')
      .bind(memberId)
      .all()
    const state = { id: memberId, debt: member.debt, startDebt: member.debt, lots: [] }
    for (const lot of results) {
      if (lot.expires_at !== null && lot.expires_at <= this.now) {
        // 过期：清零并记一条明细
        this.statements.push(this.db.prepare('UPDATE point_lots SET remaining = 0 WHERE id = ?').bind(lot.id))
        this.event(memberId, -lot.remaining, 'expire', '积分过期')
      } else {
        state.lots.push({ ...lot, original: lot.remaining })
      }
    }
    state.lots.sort(sortLots)
    this.members.set(memberId, state)
    return state
  }

  async balance(memberId) {
    const state = await this.load(memberId)
    return state.lots.reduce((sum, lot) => sum + lot.remaining, 0) - state.debt
  }

  event(memberId, delta, kind, note, refId = null, createdBy = null) {
    this.statements.push(this.db.prepare(
      'INSERT INTO point_events (id, member_id, delta, kind, note, ref_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(this.nextId('point_events'), memberId, delta, kind, note, refId, createdBy, this.now))
  }

  /** 加积分：先抵扣欠分，剩余部分作为新批次 */
  async credit(memberId, amount, { source, refId = null, note, kind = source, expiresAt = null, createdBy = null }) {
    if (amount <= 0) return
    const state = await this.load(memberId)
    const repay = Math.min(state.debt, amount)
    state.debt -= repay
    const id = this.nextId('point_lots')
    state.lots.push({ id, remaining: amount - repay, original: null, expires_at: expiresAt, isNew: true, amount, source, refId })
    state.lots.sort(sortLots)
    this.event(memberId, amount, kind, note, refId, createdBy)
  }

  /** 扣积分：先扣最早过期的；不够时 allowDebt 则记为欠分，否则报错 */
  async debit(memberId, amount, { kind, note, refId = null, allowDebt = false, createdBy = null }) {
    if (amount <= 0) return
    const state = await this.load(memberId)
    const available = state.lots.reduce((sum, lot) => sum + lot.remaining, 0) - state.debt
    if (!allowDebt && available < amount) fail(400, '积分不足')
    let left = amount
    for (const lot of state.lots) {
      if (left <= 0) break
      const take = Math.min(lot.remaining, left)
      lot.remaining -= take
      left -= take
    }
    state.debt += left
    this.event(memberId, -amount, kind, note, refId, createdBy)
  }

  flush() {
    const statements = [...this.statements]
    for (const state of this.members.values()) {
      if (state.debt !== state.startDebt) {
        statements.push(this.db.prepare('UPDATE members SET debt = ? WHERE id = ?').bind(state.debt, state.id))
      }
      for (const lot of state.lots) {
        if (lot.isNew) {
          statements.push(this.db.prepare(
            'INSERT INTO point_lots (id, member_id, amount, remaining, source, ref_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          ).bind(lot.id, state.id, lot.amount, lot.remaining, lot.source, lot.refId, this.now, lot.expires_at))
        } else if (lot.remaining !== lot.original) {
          statements.push(this.db.prepare('UPDATE point_lots SET remaining = ? WHERE id = ?').bind(lot.remaining, lot.id))
        }
      }
    }
    return statements
  }

  memberKeys() {
    return [...this.members.keys()].map(id => `m:${id}`)
  }
}

/** 只读计算余额（不写库），给查询接口用 */
export async function readBalance(db, memberId, now) {
  const row = await db.prepare(`SELECT
      COALESCE((SELECT SUM(remaining) FROM point_lots WHERE member_id = ?1 AND remaining > 0 AND (expires_at IS NULL OR expires_at > ?2)), 0)
      - (SELECT debt FROM members WHERE id = ?1) AS balance`)
    .bind(memberId, now)
    .first()
  return row?.balance ?? 0
}
