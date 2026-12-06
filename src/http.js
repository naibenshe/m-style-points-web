export class ApiError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

export const fail = (status, message, extra) => {
  throw new ApiError(status, message, extra)
}

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }
  })
}

export async function readJson(request) {
  const text = await request.text()
  if (text.length > 16 * 1024) fail(413, '请求内容过大')
  if (!text) return {}
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' ? value : {}
  } catch (error) {
    fail(400, '请求格式错误')
  }
}

// 把 "12.5" 这样的元金额转换成分；非法则报错
export function parseYuan(value, field = '金额') {
  const text = String(value ?? '').trim()
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(text)) fail(400, `${field}格式不正确`)
  const cents = Math.round(Number(text) * 100)
  if (cents <= 0) fail(400, `${field}必须大于 0`)
  return cents
}

export function requireString(value, field, { min = 1, max = 50 } = {}) {
  const text = String(value ?? '').trim()
  if (text.length < min || text.length > max) fail(400, `${field}长度应为 ${min}-${max} 个字符`)
  return text
}

export function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown'
}

/**
 * 极简路由：routes 为 [method, pattern, handler]，pattern 形如 /api/admin/members/:id
 */
export function matchRoute(routes, method, pathname) {
  let pathMatched = false
  for (const [routeMethod, pattern, handler] of routes) {
    const params = matchPattern(pattern, pathname)
    if (!params) continue
    pathMatched = true
    if (routeMethod === method) return { handler, params }
  }
  return pathMatched ? { methodNotAllowed: true } : null
}

function matchPattern(pattern, pathname) {
  const a = pattern.split('/')
  const b = pathname.replace(/\/+$/, '').split('/')
  if (a.length !== b.length) return null
  const params = {}
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i])
    else if (a[i] !== b[i]) return null
  }
  return params
}
