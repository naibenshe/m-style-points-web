// 生成创建老板账号的 SQL：node scripts/create-owner.mjs <用户名> <密码> [显示名]
// 输出的 SQL 用 wrangler d1 execute 执行即可。
import { hashPassword } from '../src/auth.js'

const [username, password, displayName = '老板'] = process.argv.slice(2)
if (!username || !password || password.length < 8) {
  console.error('用法：node scripts/create-owner.mjs <用户名> <至少 8 位密码> [显示名]')
  process.exit(1)
}
const quote = value => `'${String(value).replaceAll("'", "''")}'`
const { hash, salt } = await hashPassword(password)
console.log(`INSERT INTO staff (username, display_name, password_hash, password_salt, role, store_id, created_at) VALUES (${quote(username)}, ${quote(displayName)}, ${quote(hash)}, ${quote(salt)}, 'owner', 'main', ${Date.now()});`)
