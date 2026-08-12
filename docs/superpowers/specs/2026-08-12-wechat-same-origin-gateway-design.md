# 微信同域手机入口设计

## 目标

为 M 造型会员积分系统提供一个微信内置浏览器可访问的免费 HTTPS 手机入口，并让手机号登录、会员资料、订单、积分与兑换请求不再由手机直接访问 `chatgpt.site`。

## 保持不变

- Sites 继续作为会员、订单、积分和运营配置的唯一数据来源。
- 现有 Sites 运营后台及其权限保持不变。
- 不迁移数据库，不复制业务数据，不修改现有会员记录。
- GitHub 仓库继续保存前端源代码。

## 方案

在 Netlify 部署静态会员前端和同域服务器中转：

1. 微信扫码打开 Netlify HTTPS 地址。
2. 前端只请求同域 `/api/*`。
3. Netlify 中转验证请求路径和方法，仅允许用户端接口。
4. 中转服务器向现有 Sites 后端发送请求，并原样返回业务响应。
5. 手机浏览器不会直接连接 `chatgpt.site`，因此不会触发截图中的微信访问封锁。

## 允许的接口

- `GET /api/frontend-config`
- `GET /api/rebate-settings`
- `GET /api/member-data`
- `POST /api/members/resolve`
- `POST /api/redemptions`
- `POST /api/consumption-submissions`

所有管理后台路径和未列出的接口均返回拒绝响应。请求体限制为 8 KB，响应不缓存。

## 客户端改动

- Netlify 域名下使用同域 `fetch` 请求 `/api/*`。
- 保留 GitHub Pages 和 Sites 的现有代码兼容性，但最终二维码只指向经验证的 Netlify 生产地址。
- 页面增加新的脚本版本号，避免微信继续使用旧缓存。
- 登录失败时显示服务返回的明确错误，不再只显示模糊的“网络失败”。

## 验证标准

发布前：

- 前端脚本语法测试通过。
- 中转接口白名单、方法限制、请求体限制测试通过。
- 构建及现有回归测试通过。

发布后：

- Netlify 首页返回 200，且不包含 Cloudflare `chatgpt.site` 封锁页。
- 线上前端加载的是新脚本版本。
- 通过 Netlify 同域 `POST /api/members/resolve` 使用 `13265460377` 登录成功。
- 返回会员 `会员0377` 和现有订单数据。
- 最终二维码解码结果与 Netlify 生产地址完全一致。

## 回退

该方案不改动 Sites 数据和后台。若 Netlify 部署失败，只停用新的手机入口即可，Sites 后台与现有数据不受影响。
