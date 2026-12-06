// 积分返现计算核心（纯函数，不碰数据库），规则见 docs/points-rebate-rules.md。
// 金额单位：分。

export const POOL_LABELS = { small: '小池', medium: '中池', large: '大池' }

export function poolFor(amount, settings) {
  if (amount <= settings.smallMax) return 'small'
  if (amount <= settings.mediumMax) return 'medium'
  return 'large'
}

export function queueKeyFor(storeId, pool, settings) {
  return settings.queueScope === 'chain' ? `chain:${pool}` : `store:${storeId}:${pool}`
}

export function capFor(amount, settings) {
  return Math.round(amount * settings.capRate)
}

export function isFinished(position, settings) {
  return position.received >= position.cap || position.contributions >= settings.maxContributions
}

/**
 * 计算一笔新消费的返现分配。
 *
 * @param {Array<{id, cap, received, contributions}>} queue 同一队伍中未结束的位置，按排队顺序
 * @param {{id, cap}} newPosition 这笔消费自己的新位置（排到队尾）
 * @param {number} amount 消费金额（分）
 * @param {object} settings 返现参数
 * @returns {{
 *   allocations: Array<{positionId, amount, kind: 'self'|'rebate'|'carry'}>, // self = 本人消费的自返
 *   positions: Array<{id, cap, received, contributions, finished}>, // 所有被改动过的位置的新状态（含新位置）
 *   discarded: number // 没有发出去的积分（例如队伍为空）
 * }}
 */
export function allocateRebate(queue, newPosition, amount, settings) {
  const working = queue.map(position => ({ ...position }))
  const fresh = { id: newPosition.id, cap: newPosition.cap, received: 0, contributions: 0 }
  const allocations = []
  const touched = new Set([fresh.id])
  const share = Math.round(amount * settings.ratio)
  let remaining = share

  // 第零步（selfRebate）：消费者本人先拿这笔消费额的 ratio，算自己位置的第 1 笔
  if (settings.selfRebate && share > 0) {
    const own = Math.min(share, fresh.cap)
    fresh.received += own
    fresh.contributions += 1
    if (own > 0) allocations.push({ positionId: fresh.id, amount: own, kind: 'self' })
  }

  // 第一步：返给队首（不含这笔消费自己的新位置）
  const head = working.find(position => !isFinished(position, settings))
  if (!head || remaining <= 0) {
    return { allocations, positions: [summarize(fresh, settings)], discarded: Math.max(0, remaining) }
  }
  const give = Math.min(remaining, head.cap - head.received)
  head.received += give
  head.contributions += 1
  touched.add(head.id)
  if (give > 0) allocations.push({ positionId: head.id, amount: give, kind: 'rebate' })
  remaining -= give

  // 第二步：超出上限的部分依次结转给后面的位置（新位置也在队尾参与接收）
  if (settings.carryOverflow && remaining > 0) {
    working.push(fresh)
    for (const position of working) {
      if (remaining <= 0) break
      if (position === head || isFinished(position, settings)) continue
      const carry = Math.min(remaining, position.cap - position.received)
      if (carry <= 0) continue
      position.received += carry
      touched.add(position.id)
      allocations.push({ positionId: position.id, amount: carry, kind: 'carry' })
      remaining -= carry
    }
  }

  const all = [...working.filter(position => position !== fresh), fresh]
  return {
    allocations,
    positions: all.filter(position => touched.has(position.id)).map(position => summarize(position, settings)),
    discarded: remaining
  }
}

function summarize(position, settings) {
  return {
    id: position.id,
    cap: position.cap,
    received: position.received,
    contributions: position.contributions,
    finished: isFinished(position, settings)
  }
}
