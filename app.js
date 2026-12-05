const storage = (() => {
  const memory = {}
  const fallback = {
    getItem: key => memory[key] ?? null,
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

const loginStoreKey = 'mzPhoneLoginV3'
const memberStoreKey = 'mzMemberRecordsV1'
const currentMemberKey = 'mzCurrentMemberIdV1'

const defaultProducts = [
  { id: 'luckin', brand: '瑞幸咖啡', name: '瑞幸咖啡券', points: 199, imageClass: 'coffee', imageText: 'COFFEE', image: './assets/generated/coupon-coffee-v2.png' },
  { id: 'mixue', brand: '蜜雪冰城', name: '蜜雪冰城饮品券', points: 99, imageClass: 'drink', imageText: 'DRINK', image: './assets/generated/coupon-drink-v2.png' },
  { id: 'mcdonalds', brand: '麦当劳', name: '麦当劳餐饮券', points: 299, imageClass: 'meal', imageText: 'MEAL', image: './assets/generated/coupon-meal-v2.png' },
  { id: 'market', brand: '商超权益', name: '超市购物卡', points: 599, imageClass: 'card', imageText: 'CARD', image: './assets/generated/coupon-card-v2.png' }
]

// 订单 / 兑换记录状态分组（同时兼容英文状态码与中文状态名）
const orderStatusGroups = {
  pending: ['pending', '待确认'],
  done: ['confirmed', 'completed', '已确认入账', '已完成'],
  cancelled: ['cancelled', 'canceled', 'rejected', '已取消', '已拒绝']
}
const statusLabels = {
  pending: '待确认', confirmed: '已确认入账', completed: '已完成',
  cancelled: '已取消', canceled: '已取消', rejected: '已拒绝',
  unused: '待使用', used: '已使用', redeemed: '已核销', verified: '已核销', expired: '已过期'
}
const statusText = item => item.statusLabel || statusLabels[item.status] || item.status || ''
const redemptionUsedStatuses = ['used', 'redeemed', 'verified', 'completed', '已使用', '已核销', '已完成']
const redemptionCancelledStatuses = ['cancelled', 'canceled', 'expired', '已取消', '已过期']

const state = {
  loggedIn: storage.getItem(loginStoreKey) === '1',
  member: null,
  pointsBalance: 0,
  orders: [],
  redemptions: [],
  products: defaultProducts.map(product => ({ ...product })),
  homeHeroImage: ''
}

const $ = selector => document.querySelector(selector)
const $$ = selector => Array.from(document.querySelectorAll(selector))
const money = value => Number(value || 0).toFixed(2)
const apiOrigin = location.hostname === 'naibenshe.github.io'
  ? 'https://m-style-points.fengqiu.chatgpt.site'
  : ''
let toastTimer = 0
let modalReturnFocus = null
let bridgeSequence = 0
const busyTasks = new Set()

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;')
}

// 防止重复提交：同一 key 的任务未结束前忽略后续点击，并禁用触发按钮
async function runOnce(key, button, task) {
  if (busyTasks.has(key)) return
  busyTasks.add(key)
  if (button) button.disabled = true
  try {
    await task()
  } finally {
    busyTasks.delete(key)
    if (button) button.disabled = false
  }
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

function maskPhone(phone) {
  return String(phone || '').replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2')
}

function memberCode(id) {
  return `M${String(id).padStart(4, '0')}`
}

function formatPoints(points) {
  return Number(points || 0).toLocaleString('zh-CN')
}

function applyMemberData(data, fallbackPhone = '') {
  if (!data?.member) return
  const name = data.member.name || '会员'
  state.member = {
    id: Number(data.member.id),
    name,
    phone: data.member.phone || fallbackPhone || state.member?.phone || '',
    avatar: data.member.avatar || name.slice(0, 1),
    level: data.member.level || ''
  }
  state.pointsBalance = Number(data.pointsBalance || 0)
  if (Array.isArray(data.orders)) {
    state.orders = data.orders.map(order => ({ ...order, status: order.status || 'pending' }))
  }
  if (Array.isArray(data.redemptions)) {
    state.redemptions = data.redemptions.map(record => ({
      ...record,
      productName: record.productName || record.item
    }))
  }
}

async function refreshMemberData() {
  if (!state.member?.phone) return
  const data = await apiRequest(`/api/member-data?phone=${encodeURIComponent(state.member.phone)}`)
  applyMemberData(data)
  render()
}

function saveSession() {
  storage.setItem(loginStoreKey, '1')
  storage.setItem(currentMemberKey, String(state.member.id))
  storage.setItem(memberStoreKey, JSON.stringify([{
    id: state.member.id,
    phone: state.member.phone,
    name: state.member.name,
    avatar: state.member.avatar
  }]))
}

function loadSavedPhone() {
  try {
    const records = JSON.parse(storage.getItem(memberStoreKey) || '[]')
    const savedId = Number(storage.getItem(currentMemberKey))
    const record = records.find(item => item.id === savedId) || records[0]
    return record?.phone || ''
  } catch (error) {
    return ''
  }
}

function applyFrontendConfig(config) {
  if (!config) return
  if (Array.isArray(config.products) && config.products.length) {
    state.products = config.products.map(product => {
      const existing = defaultProducts.find(item => item.id === product.id) || {}
      return {
        id: product.id,
        brand: product.brand || product.name || existing.brand || '门店权益',
        name: product.name || existing.name || '积分权益券',
        points: Number(product.points || existing.points || 1),
        imageClass: existing.imageClass || 'card',
        imageText: product.tag || existing.imageText || 'COUPON',
        image: apiAssetUrl(product.image) || existing.image || ''
      }
    })
  }
  state.homeHeroImage = apiAssetUrl(config.frontend?.homeHeroImage) || ''
}

async function refreshFrontendConfig() {
  try {
    const payload = await apiRequest('/api/frontend-config')
    applyFrontendConfig(payload.config)
    render()
  } catch (error) {
    console.error(error)
  }
}

function activateTab(tabName) {
  $$('.view').forEach(view => view.classList.remove('active'))
  $(`#view-${tabName}`).classList.add('active')
  $$('.tab').forEach(tab => {
    const active = tab.dataset.tab === tabName
    tab.classList.toggle('active', active)
    if (active) tab.setAttribute('aria-current', 'page')
    else tab.removeAttribute('aria-current')
  })
}

function enterApp() {
  $('#phoneFrame').classList.remove('login-mode')
  activateTab('home')
  render()
}

function showLogin() {
  $('#phoneFrame').classList.add('login-mode')
  $$('.view').forEach(view => view.classList.remove('active'))
  $('#view-login').classList.add('active')
}

async function loginWithPhone() {
  const phone = $('#phoneInput').value.trim()
  if (!/^1\d{10}$/.test(phone)) {
    showToast('请输入正确手机号')
    return
  }
  try {
    const data = await apiRequest('/api/members/resolve', {
      method: 'POST',
      body: JSON.stringify({ phone })
    })
    if (!data?.member) throw new Error('未找到会员信息，请联系门店')
    applyMemberData(data, phone)
    state.loggedIn = true
    saveSession()
    showToast(`已登录 ${memberCode(state.member.id)}`)
    enterApp()
  } catch (error) {
    showToast(error.message)
  }
}

function showToast(text) {
  const toast = $('#toast')
  window.clearTimeout(toastTimer)
  toast.textContent = text
  toast.classList.add('show')
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), 2400)
}

function openModal(title, body) {
  window.clearTimeout(toastTimer)
  $('#toast').classList.remove('show')
  if (!$('#modal').classList.contains('show')) modalReturnFocus = document.activeElement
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

const closeButton = '<button class="modal-btn" type="button" data-action="close-modal">知道了</button>'

function requestId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function applyRedemptionResult(result) {
  applyMemberData({
    member: result.member || state.member,
    pointsBalance: result.pointsBalance,
    orders: result.orders,
    redemptions: result.redemptions || [result.redemption, ...state.redemptions]
  })
}

async function redeemProduct(productId) {
  const product = state.products.find(item => item.id === productId)
  if (!product) return
  const balance = state.pointsBalance
  if (balance < product.points) {
    openModal('积分不足', `
      <p>当前可用积分 ${formatPoints(balance)}，兑换 ${escapeHtml(product.name)} 需要 ${formatPoints(product.points)} 积分。</p>
      ${closeButton}
    `)
    return
  }

  try {
    const result = await apiRequest('/api/redemptions', {
      method: 'POST',
      body: JSON.stringify({
        phone: state.member.phone,
        productId: product.id,
        productName: product.name,
        points: product.points,
        requestId: requestId(`product-${product.id}`)
      })
    })
    applyRedemptionResult(result)
    openModal('兑换码', `
      <div class="code-box">${escapeHtml(result.redemption.code)}</div>
      <p>请到线下门店出示此兑换码，可兑换对应商品、服务或门店权益。剩余 ${formatPoints(result.pointsBalance)} 积分。</p>
      ${closeButton}
    `)
    render()
  } catch (error) {
    showToast(error.message)
  }
}

function confirmRedeemAll() {
  const points = state.pointsBalance
  if (points <= 0) {
    openModal('暂无可兑换积分', `<p>完成消费获得积分后，再来生成线下兑换码。</p>${closeButton}`)
    return
  }
  openModal('确认兑换全部积分', `
    <p>将冻结当前全部 <b>${formatPoints(points)}</b> 积分并生成线下兑换码，到店由工作人员按门店规则核销。</p>
    <button class="modal-btn" type="button" data-action="confirm-redeem-all">确认兑换</button>
  `)
}

async function redeemAllPoints() {
  try {
    const result = await apiRequest('/api/redemptions', {
      method: 'POST',
      body: JSON.stringify({
        phone: state.member.phone,
        productId: 'points-balance',
        productName: '会员积分兑换',
        redeemAll: true,
        requestId: requestId('balance')
      })
    })
    applyRedemptionResult(result)
    openModal('兑换码', `
      <div class="code-box">${escapeHtml(result.redemption.code)}</div>
      <p>已冻结 ${formatPoints(result.redemption.points)} 积分。请到线下门店出示此兑换码，工作人员可按门店规则核销。</p>
      ${closeButton}
    `)
    render()
  } catch (error) {
    showToast(error.message)
  }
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
      <div class="product-img coupon ${escapeHtml(product.imageClass)}${product.image ? ' custom' : ''}">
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

function orderLine(order) {
  const title = order.productName || order.id
  const detail = order.productName ? `${formatPoints(order.points)}分` : `¥${money(order.amount)}`
  return `<div class="modal-line"><b>${escapeHtml(title)}</b><span>${escapeHtml(detail)} · ${escapeHtml(statusText(order))} · ${escapeHtml(order.time)}</span></div>`
}

function redemptionLine(record) {
  const status = statusText(record)
  return `<div class="modal-line"><b>${escapeHtml(record.productName)}</b><span>${escapeHtml(record.code)}${status ? ` · ${escapeHtml(status)}` : ''}</span></div>`
}

function listOrEmpty(rows, emptyText) {
  return rows.length ? rows.join('') : `<p>${emptyText}</p>`
}

function ordersIn(group) {
  return state.orders.filter(order => orderStatusGroups[group].includes(order.status))
}

function unusedRedemptions() {
  return state.redemptions.filter(record =>
    !redemptionUsedStatuses.includes(record.status) && !redemptionCancelledStatuses.includes(record.status))
}

function openAction(action) {
  if (action === 'points-redeem') {
    confirmRedeemAll()
    return
  }
  const redeemSpend = state.redemptions.reduce((sum, record) => sum + Number(record.points || 0), 0)
  const map = {
    'edit-profile': ['编辑资料', '<p>这里后续接入头像、手机号、昵称资料编辑。</p>'],
    benefits: ['会员权益', '<p>尊享会员可查看专属折扣、积分兑换、门店服务权益。</p>'],
    'points-detail': ['积分明细', `<div class="modal-line"><b>可用积分</b><span>${formatPoints(state.pointsBalance)}</span></div><div class="modal-line"><b>兑换消耗</b><span>${redeemSpend ? `-${formatPoints(redeemSpend)}` : '暂无'}</span></div>`],
    'redeem-records': ['兑换记录', listOrEmpty(state.redemptions.map(redemptionLine), '暂无兑换记录。')],
    coupons: ['我的卡包', listOrEmpty(unusedRedemptions().map(redemptionLine), '暂无可用兑换券。')],
    'orders-pending': ['待确认', listOrEmpty(ordersIn('pending').map(orderLine), '暂无待确认消费。')],
    'orders-unused': ['待使用', listOrEmpty(unusedRedemptions().map(redemptionLine), '暂无待使用的兑换码。')],
    'orders-done': ['已完成', listOrEmpty(ordersIn('done').map(orderLine), '暂无已完成订单。')],
    'orders-cancelled': ['已取消', listOrEmpty(ordersIn('cancelled').map(orderLine), '暂无已取消订单。')],
    services: ['我的服务', '<p>可查看预约、造型服务和门店权益。</p>'],
    favorites: ['我的收藏', '<p>暂无收藏内容。</p>'],
    reviews: ['我的评价', '<p>暂无评价记录。</p>'],
    invite: ['邀请有礼', '<p>邀请好友到店体验，后续可接入门店活动奖励。</p>'],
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
  activateTab(tabName)
  try {
    await refreshMemberData()
  } catch (error) {
    showToast(error.message)
  }
}

async function submitConsumption() {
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
        phone: state.member.phone,
        code
      })
    })
    input.value = ''
    showToast(`¥${money(result.submission?.amount)} 已提交，等待后台确认`)
    await refreshMemberData().catch(error => console.error(error))
  } catch (error) {
    showToast(error.message)
  }
}

function renderProducts() {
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
}

function renderHomeDecor() {
  const hero = $('.hero')
  if (!hero) return
  if (state.homeHeroImage) {
    hero.style.backgroundImage = `url(${JSON.stringify(state.homeHeroImage)})`
    hero.classList.add('has-image')
  } else {
    hero.style.backgroundImage = ''
    hero.classList.remove('has-image')
  }
}

function renderProfile() {
  const member = state.member
  if (!member) return
  $('#userAvatar').textContent = member.avatar
  $('#userName').textContent = member.name
  $('#userPhone').textContent = maskPhone(member.phone)
  $('#memberBadge').textContent = member.level || '会员'
  $('#profilePoints').textContent = formatPoints(state.pointsBalance)
  $('#recentOrders').innerHTML = state.orders.slice(0, 3).map(order => `
    <div class="mini-order row">
      <div><b>${escapeHtml(order.productName || order.id)}</b><br /><span>${escapeHtml(order.time)}</span></div>
      <strong>${order.productName ? `${formatPoints(order.points)}分` : `¥${money(order.amount)}`}</strong>
    </div>
  `).join('') || '<p class="hint">暂无最近订单</p>'
}

function render() {
  renderHomeDecor()
  renderProducts()
  renderProfile()
}

$$('[data-tab]').forEach(button => {
  button.addEventListener('click', () => switchTab(button.dataset.tab))
})

document.addEventListener('click', event => {
  const actionNode = event.target.closest('[data-action]')
  if (actionNode) {
    const action = actionNode.dataset.action
    if (action === 'close-modal') closeModal()
    else if (action === 'confirm-redeem-all') runOnce('redeem', actionNode, redeemAllPoints)
    else openAction(action)
  }
  const buyNode = event.target.closest('[data-confirm-buy]')
  if (buyNode) runOnce('redeem', buyNode, () => redeemProduct(buyNode.dataset.confirmBuy))
  const detailNode = event.target.closest('[data-product-detail]')
  if (detailNode) showProductDetail(detailNode.dataset.productDetail)
})

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('#modal').classList.contains('show')) closeModal()
  const detailNode = event.target.closest?.('[data-product-detail]')
  if (detailNode && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault()
    showProductDetail(detailNode.dataset.productDetail)
  }
})

$('#payBtn').addEventListener('click', event => runOnce('pay', event.currentTarget, submitConsumption))
$('#phoneLoginBtn').addEventListener('click', event => runOnce('login', event.currentTarget, loginWithPhone))
$('#modalClose').addEventListener('click', closeModal)

async function restoreSession() {
  const phone = loadSavedPhone()
  if (!state.loggedIn || !phone) {
    showLogin()
    return
  }
  try {
    const data = await apiRequest(`/api/member-data?phone=${encodeURIComponent(phone)}`)
    if (!data?.member) throw new Error('member not found')
    applyMemberData(data, phone)
    enterApp()
  } catch (error) {
    state.loggedIn = false
    storage.setItem(loginStoreKey, '0')
    showLogin()
    showToast('会员数据加载失败，请重新登录')
  }
}

render()
refreshFrontendConfig()
restoreSession()
