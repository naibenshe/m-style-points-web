import assert from 'node:assert/strict'
import test from 'node:test'
import { createD1 } from './d1-shim.mjs'
import { handleApi } from '../src/api.js'
import { hashPassword } from '../src/auth.js'

const DAY = 86400000

// 早期测试按“本人不自返”的数字写的；selfRebate: true 的用例单独验证默认规则
async function setup({ selfRebate = false } = {}) {
  const db = createD1()
  const row = db.raw.prepare("SELECT value FROM settings WHERE key = 'rebate'").get()
  db.raw.prepare("UPDATE settings SET value = ? WHERE key = 'rebate'").run(JSON.stringify({ ...JSON.parse(row.value), selfRebate }))
  let now = Date.UTC(2026, 11, 1, 2, 0, 0)
  const env = { DB: db, clock: () => now }
  const { hash, salt } = await hashPassword('owner-pass-123')
  db.raw.prepare("INSERT INTO staff (username, display_name, password_hash, password_salt, role, store_id, created_at) VALUES ('boss', '老板', ?, ?, 'owner', 'main', 0)").run(hash, salt)

  async function call(method, path, { token, body, ip = '1.1.1.1' } = {}) {
    const headers = { 'cf-connecting-ip': ip }
    if (token) headers.authorization = `Bearer ${token}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    const response = await handleApi(new Request(`https://example.test${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    }), env)
    return { status: response.status, data: await response.json() }
  }
  const ok = async (...args) => {
    const result = await call(...args)
    assert.ok(result.status < 300, `${args[0]} ${args[1]} -> ${result.status} ${JSON.stringify(result.data)}`)
    return result.data
  }
  const boss = (await ok('POST', '/api/admin/login', { body: { username: 'boss', password: 'owner-pass-123' } })).token
  const members = {}
  async function member(phone) {
    if (!members[phone]) members[phone] = (await ok('POST', '/api/login', { body: { phone } })).token
    return members[phone]
  }
  // 收银员生成入账码 → 客户输入
  async function spend(phone, yuan, staffToken = boss) {
    const { code } = await ok('POST', '/api/admin/entry-codes', { token: staffToken, body: { amount: String(yuan) } })
    return ok('POST', '/api/entries', { token: await member(phone), body: { code } })
  }
  const balance = async phone => (await ok('GET', '/api/me', { token: await member(phone) })).balance
  return { db, env, call, ok, boss, member, spend, balance, advance: ms => { now += ms } }
}

const phone = n => `1380000000${n}`

test('完整流程：与规则文档示例一致', async () => {
  const t = await setup()
  for (const [n, yuan] of [[1, 300], [2, 400], [3, 500], [4, 450], [5, 200]]) await t.spend(phone(n), yuan)
  assert.equal(await t.balance(phone(1)), 24000)
  assert.equal(await t.balance(phone(2)), 7000)
  assert.equal(await t.balance(phone(3)), 0)

  const me = await t.ok('GET', '/api/me', { token: await t.member(phone(1)) })
  assert.equal(me.member.name, '会员0001')
  assert.equal(me.member.phone, '138****0001')
  assert.equal(me.positions[0].received, 24000)
  assert.equal(me.positions[0].cap, 24000)
  assert.equal(me.positions[0].status, 'done')
  assert.ok(!('pool' in me.positions[0]), '客户端不暴露池子')
})

test('入账码：只能用一次，过期失效，连续输错会锁定', async () => {
  const t = await setup()
  const { code } = await t.ok('POST', '/api/admin/entry-codes', { token: t.boss, body: { amount: '88' } })
  await t.ok('POST', '/api/entries', { token: await t.member(phone(1)), body: { code } })
  const reuse = await t.call('POST', '/api/entries', { token: await t.member(phone(2)), body: { code } })
  assert.equal(reuse.status, 400)

  const fresh = await t.ok('POST', '/api/admin/entry-codes', { token: t.boss, body: { amount: '88' } })
  t.advance(11 * 60000)
  assert.equal((await t.call('POST', '/api/entries', { token: await t.member(phone(2)), body: { code: fresh.code } })).status, 400)

  const token = await t.member(phone(3))
  for (let i = 0; i < 5; i += 1) await t.call('POST', '/api/entries', { token, body: { code: '0000' } })
  const locked = await t.call('POST', '/api/entries', { token, body: { code: '0000' } })
  assert.equal(locked.status, 429)
})

test('兑换现金与商品：核对手机后四位、冻结积分、核销只能一次', async () => {
  const t = await setup()
  await t.spend(phone(1), 1000)
  await t.spend(phone(2), 1000) // 同在大池，1 号得 200
  const token = await t.member(phone(1))
  assert.equal((await t.call('POST', '/api/redemptions', { token, body: { kind: 'cash', amount: '10', phoneLast4: '9999' } })).status, 400)
  assert.equal((await t.call('POST', '/api/redemptions', { token, body: { kind: 'cash', amount: '201', phoneLast4: '0001' } })).status, 400, '积分不足')
  const cash = await t.ok('POST', '/api/redemptions', { token, body: { kind: 'cash', amount: '50', phoneLast4: '0001' } })
  assert.equal(cash.balance, 15000)
  assert.match(cash.code, /^[A-Z2-9]{8}$/)
  await t.ok('POST', `/api/admin/redemptions/${cash.code}/verify`, { token: t.boss, body: {} })
  assert.equal((await t.call('POST', `/api/admin/redemptions/${cash.code}/verify`, { token: t.boss, body: {} })).status, 400)

  const products = (await t.ok('GET', '/api/config')).products
  assert.equal(products.length, 4)
  const tooExpensive = await t.call('POST', '/api/redemptions', { token, body: { kind: 'product', productId: products[0].id, phoneLast4: '0001' } })
  assert.equal(tooExpensive.status, 400)
})

test('撤销消费：收回返现，被撤销的位置作废，前面的位置重新打开', async () => {
  const t = await setup()
  for (const [n, yuan] of [[1, 300], [2, 400], [3, 500], [4, 450], [5, 200]]) await t.spend(phone(n), yuan)
  const { consumptions } = await t.ok('GET', '/api/admin/consumptions', { token: t.boss })
  const fourth = consumptions.find(c => c.phone === '138****0004')
  const preview = await t.ok('GET', `/api/admin/consumptions/${fourth.id}/revoke-preview`, { token: t.boss })
  assert.equal(preview.outgoing.length, 2)
  await t.ok('POST', `/api/admin/consumptions/${fourth.id}/revoke`, { token: t.boss, body: {} })
  assert.equal(await t.balance(phone(1)), 18000)
  assert.equal(await t.balance(phone(2)), 4000, '只剩 5 号给的 40')
  const me = await t.ok('GET', '/api/me', { token: await t.member(phone(1)) })
  assert.equal(me.positions[0].status, 'open')
  assert.equal(me.positions[0].contributions, 2)
  assert.equal((await t.call('POST', `/api/admin/consumptions/${fourth.id}/revoke`, { token: t.boss, body: {} })).status, 400)
})

test('撤销已被花掉的返现会形成欠分，之后的返现先抵欠分', async () => {
  const t = await setup()
  await t.spend(phone(1), 100)
  await t.spend(phone(2), 100) // 1 号得 20
  await t.ok('POST', '/api/redemptions', { token: await t.member(phone(1)), body: { kind: 'cash', amount: '20', phoneLast4: '0001' } })
  const { consumptions } = await t.ok('GET', '/api/admin/consumptions', { token: t.boss })
  await t.ok('POST', `/api/admin/consumptions/${consumptions.find(c => c.phone === '138****0002').id}/revoke`, { token: t.boss, body: {} })
  assert.equal(await t.balance(phone(1)), -2000)
  await t.spend(phone(3), 100) // 1 号的位置重新打开，又得 20
  assert.equal(await t.balance(phone(1)), 0)
})

test('修改金额：原消费撤销，按新金额重新入账', async () => {
  const t = await setup()
  await t.spend(phone(1), 100)
  await t.spend(phone(2), 50)
  const { consumptions } = await t.ok('GET', '/api/admin/consumptions', { token: t.boss })
  await t.ok('POST', `/api/admin/consumptions/${consumptions[0].id}/amend`, { token: t.boss, body: { amount: '60' } })
  assert.equal(await t.balance(phone(1)), 1200)
})

test('积分和兑换码按后台设置的有效期过期，兑换码过期退回积分', async () => {
  const t = await setup()
  await t.spend(phone(1), 100)
  await t.spend(phone(2), 100)
  const token = await t.member(phone(1))
  const redemption = await t.ok('POST', '/api/redemptions', { token, body: { kind: 'cash', amount: '5', phoneLast4: '0001' } })
  assert.equal(await t.balance(phone(1)), 1500)
  t.advance(30 * DAY + 1000)
  // 兑换码过期 → 退回 5 分（新的有效期）；原批次 15 分过期
  const me = await t.ok('GET', '/api/me', { token })
  assert.equal(me.balance, 500)
  assert.ok(me.events.some(e => e.kind === 'expire' && e.delta === -1500))
  assert.equal(me.redemptions.find(r => r.code === redemption.code).status, 'expired')

  const boss = (await t.ok('POST', '/api/admin/login', { body: { username: 'boss', password: 'owner-pass-123' } })).token
  await t.ok('PUT', '/api/admin/settings', { token: boss, body: { validity: { pointsDays: 0, redemptionDays: 0 } } })
  const { code } = await t.ok('POST', '/api/admin/entry-codes', { token: boss, body: { amount: '100' } })
  await t.ok('POST', '/api/entries', { token: await t.member(phone(3)), body: { code } }) // 1 号仍在队首，再得 20，永久有效
  t.advance(140 * DAY) // 远超默认 30 天，但仍在客户登录有效期 180 天内
  assert.equal(await t.balance(phone(1)), 2000, '退回的 5 分已按 30 天过期，新得的 20 分永久有效')
})

test('管理员插队：被插队的位置先拿到下一笔返现', async () => {
  const t = await setup()
  await t.spend(phone(1), 1000)
  await t.spend(phone(2), 1000)
  await t.spend(phone(3), 1000) // 1 号已拿 2 笔
  const { queues } = await t.ok('GET', '/api/admin/queues', { token: t.boss })
  const large = queues.large.positions
  assert.deepEqual(large.map(p => p.phone), ['138****0001', '138****0002', '138****0003'])
  await t.ok('POST', `/api/admin/positions/${large[2].id}/promote`, { token: t.boss, body: {} })
  await t.spend(phone(4), 1000)
  assert.equal(await t.balance(phone(3)), 20000)
})

test('权限：收银员只能操作本店基础功能，不能改设置、插队、调积分', async () => {
  const t = await setup()
  await t.ok('POST', '/api/admin/staff', { token: t.boss, body: { username: 'cashier1', displayName: '小李', password: 'cashier-123', storeId: 'main' } })
  const cashier = (await t.ok('POST', '/api/admin/login', { body: { username: 'cashier1', password: 'cashier-123' } })).token
  await t.spend(phone(1), 100, cashier)
  assert.equal((await t.call('GET', '/api/admin/settings', { token: cashier })).status, 403)
  assert.equal((await t.call('POST', '/api/admin/members/1/adjust', { token: cashier, body: { delta: '10', note: 'x' } })).status, 403)
  assert.equal((await t.call('GET', '/api/admin/settings')).status, 401)
  assert.equal((await t.call('GET', '/api/me')).status, 401)
  const wrong = await t.call('POST', '/api/admin/login', { body: { username: 'cashier1', password: 'nope' } })
  assert.equal(wrong.status, 401)
})

test('不接受非 JSON 的写请求（防跨站表单）', async () => {
  const t = await setup()
  const response = await handleApi(new Request('https://example.test/api/login', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'phone=13800000001'
  }), t.env)
  assert.equal(response.status, 415)
})

test('并发入账：同一队伍同时提交多笔，返现总数和上限保持正确', async () => {
  const t = await setup()
  const codes = []
  for (let i = 0; i < 8; i += 1) codes.push((await t.ok('POST', '/api/admin/entry-codes', { token: t.boss, body: { amount: '100' } })).code)
  const tokens = []
  for (let i = 0; i < 8; i += 1) tokens.push(await t.member(`1390000000${i}`))
  const results = await Promise.all(codes.map((code, i) => t.call('POST', '/api/entries', { token: tokens[i], body: { code } })))
  assert.ok(results.every(r => r.status === 200), JSON.stringify(results.filter(r => r.status !== 200)))
  const rows = t.db.raw.prepare("SELECT cap, received, contributions FROM positions WHERE status != 'revoked'").all()
  assert.ok(rows.every(r => r.received <= r.cap && r.contributions <= 4))
  const totalRebates = t.db.raw.prepare("SELECT SUM(amount) AS s FROM rebates WHERE status = 'active'").get().s
  const totalReceived = rows.reduce((sum, r) => sum + r.received, 0)
  assert.equal(totalRebates, totalReceived)
  assert.equal(totalRebates, 7 * 2000, '8 笔各 100 元：第一笔无人可返，其余 7 笔各返 20')
})

test('页面文字：老板在后台修改后客户端生效，留空恢复默认', async () => {
  const t = await setup()
  const before = await t.ok('GET', '/api/config')
  assert.equal(before.texts.beanBannerSubtitle, '1 积分 = 1 金豆 · 联系客服兑换')
  assert.ok(!Object.values(before.texts).some(text => /到店|前台/.test(text)), '默认文字不提到店和前台')
  await t.ok('PUT', '/api/admin/settings', { token: t.boss, body: { texts: { beanBannerSubtitle: '加微信客服兑换', mallTitle: '' } } })
  const after = await t.ok('GET', '/api/config')
  assert.equal(after.texts.beanBannerSubtitle, '加微信客服兑换')
  assert.equal(after.texts.mallTitle, '积分商城')
})

test('本人自返（默认规则）：消费者马上拿 20%，算第 1 笔，后面 3 位客户返满', async () => {
  const t = await setup({ selfRebate: true })
  for (const [n, yuan] of [[1, 300], [2, 400], [3, 500], [4, 450], [5, 200]]) await t.spend(phone(n), yuan)
  // A=300：自返 60 + B 返 80 + C 返 100 = 240（满 80%，第 3 笔就满了）
  assert.equal(await t.balance(phone(1)), 24000)
  // B=400：自返 80 + D 返 90 + E 返 40 = 210，已 3 笔，还差 1 笔
  assert.equal(await t.balance(phone(2)), 21000)
  assert.equal(await t.balance(phone(3)), 10000)
  assert.equal(await t.balance(phone(4)), 9000)
  assert.equal(await t.balance(phone(5)), 4000)
  const me = await t.ok('GET', '/api/me', { token: await t.member(phone(2)) })
  assert.equal(me.positions[0].contributions, 3)
  assert.equal(me.positions[0].status, 'open')

  // 第 6 位消费 300：自返 60，B 收到第 4 笔 60 → 270（上限 320 未到，但 4 笔已满，结束）
  await t.spend(phone(6), 300)
  assert.equal(await t.balance(phone(2)), 27000)
  const after = await t.ok('GET', '/api/me', { token: await t.member(phone(2)) })
  assert.equal(after.positions[0].status, 'done')
  assert.equal(after.positions[0].contributions, 4)
})

test('本人自返：撤销时自返积分只收回一次', async () => {
  const t = await setup({ selfRebate: true })
  for (const [n, yuan] of [[1, 300], [2, 400]]) await t.spend(phone(n), yuan)
  const { consumptions } = await t.ok('GET', '/api/admin/consumptions', { token: t.boss })
  const last = consumptions.find(c => c.amount === 40000)
  const preview = await t.ok('GET', `/api/admin/consumptions/${last.id}/revoke-preview`, { token: t.boss })
  assert.equal(preview.incoming, 8000)
  assert.equal(preview.outgoing.reduce((sum, row) => sum + row.amount, 0), 8000)
  await t.ok('POST', `/api/admin/consumptions/${last.id}/revoke`, { token: t.boss, body: {} })
  assert.equal(await t.balance(phone(2)), 0)
  assert.equal(await t.balance(phone(1)), 6000)
})
