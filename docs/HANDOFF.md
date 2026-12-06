# 交接文档（给新的对话窗口）

> 用法：新窗口里先说"请先读 docs/HANDOFF.md 和 docs/points-rebate-rules.md 再继续"。
> 最后更新：2026-12-06

## 1. 关于老板（用户）

- 用中文交流。用户**不懂技术**，请用简单的话解释，少用术语。
- 要用户点确认的弹窗，用户会点。**不要让用户在聊天里粘贴密码或令牌**，要走安全表单或环境设置。
- 用户说"按你推荐的"就是同意了。

## 2. 项目是什么

美业门店的**会员积分返现 H5**：
- 客户扫码进 H5。
- 收银员在后台录入消费金额，系统生成 4 位入账码。客户输入入账码后，这笔消费就进入返现排队。
- 客户拿到积分（1 积分 = ¥1）后，可以兑换门店商品，也可以兑换**金豆**（金豆就是现金，1:1）。两种都是生成兑换码，联系客服核销。

**完整业务规则在 `docs/points-rebate-rules.md`，老板已逐条确认。改逻辑前先读它。**

核心返现规则：
- 每笔消费在对应资金池的队尾排一个位置。
- 之后每一笔新消费，拿出 20% 返给队首那个位置，每个位置最多收 4 笔。
- 每个位置的上限是它自己那笔消费额的 80%。到了上限就提前结束，多出来的结转给下一位。
- 按消费金额分小/中/大三个池子，各自排队。池子的金额分界后台可以改。

## 3. 仓库与分支

- 仓库：`naibenshe/m-style-points-web`
- 工作分支：`claude/connection-status-check-o2k1x4`。新系统全在这里，**还没合并到 main，也没建 PR**。
- 旧版本由 ChatGPT 搭建，部署在 https://mzaoxing.ccwu.cc/preview/ 。旧后端是 https://m-style-points.fengqiu.chatgpt.site 。用户的 ChatGPT 已停订，所以我们在用户自己的账号上**重建了整套系统**。

## 4. 技术结构（新系统）

技术栈是 Cloudflare Pages + Pages Functions + D1（SQLite）。金额和积分一律存**整数"分"**，时间存毫秒时间戳。

| 位置 | 作用 |
|---|---|
| `public/index.html`、`app.js`、`styles.css` | 客户 H5：首页（入账码、返现进度条）、积分商城、我的 |
| `public/admin/` | 管理后台：入账、核销兑换码、消费记录（撤销/修改）、会员、排队（插队）、兑换记录、商品、规则设置（含"页面文字"）、门店与账号 |
| `functions/api/[[path]].js` | 把请求转给 `src/api.js` 的 `handleApi` |
| `src/rebate.js` | 返现分配算法（纯函数） |
| `src/services.js` | 消费入账、撤销（回收返现，余额不够时记欠款）、插队、兑换、核销、过期处理 |
| `src/points.js` | 积分账本：按批次记过期时间，先到期的先扣；有欠款时先还欠款 |
| `src/db.js` | 默认设置 `DEFAULT_SETTINGS`（含 15 条可编辑的客户端文字 `texts`）、乐观锁事务 `transact` |
| `src/auth.js` | 员工密码哈希、会话 token |
| `migrations/0001_init.sql` | 建表和初始数据（门店 main"新美业"、4 个示例商品） |
| `scripts/create-owner.mjs` | 生成老板账号的 SQL |
| `tests/` | `npm test`：19 个测试全部通过（用 node:sqlite 模拟 D1） |
| `README.md` | 部署步骤 |

客户端文字的规则：
- 只写"联系客服"，**不写"到店""前台"**。
- 客户端文字都能在后台「规则设置 → 页面文字」修改，留空保存会恢复默认。

## 5. 已完成

- 新系统整套写完：客户端、后台、接口、数据库，单元测试、接口测试和浏览器流程测试都通过了。
- "兑换现金"已全部改名为"兑换金豆"。
- 积分商城页按热门电商的样式重新设计：分类标签、排序、积分不够时显示"还差 X"进度。
- 客户端文字只写"联系客服"，并且后台可以自由编辑。
- 规则文档已更新。

## 6. 待办（按优先级）

1. **部署上线：缺一个有效的 Cloudflare API Token。**
   - 之前存的令牌无效，报错 6111（格式不对）。
   - 令牌要通过安全表单 `request_credential` 提交，host 是 `api.cloudflare.com`。用户需要先注册或登录 Cloudflare，再创建令牌，需要一步步教用户。
   - 拿到令牌后按 README 的步骤部署：
     1. `wrangler d1 create`
     2. 把 database_id 填进 `wrangler.toml`
     3. `migrations apply --remote`
     4. 创建老板账号，把网址、用户名、密码告诉用户
     5. `pages project create`
     6. `pages deploy`
     7. 部署后验证一遍
2. **商品清单**：等用户发名称、积分、图片，或者上线后用户在后台自己加。
3. **门店联系方式**（客服电话、地址、营业时间）：等用户发，或者在后台填。
4. **旧系统数据**：用户说"好像有密码，试一下"。如果用户导出或截图了，上线前迁移进来。
5. 上线后视情况合并到 main 或创建 PR，**要先问用户**。

## 7. 环境注意事项

- 云端环境 "m-style-points-web" 已放行 `mzaoxing.ccwu.cc`。
- 开发服务器被安全策略拦截，本地起不了。浏览器测试的做法是用 Playwright 的 `route.fulfill` 提供 `public/` 下的文件，并在进程内调用 `handleApi`。
- 测试命令：`npm test`，即 `node --no-warnings --test tests/*.test.mjs`。
- 提交信息里不要写模型名称。
