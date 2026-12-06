import { fail } from './http.js'

export const DEFAULT_SETTINGS = {
  rebate: { ratio: 0.2, maxContributions: 4, capRate: 0.8, carryOverflow: true, selfRebate: true, smallMax: 10000, mediumMax: 50000, queueScope: 'store' },
  validity: { pointsDays: 30, redemptionDays: 30, entryCodeMinutes: 10 },
  contact: { phone: '', address: '', hours: '09:00 - 21:00' },
  frontend: { homeHeroImage: './assets/generated/home-hero-new-beauty.png' },
  texts: {
    loginTip: '首次扫码进入，请输入手机号完成会员绑定。',
    entryTitle: '输入收银员入账码',
    progressTitle: '我的返现进度',
    progressEmpty: '输入收银员给你的入账码，就会出现返现进度条。',
    progressHelp: '每次消费，你自己马上获得这笔消费额 {返现比例}% 的积分，同时得到一条返现进度条。之后消费的客户会按顺序继续为你返现（每位客户消费额的 {返现比例}%），连同你自己一共 {返现笔数} 笔。进度条满了（达到你这笔消费额的 {上限比例}%）就完成了。积分实时到账，可兑换商品或金豆。',
    memberCardSubtitle: '享受专属特权，立省更多',
    mallTitle: '积分商城',
    beanBannerTitle: '积分兑换金豆',
    beanBannerSubtitle: '1 积分 = 1 金豆 · 联系客服兑换',
    beanHint: '确认后积分将被冻结并生成兑换码，请联系客服兑换等额现金。',
    productHint: '确认后将扣除积分并生成兑换码，请联系客服领取。',
    shortHint: '多来消费，等其他客户为你返现，积分就够啦。',
    redeemResultHint: '请把兑换码出示给客服。',
    steps: '选择商品\n输入手机后四位\n获得兑换码\n联系客服领取',
    contactEmpty: '请联系客服。'
  }
}

export async function loadSettings(db) {
  const { results } = await db.prepare('SELECT key, value FROM settings').all()
  const settings = structuredClone(DEFAULT_SETTINGS)
  for (const row of results) {
    try {
      settings[row.key] = { ...(settings[row.key] || {}), ...JSON.parse(row.value) }
    } catch (error) {
      // 忽略损坏的设置，使用默认值
    }
  }
  return settings
}

export function saveSettingStatement(db, key, value) {
  return db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, JSON.stringify(value))
}

const isRetryable = error => /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(String(error?.message || error))

/**
 * 乐观并发事务。
 * keys：本次操作会影响的对象（如 q:队伍、m:会员）。build() 读取数据并返回
 * { statements, result, keys? }；若 build 发现还涉及更多对象，返回 keys，会自动补上重来。
 * 所有语句与版本号写入在同一个 D1 batch（事务）中执行；若期间有别的请求改过同一对象，
 * 版本号主键冲突导致整批回滚，然后重试。
 */
export async function transact(db, keys, build, retries = 5) {
  let lockKeys = [...new Set(keys)]
  for (let attempt = 0; ; attempt += 1) {
    const versions = await readVersions(db, lockKeys)
    const plan = await build()
    const extra = (plan.keys || []).filter(key => !lockKeys.includes(key))
    if (extra.length) {
      lockKeys = [...lockKeys, ...new Set(extra)]
      continue
    }
    const guardStatements = lockKeys.flatMap(key => [
      db.prepare('INSERT INTO guards (key, ver) VALUES (?, ?)').bind(key, versions[key] + 1),
      db.prepare('DELETE FROM guards WHERE key = ? AND ver < ?').bind(key, versions[key] - 1)
    ])
    try {
      await db.batch([...guardStatements, ...plan.statements])
      return plan.result
    } catch (error) {
      if (attempt < retries && isRetryable(error)) continue
      throw error
    }
  }
}

async function readVersions(db, keys) {
  const versions = Object.fromEntries(keys.map(key => [key, 0]))
  if (!keys.length) return versions
  const placeholders = keys.map(() => '?').join(',')
  const { results } = await db.prepare(`SELECT key, MAX(ver) AS ver FROM guards WHERE key IN (${placeholders}) GROUP BY key`)
    .bind(...keys)
    .all()
  for (const row of results) versions[row.key] = row.ver
  return versions
}

/** 为一个事务预先分配自增主键，避免同一批语句之间互相依赖 lastRowId */
export async function idAllocator(db, tables) {
  const next = {}
  for (const table of tables) {
    const row = await db.prepare(`SELECT COALESCE(MAX(id), 0) AS id FROM ${table}`).first()
    next[table] = row.id + 1
  }
  return table => next[table]++
}

// ---- 防暴力尝试 ----

export async function assertNotLocked(db, key, limit, now, message) {
  const row = await db.prepare('SELECT count, reset_at FROM attempts WHERE key = ?').bind(key).first()
  if (row && row.reset_at > now && row.count >= limit) {
    const minutes = Math.max(1, Math.ceil((row.reset_at - now) / 60000))
    fail(429, `${message}，请 ${minutes} 分钟后再试`)
  }
}

export async function recordAttempt(db, key, windowMs, now) {
  await db.prepare(`INSERT INTO attempts (key, count, reset_at) VALUES (?1, 1, ?2)
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN attempts.reset_at <= ?3 THEN 1 ELSE attempts.count + 1 END,
      reset_at = CASE WHEN attempts.reset_at <= ?3 THEN ?2 ELSE attempts.reset_at END`)
    .bind(key, now + windowMs, now)
    .run()
}

export async function clearAttempts(db, key) {
  await db.prepare('DELETE FROM attempts WHERE key = ?').bind(key).run()
}
