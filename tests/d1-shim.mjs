// 用 Node 自带 SQLite 模拟 Cloudflare D1 的接口，供本地测试使用
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'

class Statement {
  constructor(db, sql, params = []) {
    this.db = db
    this.sql = sql
    this.params = params
  }
  bind(...params) {
    return new Statement(this.db, this.sql, params.map(p => (typeof p === 'boolean' ? Number(p) : p === undefined ? null : p)))
  }
  async first() {
    return this.db.prepare(this.sql).get(...this.params) ?? null
  }
  async all() {
    return { results: this.db.prepare(this.sql).all(...this.params) }
  }
  async run() {
    const info = this.db.prepare(this.sql).run(...this.params)
    return { meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } }
  }
  runSync() {
    return this.db.prepare(this.sql).run(...this.params)
  }
}

export function createD1() {
  const db = new DatabaseSync(':memory:')
  const dir = new URL('../migrations/', import.meta.url)
  for (const file of readdirSync(dir).sort()) db.exec(readFileSync(new URL(file, dir), 'utf8'))
  return {
    raw: db,
    prepare: sql => new Statement(db, sql),
    async batch(statements) {
      db.exec('BEGIN')
      try {
        const results = statements.map(s => s.runSync())
        db.exec('COMMIT')
        return results
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
  }
}
