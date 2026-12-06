import assert from 'node:assert/strict'
import test from 'node:test'
import { allocateRebate, capFor, poolFor } from '../src/rebate.js'

const settings = { ratio: 0.2, maxContributions: 4, capRate: 0.8, carryOverflow: true, smallMax: 10000, mediumMax: 50000 }

// 用元为单位模拟一个队伍，便于和规则文档里的例子对照
function simulate(amountsYuan, overrides = {}) {
  const s = { ...settings, ...overrides }
  const positions = []
  const log = []
  amountsYuan.forEach((yuan, index) => {
    const id = index + 1
    const amount = yuan * 100
    const queue = positions.filter(p => !p.finished)
    const result = allocateRebate(queue, { id, cap: capFor(amount, s) }, amount, s)
    result.positions.forEach(update => {
      const existing = positions.find(p => p.id === update.id)
      if (existing) Object.assign(existing, update)
      else positions.push({ ...update })
    })
    log.push(result)
  })
  const byId = id => positions.find(p => p.id === id)
  return { positions, log, byId }
}

test('分池：按单笔金额进入小池、中池、大池（含边界与超范围金额）', () => {
  assert.equal(poolFor(1500, settings), 'small')
  assert.equal(poolFor(10000, settings), 'small')
  assert.equal(poolFor(10001, settings), 'medium')
  assert.equal(poolFor(50000, settings), 'medium')
  assert.equal(poolFor(50001, settings), 'large')
  assert.equal(poolFor(300000, settings), 'large')
})

test('规则文档示例：1 号提前结束，多出的 30 分结转给 2 号', () => {
  const { byId, log } = simulate([300, 400, 500, 450, 200])
  assert.deepEqual(log[0].allocations, [])
  assert.equal(log[0].discarded, 6000, '队伍第一笔没有人可返')
  assert.deepEqual(log[3].allocations, [
    { positionId: 1, amount: 6000, kind: 'rebate' },
    { positionId: 2, amount: 3000, kind: 'carry' }
  ])
  assert.equal(byId(1).received, 24000)
  assert.equal(byId(1).finished, true)
  assert.equal(byId(1).contributions, 3)
  assert.equal(byId(2).received, 7000, '结转 30 + 5 号返 40')
  assert.equal(byId(2).contributions, 1, '结转不计笔数')
})

test('凑满 4 笔即结束，下一笔轮到 2 号（1 号吃 2-5，2 号吃 6-9）', () => {
  const { byId, log } = simulate([1000, 100, 100, 100, 100, 100, 100, 100, 100, 100])
  assert.equal(byId(1).contributions, 4)
  assert.equal(byId(1).received, 8000)
  assert.equal(byId(1).finished, true)
  for (let i = 5; i <= 8; i += 1) assert.equal(log[i].allocations[0].positionId, 2)
  assert.equal(byId(2).finished, true, '2 号上限 80 分，4 笔各 20 分正好')
  assert.equal(log[9].allocations[0].positionId, 3, '第 10 笔返给 3 号')
})

test('只有一个人在排队时，超出部分结转给刚消费的人自己的新位置', () => {
  const { byId, log } = simulate([100, 500])
  assert.deepEqual(log[1].allocations, [
    { positionId: 1, amount: 8000, kind: 'rebate' },
    { positionId: 2, amount: 2000, kind: 'carry' }
  ])
  assert.equal(byId(2).received, 2000)
})

test('结转可以连续向后流动多个位置', () => {
  const { log } = simulate([10, 10, 10, 1000])
  // 第 2、3 笔都返给 1 号（共 4 元）。第 4 笔 200 元返现：1 号上限 8 元再拿 4；剩 196 依次结转 2 号(补满 8)、3 号(补满 8)、4 号新位置(接 180)
  assert.deepEqual(log[3].allocations, [
    { positionId: 1, amount: 400, kind: 'rebate' },
    { positionId: 2, amount: 800, kind: 'carry' },
    { positionId: 3, amount: 800, kind: 'carry' },
    { positionId: 4, amount: 18000, kind: 'carry' }
  ])
})

test('关闭结转时，超出部分不发放', () => {
  const { log } = simulate([100, 500], { carryOverflow: false })
  assert.deepEqual(log[1].allocations, [{ positionId: 1, amount: 8000, kind: 'rebate' }])
  assert.equal(log[1].discarded, 2000)
})

test('本人自返：新位置先得 ratio 并计 1 笔，队首照常得 ratio', () => {
  const s = { ...settings, selfRebate: true }
  const r = allocateRebate([{ id: 1, cap: 8000, received: 2000, contributions: 1 }], { id: 2, cap: 8000 }, 10000, s)
  assert.deepEqual(r.allocations, [
    { positionId: 2, amount: 2000, kind: 'self' },
    { positionId: 1, amount: 2000, kind: 'rebate' }
  ])
  assert.deepEqual(r.positions.find(p => p.id === 2), { id: 2, cap: 8000, received: 2000, contributions: 1, finished: false })
})

test('本人自返：队伍为空时也给自己返', () => {
  const r = allocateRebate([], { id: 1, cap: 8000 }, 10000, { ...settings, selfRebate: true })
  assert.deepEqual(r.allocations, [{ positionId: 1, amount: 2000, kind: 'self' }])
  assert.equal(r.discarded, 2000)
})
