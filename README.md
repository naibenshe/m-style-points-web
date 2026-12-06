# 新美业积分系统

会员 H5 + 管理后台 + 后端接口，部署在 Cloudflare Pages（免费套餐即可）。积分规则见 [`docs/points-rebate-rules.md`](docs/points-rebate-rules.md)。

## 目录

| 路径 | 内容 |
|---|---|
| `public/` | 静态页面：会员 H5（`/`）和管理后台（`/admin/`） |
| `functions/api/[[path]].js` | Cloudflare Pages Functions 入口，所有 `/api/*` 请求 |
| `src/rebate.js` | 返现计算核心（纯函数） |
| `src/services.js` | 入账、撤销、插队、兑换、过期等业务操作 |
| `src/points.js` | 积分账本（批次、有效期、欠分） |
| `src/api.js` | 接口路由与权限 |
| `migrations/` | D1 数据库结构与初始数据 |
| `scripts/create-owner.mjs` | 生成创建老板账号的 SQL |
| `tests/` | 单元测试与接口测试（用 Node 自带 SQLite 模拟 D1） |

## 本地测试

```bash
npm install
npm test
```

## 首次部署

需要 Cloudflare API 令牌（权限：Cloudflare Pages 编辑、D1 编辑、Workers 脚本编辑、帐户设置读取），放在环境变量 `CLOUDFLARE_API_TOKEN` 中。

```bash
# 1. 创建数据库，把输出的 database_id 填进 wrangler.toml
npx wrangler d1 create m-style-points

# 2. 建表并写入初始数据
npx wrangler d1 migrations apply m-style-points --remote

# 3. 创建老板账号
node scripts/create-owner.mjs <用户名> <密码> > /tmp/owner.sql
npx wrangler d1 execute m-style-points --remote --file /tmp/owner.sql

# 4. 创建 Pages 项目并发布
npx wrangler pages project create m-style-points --production-branch main
npx wrangler pages deploy
```

发布后：

- 会员 H5：`https://m-style-points.pages.dev/`
- 管理后台：`https://m-style-points.pages.dev/admin/`

## 更新

```bash
npx wrangler d1 migrations apply m-style-points --remote   # 有新的数据库迁移时
npx wrangler pages deploy
```

## 安全说明

- 会员用手机号登录（按 IP 限频），兑换时需再次输入手机后四位；入账码一次性、限时、输错限次。
- 员工密码使用 PBKDF2-SHA256 加盐哈希；登录失败限次。
- 写接口只接受 `application/json`，防止跨站表单提交。
- 所有写操作通过版本号做乐观并发控制，并发入账不会多发或少发返现。
