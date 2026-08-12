const storage = (() => {
  const memory = {}
  const fallback = {
    getItem: key => memory[key] || null,
    setItem: (key, value) => {
      memory[key] = String(value)
    }
  }

  try {
    const testKey = 'mzStorageTest'
    window.localStorage.setItem(testKey, '1')
    window.localStorage.removeItem(testKey)
    return window.localStorage
  } catch (error) {
    return fallback
  }
})()

const state = {
  loggedIn: storage.getItem('mzPhoneLoginV3') === '1',
  memberPhone: '',
  memberRecords: [],
  settings: {
    ratio: 0.2,
    maxPointsRate: 0.8,
    maxParticipants: 4,
    maxAutoSwitch: 4,
    overflowCarry: true,
    poolScope: 'store',
    pools: [
      { id: 'entry', name: '0-150', min: 0, max: 150, ratio: 0.2, maxPointsRate: 0.8, maxParticipants: 4, maxAutoSwitch: 4, overflowCarry: true },
      { id: 'standard', name: '150.01-2000', min: 150.01, max: 2000, ratio: 0.2, maxPointsRate: 0.8, maxParticipants: 4, maxAutoSwitch: 4, overflowCarry: true }
    ]
  },
  customers: [
    { id: 1, name: '张三', phone: '138****0001', avatar: '张' },
    { id: 2, name: '会员', phone: '138****0002', avatar: '会' },
    { id: 3, name: '王五', phone: '138****0003', avatar: '王' },
    { id: 4, name: '赵六', phone: '138****0004', avatar: '赵' },
    { id: 5, name: '钱七', phone: '138****0005', avatar: '钱' }
  ],
  memberPoints: {
    1: 0,
    2: 0,
    3: 0,
    4: 0,
    5: 0
  },
  currentUserId: 2,
  storeId: 'm-style-main',
  activeBaseIndex: 0,
  activeRound: 1,
  roundLocked: false,
  baseDynamicPoints: 0,
  carryPoints: 0,
  autoSwitchCount: 0,
  orders: [
    { id: 'O20260521001', customerId: 2, customerName: '会员', amount: 200, points: 40, time: '2026-05-21 15:18', status: 'confirmed', statusLabel: '已确认入账', poolId: 'standard', storeId: 'm-style-main', poolScope: 'store' },
    { id: 'O20260521002', customerId: 3, customerName: '王五', amount: 120, points: 24, time: '2026-05-21 15:26', status: 'confirmed', statusLabel: '已确认入账', poolId: 'entry', storeId: 'm-style-main', poolScope: 'store' }
  ],
  products: [
    { id: 'luckin', brand: '瑞幸咖啡', name: '瑞幸咖啡券', points: 199, imageClass: 'coffee', imageText: 'COFFEE', image: './assets/generated/coupon-coffee-v2.png' },
    { id: 'mixue', brand: '蜜雪冰城', name: '蜜雪冰城饮品券', points: 99, imageClass: 'drink', imageText: 'DRINK', image: './assets/generated/coupon-drink-v2.png' },
    { id: 'mcdonalds', brand: '麦当劳', name: '麦当劳餐饮券', points: 299, imageClass: 'meal', imageText: 'MEAL', image: './assets/generated/coupon-meal-v2.png' },
    { id: 'market', brand: '商超权益', name: '超市购物卡', points: 599, imageClass: 'card', imageText: 'CARD', image: './assets/generated/coupon-card-v2.png' }
  ],
  redemptions: [],
  productCarouselIndex: 0,
  poolRuntime: {
    entry: { activeBaseIndex: 0, activeRound: 1, roundLocked: false, baseDynamicPoints: 0, carryPoints: 0, autoSwitchCount: 0, roundStartedAt: 0 },
    standard: { activeBaseIndex: 0, activeRound: 1, roundLocked: false, baseDynamicPoints: 0, carryPoints: 0, autoSwitchCount: 0, roundStartedAt: 0 }
  }
}

const $ = selector => document.querySelector(selector)
const $$ = selector => Array.from(document.querySelectorAll(selector))
const money = value => Number(value || 0).toFixed(2)
const loginStoreKey = 'mzPhoneLoginV3'
const memberStoreKey = 'mzMemberRecordsV1'
const currentMemberKey = 'mzCurrentMemberIdV1'
const adminConfigKey = 'mzAdminConsoleV1'
const designAssetVersion = 'luxury-coupons-20260524'
const defaultProductImages = {
  luckin: './assets/generated/coupon-coffee-v2.png',
  mixue: './assets/generated/coupon-drink-v2.png',
  mcdonalds: './assets/generated/coupon-meal-v2.png',
  market: './assets/generated/coupon-card-v2.png'
}
const defaultProductHeroImage = './assets/generated/points-gift.webp'
const apiOrigin = location.hostname === 'naibenshe.github.io'
  ? 'https://m-style-points.fengqiu.chatgpt.site'
  : ''
let toastTimer = 0
let modalReturnFocus = null
let remoteFrontendConfig = null
let bridgeSequence = 0

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;')
}

function mobileBridgeRequest(path, options = {}) {
  return new Promise((resolve, reject) => {
    const callback = `mzBridge${Date.now()}_${bridgeSequence += 1}`
    const script = document.createElement('script')
    const timeout = window.setTimeout(() => {
      cleanup()
      reject(new Error('网络连接超时，请重试'))
    }, 15000)
    const cleanup = () => {
      window.clearTimeout(timeout)
      delete window[callback]
      script.remove()
    }
    window[callback] = result => {
      cleanup()
      if (!result.ok) reject(new Error(result.payload?.error || '网络请求失败，请重试'))
      else resolve(result.payload || {})
    }
    const params = new URLSearchParams({
      callback,
      path,
      method: options.method || 'GET'
    })
    if (options.body) params.set('body', options.body)
    script.onerror = () => {
      cleanup()
      reject(new Error('网络连接失败，请重试'))
    }
    script.src = `${apiOrigin}/api/mobile-bridge?${params}`
    document.head.appendChild(script)
  })
}

async function apiRequest(path, options = {}) {
  if (apiOrigin) return mobileBridgeRequest(path, options)
  const response = await fetch(path, {
  const response = await fetch(`${apiOrigin}${path}`, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(options.headers || {})
    }
  })
  let payload = {}
  try {
    payload = await response.json()
  } catch (error) {
    payload = {}
  }
  if (!response.ok) throw new Error(payload.error || '网络请求失败，请重试')
  return payload
}

function apiAssetUrl(value) {
  return apiOrigin && String(value || '').startsWith('/api/') ? `${apiOrigin}${value}` : value
}

function applyServerSettings(settings) {
  if (!settings) return
  const entry = state.settings.pools.find(pool => pool.id === 'entry')
  const standard = state.settings.pools.find(pool => pool.id === 'standard')
  if (!entry || !standard) return
  state.settings.ratio = Number(settings.ratio) / 100
  state.settings.maxPointsRate = Number(settings.maxPointsRate) / 100
  state.settings.maxParticipants = Number(settings.maxParticipants)
  state.settings.maxAutoSwitch = Number(settings.maxAutoSwitch)
  state.settings.overflowCarry = Boolean(settings.overflowCarry)
  entry.min = 0
  entry.max = Number(settings.entryMax)
  standard.min = Math.round((entry.max + 0.01) * 100) / 100
  standard.max = Number(settings.standardMax)
  state.settings.pools.forEach(pool => {
    pool.ratio = state.settings.ratio
    pool.maxPointsRate = state.settings.maxPointsRate
    pool.maxParticipants = state.settings.maxParticipants
    pool.maxAutoSwitch = state.settings.maxAutoSwitch
    pool.overflowCarry = state.settings.overflowCarry
  })
  updatePoolNames()
}

async function refreshRebateSettings() {
  const payload = await apiRequest('/api/rebate-settings')
  applyServerSettings(payload.settings)
}

function applyMemberData(data) {
  if (!data?.member) return
  const member = {
    id: Number(data.member.id),
    name: data.member.name || '会员',
    phone: maskPhone(data.member.phone || state.memberPhone),
    avatar: data.member.avatar || (data.member.name || '会').slice(0, 1)
  }
  const existingIndex = state.customers.findIndex(item => item.id === member.id)
  if (existingIndex >= 0) state.customers[existingIndex] = member
  else state.customers.push(member)
  state.currentUserId = member.id
  state.memberPhone = data.member.phone || state.memberPhone
  state.memberPoints[member.id] = Number(data.pointsBalance || 0)
  state.orders = (data.orders || []).map(order => ({
    ...order,
    customerId: member.id,
    customerName: member.name,
    phone: member.phone,
    poolScope: order.poolScope || 'store',
    status: order.status || 'pending'
  }))
  state.redemptions = (data.redemptions || []).map(record => ({
    ...record,
    productName: record.productName || record.item,
    time: record.time,
    status: record.status
  }))
}

async function refreshMemberData() {
  if (!state.memberPhone) return
  const data = await apiRequest(`/api/member-data?phone=${encodeURIComponent(state.memberPhone)}`)
  applyMemberData(data)
  render()
}

function adminStoreScope(adminState) {
  const storeId = adminState.currentStoreId || state.storeId
  const store = Array.isArray(adminState.stores)
    ? adminState.stores.find(item => item.id === storeId)
    : null
  return store?.mode === 'chain' ? 'chain' : 'store'
}

function adminRuntimeKey(adminState, scope = adminStoreScope(adminState)) {
  return scope === 'chain' ? 'chain' : `store:${adminState.currentStoreId || state.storeId}`
}

function memberCode(id) {
  return `M${String(id).padStart(4, '0')}`
}

function getAdminPoolRuntime(adminState, scope = adminStoreScope(adminState)) {
  adminState.poolRuntimes ||= {}
  const key = adminRuntimeKey(adminState, scope)
  if (!adminState.poolRuntimes[key]) {
    adminState.poolRuntimes[key] = {
      entry: normalizeRuntime(adminState.poolRuntime?.entry || state.poolRuntime.entry),
      standard: normalizeRuntime(adminState.poolRuntime?.standard || state.poolRuntime.standard)
    }
  }
  return adminState.poolRuntimes[key]
}

function maskPhone(phone) {
  return phone.replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2')
}

function loadMemberRecords() {
  try {
    state.memberRecords = JSON.parse(storage.getItem(memberStoreKey) || '[]')
  } catch (error) {
    state.memberRecords = []
  }

  state.memberRecords.forEach(record => {
    if (!state.customers.some(customer => customer.id === record.id)) {
      state.customers.push({
        id: record.id,
        name: record.name,
        phone: maskPhone(record.phone),
        avatar: record.avatar
      })
    }
  })

  const savedId = Number(storage.getItem(currentMemberKey))
  if (state.loggedIn && savedId && state.customers.some(customer => customer.id === savedId)) {
    state.currentUserId = savedId
  }
  const savedMember = state.memberRecords.find(record => record.id === state.currentUserId)
  state.memberPhone = savedMember?.phone || ''
}

function saveMemberRecords() {
  storage.setItem(memberStoreKey, JSON.stringify(state.memberRecords))
}

function currentPoints() {
  return Number(state.memberPoints[state.currentUserId] || 0)
}

function formatPoints(points) {
  return Number(points || 0).toLocaleString('zh-CN')
}

function normalizeRuntime(runtime = {}) {
  return {
    activeBaseIndex: 0,
    activeRound: 1,
    roundLocked: false,
    baseDynamicPoints: 0,
    carryPoints: 0,
    autoSwitchCount: 0,
    roundStartedAt: 0,
    ...runtime
  }
}

function syncCustomersFromAdmin(adminState) {
  if (!Array.isArray(adminState.customers)) return
  adminState.customers.forEach(customer => {
    if (!state.customers.some(item => item.id === customer.id)) {
      state.customers.push({
        id: customer.id,
        name: customer.name,
        phone: customer.phone,
        avatar: customer.avatar || customer.name.slice(0, 1)
      })
    }
  })
}

function syncRuntimeFromAdmin(adminState) {
  const poolRuntime = adminState.poolRuntimes?.[adminRuntimeKey(adminState)] || adminState.poolRuntime
  if (!poolRuntime) return
  state.poolRuntime = {
    ...state.poolRuntime,
    entry: normalizeRuntime(poolRuntime.entry),
    standard: normalizeRuntime(poolRuntime.standard)
  }
}

function syncProductsFromAdmin(adminState, shouldUseNewAssets) {
  if (!Array.isArray(adminState.products)) return
  state.products = adminState.products.map(product => {
    const existing = state.products.find(item => item.id === product.id) || {}
    const fallbackImage = defaultProductImages[product.id] || existing.image || ''
    const useDefaultImage = shouldUseNewAssets && Boolean(defaultProductImages[product.id])
    return {
      id: product.id,
      brand: product.brand || product.name || existing.brand || '门店权益',
      name: product.name || existing.name || '积分权益券',
      points: Number(product.points || existing.points || 1),
      imageClass: existing.imageClass || 'card',
      imageText: product.tag || existing.imageText || 'COUPON',
      image: useDefaultImage ? defaultProductImages[product.id] : (apiAssetUrl(product.image) || fallbackImage)
    }
  })
}

function loadAdminConfig() {
  try {
    const localAdminState = JSON.parse(storage.getItem(adminConfigKey) || '{}')
    const frontendState = remoteFrontendConfig || localAdminState
    const shouldUseNewAssets = !remoteFrontendConfig && localAdminState.designAssetVersion !== designAssetVersion
    syncCustomersFromAdmin(localAdminState)
    syncRuntimeFromAdmin(localAdminState)
    syncProductsFromAdmin(frontendState, shouldUseNewAssets)
    state.frontend = {
      homeHeroImage: apiAssetUrl(frontendState.frontend?.homeHeroImage) || '',
      productIntro: frontendState.frontend?.productIntro || '积分可兑换的精选权益。',
      pointsTitle: frontendState.frontend?.pointsTitle || '我的积分',
      productHeroImage: shouldUseNewAssets
        ? defaultProductHeroImage
        : (frontendState.frontend?.productHeroImage || defaultProductHeroImage)
    }
  } catch (error) {
    state.frontend = {
      homeHeroImage: '',
      productIntro: '积分可兑换的精选权益。',
      pointsTitle: '我的积分',
      productHeroImage: defaultProductHeroImage
    }
  }
}

async function refreshFrontendConfig() {
  try {
    const payload = await apiRequest('/api/frontend-config')
    if (!payload.config) return
    remoteFrontendConfig = payload.config
    render()
  } catch (error) {
    console.error(error)
  }
}

function enterApp() {
  $('#phoneFrame').classList.remove('login-mode')
  $$('.view').forEach(view => view.classList.remove('active'))
  $('#view-home').classList.add('active')
  $$('.tab').forEach(tab => {
    const active = tab.dataset.tab === 'home'
    tab.classList.toggle('active', active)
    if (active) tab.setAttribute('aria-current', 'page')
    else tab.removeAttribute('aria-current')
  })
  render()
}

function showLogin() {
  $('#phoneFrame').classList.add('login-mode')
  $$('.view').forEach(view => view.classList.remove('active'))
  $('#view-login').classList.add('active')
}

async function finishLogin(phone) {
  try {
    const [data] = await Promise.all([
      apiRequest('/api/members/resolve', {
        method: 'POST',
        body: JSON.stringify({ phone })
      }),
      refreshRebateSettings()
    ])
    applyMemberData(data)
    state.loggedIn = true
    storage.setItem(loginStoreKey, '1')
    storage.setItem(currentMemberKey, String(state.currentUserId))
    state.memberRecords = [{
      id: state.currentUserId,
      phone: state.memberPhone,
      name: data.member.name,
      avatar: data.member.avatar || data.member.name.slice(0, 1)
    }]
    saveMemberRecords()
    showToast(`已登录 ${memberCode(state.currentUserId)}`)
    enterApp()
  } catch (error) {
    showToast(error.message)
  }
}

async function loginWithPhone() {
  const phone = $('#phoneInput').value.trim()
  if (!/^1\d{10}$/.test(phone)) {
    showToast('请输入正确手机号')
    return
  }
  await finishLogin(phone)
}

function currentBase() {
  return state.customers[state.activeBaseIndex]
}

function formatPoolValue(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function updatePoolNames() {
  state.settings.pools.forEach(pool => {
    pool.name = `${formatPoolValue(pool.min)}-${formatPoolValue(pool.max)}`
  })
}

function syncPoolSetting(key, value) {
  state.settings[key] = value
  state.settings.pools.forEach(pool => {
    pool[key] = value
  })
}

function updatePoolRanges(entryMaxValue, standardMaxValue) {
  const entry = state.settings.pools.find(pool => pool.id === 'entry')
  const standard = state.settings.pools.find(pool => pool.id === 'standard')
  if (!entry || !standard) return

  const entryMax = Math.max(0, Number(entryMaxValue || entry.max))
  const standardMax = Math.max(entryMax + 0.01, Number(standardMaxValue || standard.max))
  entry.min = 0
  entry.max = Math.round(entryMax * 100) / 100
  standard.min = Math.round((entry.max + 0.01) * 100) / 100
  standard.max = Math.round(standardMax * 100) / 100
  updatePoolNames()
}

function followers(poolId = 'standard') {
  const runtime = state.poolRuntime[poolId] || state.poolRuntime.standard
  const pool = state.settings.pools.find(item => item.id === poolId) || state.settings.pools[1]
  const customerOrder = Array.isArray(runtime.customerOrder) ? runtime.customerOrder : []
  const poolCustomers = customerOrder.length
    ? customerOrder.map(id => state.customers.find(customer => customer.id === id)).filter(Boolean)
    : state.customers
  const baseId = state.customers[runtime.activeBaseIndex]?.id
  return poolCustomers
    .filter(customer => customer.id !== baseId)
    .slice(0, pool.maxParticipants)
}

function orderTimestamp(order) {
  if (Number(order.createdAt)) return Number(order.createdAt)
  return new Date(String(order.time || '').replace(' ', 'T')).getTime() || 0
}

function recalculatePool(poolId) {
  const pool = state.settings.pools.find(item => item.id === poolId) || state.settings.pools[1]
  const runtime = state.poolRuntime[pool.id]
  const followerIds = followers(pool.id).map(customer => customer.id)
  const baseId = state.customers[runtime.activeBaseIndex]?.id
  const scopedOrders = state.orders.filter(order => {
    if (order.status && !['confirmed', '已确认入账'].includes(order.status)) return false
    if (order.poolId !== pool.id || order.poolScope !== state.settings.poolScope) return false
    return state.settings.poolScope === 'chain' || order.storeId === state.storeId
  })
  const baseOrders = scopedOrders
    .filter(order => order.customerId === baseId && (!runtime.roundStartedAt || orderTimestamp(order) <= runtime.roundStartedAt))
    .sort((a, b) => orderTimestamp(b) - orderTimestamp(a))
  const baseOrder = baseOrders[0] || scopedOrders
    .filter(order => order.customerId === baseId)
    .sort((a, b) => orderTimestamp(b) - orderTimestamp(a))[0]
  const seenFollowers = new Set()
  const followerOrders = scopedOrders
    .filter(order => followerIds.includes(order.customerId) && orderTimestamp(order) >= Number(runtime.roundStartedAt || 0))
    .sort((a, b) => orderTimestamp(a) - orderTimestamp(b))
    .filter(order => {
      if (seenFollowers.has(order.customerId)) return false
      seenFollowers.add(order.customerId)
      return true
    })
    .slice(0, pool.maxParticipants)
  const totalConsumption = followerOrders.reduce((sum, order) => sum + Number(order.amount || 0), 0)
  const rawPoints = totalConsumption * pool.ratio + runtime.carryPoints
  const maxPoints = Number(baseOrder?.amount || 0) * pool.maxPointsRate

  runtime.baseDynamicPoints = Math.round((maxPoints ? Math.min(rawPoints, maxPoints) : 0) * 100) / 100
  runtime.roundLocked = followerOrders.length >= pool.maxParticipants || (maxPoints > 0 && rawPoints >= maxPoints)

  return { pool, runtime, rawPoints, maxPoints, followerOrders, totalConsumption, baseOrder }
}

function recalculateRound() {
  const standard = recalculatePool('standard')
  recalculatePool('entry')
  state.activeBaseIndex = standard.runtime.activeBaseIndex
  state.activeRound = standard.runtime.activeRound
  state.roundLocked = standard.runtime.roundLocked
  state.baseDynamicPoints = standard.runtime.baseDynamicPoints
  state.carryPoints = standard.runtime.carryPoints
  state.autoSwitchCount = standard.runtime.autoSwitchCount

  return standard
}

function showToast(text) {
  const toast = $('#toast')
  window.clearTimeout(toastTimer)
  toast.textContent = text
  toast.classList.add('show')
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), 1600)
}

function openModal(title, body) {
  window.clearTimeout(toastTimer)
  $('#toast').classList.remove('show')
  modalReturnFocus = document.activeElement
  $('#modalTitle').textContent = title
  $('#modalBody').innerHTML = body
  $('#modal').classList.add('show')
  $('#modal').setAttribute('aria-hidden', 'false')
  window.requestAnimationFrame(() => $('#modalClose').focus())
}

function closeModal() {
  $('#modal').classList.remove('show')
  $('#modal').setAttribute('aria-hidden', 'true')
  if (modalReturnFocus instanceof HTMLElement) modalReturnFocus.focus()
  modalReturnFocus = null
}

async function redeemProduct(productId) {
  const product = state.products.find(item => item.id === productId)
  if (!product) return
  const balance = currentPoints()
  if (balance < product.points) {
    openModal('积分不足', `
      <p>当前可用积分 ${formatPoints(balance)}，购买 ${escapeHtml(product.name)} 需要 ${formatPoints(product.points)} 积分。</p>
      <button class="modal-btn" type="button" data-action="close-modal">知道了</button>
    `)
    return
  }

  try {
    const result = await apiRequest('/api/redemptions', {
      method: 'POST',
      body: JSON.stringify({
        phone: state.memberPhone,
        productId: product.id,
        productName: product.name,
        points: product.points,
        requestId: `product-${product.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      })
    })
    applyMemberData({
      member: result.member,
      pointsBalance: result.pointsBalance,
      orders: result.orders || state.orders,
      redemptions: result.redemptions || [result.redemption, ...state.redemptions]
    })
    openModal('兑换码', `
      <div class="code-box">${escapeHtml(result.redemption.code)}</div>
      <p>请到线下门店出示此兑换码，可兑换对应商品、服务或门店权益。剩余 ${formatPoints(result.pointsBalance)} 积分。</p>
      <button class="modal-btn" type="button" data-action="close-modal">知道了</button>
    `)
    render()
  } catch (error) {
    showToast(error.message)
  }
}

async function redeemPoints() {
  const points = currentPoints()
  if (points <= 0) {
    openModal('暂无可兑换积分', '<p>完成消费获得积分后，再来生成线下兑换码。</p><button class="modal-btn" type="button" data-action="close-modal">知道了</button>')
    return
  }
  try {
    const result = await apiRequest('/api/redemptions', {
      method: 'POST',
      body: JSON.stringify({
        phone: state.memberPhone,
        productId: 'points-balance',
        productName: '会员积分兑换',
        redeemAll: true,
        requestId: `balance-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      })
    })
    applyMemberData({
      member: result.member,
      pointsBalance: result.pointsBalance,
      orders: result.orders || state.orders,
      redemptions: result.redemptions || [result.redemption, ...state.redemptions]
    })
    openModal('兑换码', `
      <div class="code-box">${escapeHtml(result.redemption.code)}</div>
      <p>已冻结 ${formatPoints(result.redemption.points)} 积分。请到线下门店出示此兑换码，工作人员可按门店规则核销。</p>
      <button class="modal-btn" type="button" data-action="close-modal">知道了</button>
    `)
    render()
  } catch (error) {
    showToast(error.message)
  }
}

async function buyProduct(productId) {
  await redeemProduct(productId)
}

function productVisual(product) {
  if (product.image) return `<img class="coupon-art" src="${escapeHtml(product.image)}" alt="${escapeHtml(product.name)}" />`
  return `
    <div class="coupon-copy">
      <span>${escapeHtml(product.imageText)}</span>
      <strong>权益券</strong>
    </div>
    <div class="coupon-mark">${escapeHtml(product.name.slice(0, 2))}</div>
  `
}

function showProductDetail(productId) {
  const product = state.products.find(item => item.id === productId)
  if (!product) return
  openModal(product.name, `
    <div class="product-detail">
      <div class="product-img coupon ${product.imageClass}${product.image ? ' custom' : ''}">
        ${productVisual(product)}
      </div>
      <div class="product-detail-row">
        <span>所需积分</span>
        <strong>${formatPoints(product.points)}积分</strong>
      </div>
      <p>确认后将扣除积分，并生成线下使用的兑换码。</p>
      <button class="modal-btn" type="button" data-confirm-buy="${escapeHtml(product.id)}">确认兑换</button>
    </div>
  `)
}

function openAction(action) {
  if (action === 'points-redeem') {
    redeemPoints()
    return
  }
  const records = state.redemptions.length
    ? state.redemptions.map(item => `<div class="modal-line"><b>${escapeHtml(item.productName)}</b><span>${escapeHtml(item.code)}</span></div>`).join('')
    : '<p>暂无兑换记录。</p>'
  const myOrders = state.orders.filter(order => order.customerId === state.currentUserId)
  const orderRows = myOrders.map(order => `<div class="modal-line"><b>${escapeHtml(order.productName || order.id)}</b><span>${escapeHtml(order.statusLabel || order.status)} · ${escapeHtml(order.time)}</span></div>`).join('') || '<p>暂无订单。</p>'
  const purchaseSpend = myOrders
    .filter(order => order.productName)
    .reduce((sum, order) => sum + Number(order.points || 0), 0)
  const map = {
    'edit-profile': ['编辑资料', '<p>这里后续接入头像、手机号、昵称资料编辑。</p>'],
    benefits: ['会员权益', '<p>尊享会员可查看专属折扣、积分兑换、门店服务权益。</p>'],
    'my-points': ['我的积分', `<div class="code-box">${formatPoints(currentPoints())}</div><p>当前可用积分。</p>`],
    'points-detail': ['积分明细', `<div class="modal-line"><b>可用积分</b><span>${formatPoints(currentPoints())}</span></div><div class="modal-line"><b>商品购买消耗</b><span>${purchaseSpend ? `-${formatPoints(purchaseSpend)}` : '暂无'}</span></div>`],
    'redeem-records': ['兑换记录', records],
    coupons: ['优惠券', '<p>暂无可用优惠券。</p>'],
    'orders-pending': ['待确认', myOrders.filter(order => order.status === 'pending').map(order => `<div class="modal-line"><b>${escapeHtml(order.id)}</b><span>¥${money(order.amount)} · 待确认</span></div>`).join('') || '<p>暂无待确认消费。</p>'],
    'orders-unused': ['待使用', orderRows],
    'orders-done': ['已完成', orderRows],
    'orders-cancelled': ['已取消', '<p>暂无已取消订单。</p>'],
    services: ['我的服务', '<p>可查看预约、造型服务和门店权益。</p>'],
    favorites: ['我的收藏', '<p>暂无收藏内容。</p>'],
    reviews: ['我的评价', '<p>暂无评价记录。</p>'],
    invite: ['邀请有礼', '<p>邀请好友到店体验，后续可接入门店活动奖励。</p>'],
    address: ['地址管理', '<p>可添加或维护收货地址。</p>'],
    help: ['帮助中心', '<p>如需帮助，请联系门店工作人员。</p>'],
    contact: ['联系客服', '<p>门店客服时间：09:00 - 21:00。</p>'],
    settings: ['设置', '<p>通知、隐私和账号设置后续在这里维护。</p>']
  }
  const content = map[action]
  if (content) openModal(content[0], content[1])
}

async function switchTab(tabName) {
  if (!state.loggedIn) {
    showLogin()
    return
  }
  $$('.view').forEach(view => view.classList.remove('active'))
  $(`#view-${tabName}`).classList.add('active')
  $$('.tab').forEach(tab => {
    const active = tab.dataset.tab === tabName
    tab.classList.toggle('active', active)
    if (active) tab.setAttribute('aria-current', 'page')
    else tab.removeAttribute('aria-current')
  })
  try {
    await Promise.all([refreshMemberData(), refreshRebateSettings()])
  } catch (error) {
    showToast(error.message)
  }
  render()
}

async function createOrder() {
  const input = $('#authorizationCodeInput')
  const code = input.value.trim()
  if (!/^\d{4}$/.test(code)) {
    showToast('请输入 4 位数字入账码')
    return
  }
  try {
    const result = await apiRequest('/api/consumption-submissions', {
      method: 'POST',
      body: JSON.stringify({
        phone: state.memberPhone,
        code
      })
    })
    input.value = ''
    await refreshMemberData()
    closeModal()
    render()
    showToast(`¥${money(result.submission.amount)} 已提交，等待后台确认`)
  } catch (error) {
    showToast(error.message)
  }
}

function autoSwitch() {
  const round = recalculatePool('standard')
  const { pool, runtime } = round
  if (runtime.autoSwitchCount >= pool.maxAutoSwitch) {
    showToast('本轮自动轮换次数已达上限')
    return
  }

  const overflow = round.maxPoints > 0 ? Math.max(0, round.rawPoints - round.maxPoints) : 0
  runtime.carryPoints = pool.overflowCarry ? Math.round(overflow * 100) / 100 : 0
  runtime.activeBaseIndex = (runtime.activeBaseIndex + 1) % state.customers.length
  runtime.activeRound += 1
  runtime.autoSwitchCount += 1
  runtime.roundStartedAt = Date.now()
  runtime.roundLocked = false
  recalculateRound()
  render()
  showToast('已切换下一位基准客户')
}

function promoteBase(id) {
  const index = state.customers.findIndex(customer => customer.id === id)
  if (index < 0) return
  const runtime = state.poolRuntime.standard
  runtime.activeBaseIndex = index
  runtime.activeRound += 1
  runtime.autoSwitchCount = 0
  runtime.carryPoints = 0
  runtime.roundStartedAt = Date.now()
  recalculateRound()
  render()
  showToast('已调整基准客户')
}

function renderOrders() {
  loadAdminConfig()
  $('#productList').innerHTML = state.products.map(product => `
    <article class="product-card">
      <div class="product-hero-img ${escapeHtml(product.imageClass)}${product.image ? ' custom' : ''}" data-product-detail="${escapeHtml(product.id)}" role="button" tabindex="0" aria-label="查看${escapeHtml(product.name)}详情">
        ${productVisual(product)}
      </div>
      <div class="product-card-body">
        <span>${escapeHtml(product.brand || '门店权益')}</span>
        <h2 data-product-detail="${escapeHtml(product.id)}" role="button" tabindex="0">${escapeHtml(product.name)}</h2>
        <strong>${formatPoints(product.points)}积分</strong>
      </div>
    </article>
  `).join('')
  $$('[data-product-detail]').forEach(node => {
    node.onclick = () => showProductDetail(node.dataset.productDetail)
    node.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') showProductDetail(node.dataset.productDetail)
    }
  })
}

function renderHomeDecor() {
  loadAdminConfig()
  const hero = $('.hero')
  if (!hero) return
  if (state.frontend.homeHeroImage) {
    hero.style.backgroundImage = `url("${state.frontend.homeHeroImage}")`
    hero.classList.add('has-image')
  } else {
    hero.style.backgroundImage = ''
    hero.classList.remove('has-image')
  }
}

function renderProfile() {
  const user = state.customers.find(customer => customer.id === state.currentUserId)
  const myOrders = state.orders.filter(order => order.customerId === state.currentUserId)
  $('#userAvatar').textContent = user.avatar
  $('#userName').textContent = user.name
  $('#userPhone').textContent = user.phone
  $('#profilePoints').textContent = formatPoints(currentPoints())
  $('#recentOrders').innerHTML = myOrders.slice(0, 3).map(order => `
    <div class="mini-order row">
      <div><b>${escapeHtml(order.productName || order.id)}</b><br /><span>${escapeHtml(order.time)}</span></div>
      <strong>${order.productName ? `${order.points}分` : `¥${money(order.amount)}`}</strong>
    </div>
  `).join('') || '<p class="hint">暂无最近订单</p>'
}

function render() {
  recalculateRound()
  renderHomeDecor()
  renderOrders()
  renderProfile()
}

$$('.tab, .text-btn').forEach(button => {
  button.addEventListener('click', () => switchTab(button.dataset.tab))
})

document.addEventListener('click', event => {
  const actionNode = event.target.closest('[data-action]')
  if (actionNode) {
    const action = actionNode.dataset.action
    if (action === 'close-modal') closeModal()
    else openAction(action)
  }
  const buyNode = event.target.closest('[data-confirm-buy]')
  if (buyNode) buyProduct(buyNode.dataset.confirmBuy)
})

$('#payBtn').addEventListener('click', createOrder)
$('#phoneLoginBtn').addEventListener('click', loginWithPhone)
$('#modalClose').addEventListener('click', closeModal)
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('#modal').classList.contains('show')) closeModal()
})
if ($('#ratioInput')) $('#ratioInput').addEventListener('input', event => {
  syncPoolSetting('ratio', Number(event.target.value) / 100)
  render()
})
if ($('#maxPointsInput')) $('#maxPointsInput').addEventListener('input', event => {
  syncPoolSetting('maxPointsRate', Math.max(1, Number(event.target.value || 80)) / 100)
  render()
})
if ($('#participantsInput')) $('#participantsInput').addEventListener('input', event => {
  syncPoolSetting('maxParticipants', Math.max(1, Number(event.target.value || 4)))
  render()
})
if ($('#switchLimitInput')) $('#switchLimitInput').addEventListener('input', event => {
  syncPoolSetting('maxAutoSwitch', Math.max(1, Number(event.target.value || 4)))
  render()
})
if ($('#overflowInput')) $('#overflowInput').addEventListener('change', event => {
  syncPoolSetting('overflowCarry', event.target.checked)
  render()
})
if ($('#entryMaxInput')) $('#entryMaxInput').addEventListener('input', event => {
  updatePoolRanges(event.target.value, $('#standardMaxInput').value)
  render()
})
if ($('#standardMaxInput')) $('#standardMaxInput').addEventListener('input', event => {
  updatePoolRanges($('#entryMaxInput').value, event.target.value)
  render()
})

loadMemberRecords()
refreshFrontendConfig()

async function restoreSession() {
  if (!state.loggedIn || !state.memberPhone) {
    showLogin()
    return
  }
  try {
    await refreshMemberData()
    enterApp()
  } catch (error) {
    state.loggedIn = false
    storage.setItem(loginStoreKey, '0')
    showLogin()
    showToast('会员数据加载失败，请重新登录')
  }
}

restoreSession()
