// Cloudflare Pages Functions 入口：所有 /api/* 请求交给 src/api.js 处理
import { handleApi } from '../../src/api.js'

export const onRequest = ({ request, env }) => handleApi(request, env)
