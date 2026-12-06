// 新美业会员 H5。所有接口走同域 /api/*，金额与积分单位均为“分”。
const storage = (() => {
  const memory = {}
  try {
    const key = 'mzStorageTest'
    window.localStorage.setItem(key, '1')
    window.localStorage.removeItem(key)
    return window.localStorage
  } catch (error) {
    return {
      getItem: key => memory[key] ?? null,
      setItem: (key, value) => { memory[key] = String(value) },
      removeItem: key => { delete memory[key] }
    }
  }
})()

const tokenKey = 'mzMemberTokenV1'
const state = {
  token: storage.getItem(tokenKey) || '',
  me: null,
  config: { products: [], contact: {}, frontend: {}, validity: {}, maxContributions: 4 }
}

const $ = selector => document.querySelector(selector)
const $$ = selector => Array.from(document.querySelectorAll(selector))
const busyTasks = new Set()
let toastTimer = 0
let modalReturnFocus = null

const escapeHtml = value => String(value ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#039;')

// 分 → 显示用数字（去掉多余的 0）
const points = cents => {
  const value = Number(cents || 0) / 100
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
}
const money = cents => (Number(cents || 0) / 100).toFixed(2)
const dateText = ms => {
  if (!ms) return ''
  const d = new Date(ms)
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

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

async function api(path, { method = 'GET', body } = {}) {
  const headers = {}
  if (state.token) headers.authorization = `Bearer ${state.token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  let response
  try {
    response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch (error) {
    throw new Error('网络连接失败，请重试')
  }
  let data = {}
  try {
    data = await response.json()
  } catch (error) {
    data = {}
  }
  if (response.status === 401 && path !== '/api/login') {
    logout(false)
    throw new Error(data.error || '登录已过期，请重新登录')
  }
  if (!response.ok) throw new Error(data.error || '网络请求失败，请重试')
  return data
}

// ---------------- 弹窗与提示 ----------------

function showToast(text) {
  const toast = $('#toast')
  window.clearTimeout(toastTimer)
  toast.textContent = text
  toast.classList.add('show')
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), 2600)
}

function openModal(title, body) {
  window.clearTimeout(toastTimer)
  $('#toast').classList.remove('show')
  if (!$('#modal').classList.contains('show')) modalReturnFocus = document.activeElement
  $('#modalTitle').textContent = title
  $('#modalBody').innerHTML = body
  $('#modal').classList.add('show')
  $('#modal').setAttribute('aria-hidden', 'false')
  window.requestAnimationFrame(() => ($('#modalBody input') || $('#modalClose')).focus())
}

function closeModal() {
  $('#modal').classList.remove('show')
  $('#modal').setAttribute('aria-hidden', 'true')
  if (modalReturnFocus instanceof HTMLElement) modalReturnFocus.focus()
  modalReturnFocus = null
}

const closeButton = '<button class="modal-btn" type="button" data-action="close-modal">知道了</button>'
const listOrEmpty = (rows, emptyText) => (rows.length ? rows.join('') : `<p class="hint">${emptyText}</p>`)

function contactBlock() {
  const { phone, address, hours } = state.config.contact || {}
  const lines = []
  if (phone) lines.push(`<div class="modal-line"><b>客服电话</b><span><a href="tel:${escapeHtml(phone)}">${escapeHtml(phone)}</a></span></div>`)
  if (address) lines.push(`<div class="modal-line"><b>门店地址</b><span>${escapeHtml(address)}</span></div>`)
  if (hours) lines.push(`<div class="modal-line"><b>营业时间</b><span>${escapeHtml(hours)}</span></div>`)
  return lines.join('') || '<p class="hint">请联系门店前台。</p>'
}

// ---------------- 登录 ----------------

function showLogin() {
  $('#phoneFrame').classList.add('login-mode')
  $$('.view').forEach(view => view.classList.remove('active'))
  $('#view-login').classList.add('active')
}

function activateTab(tabName) {
  $('#phoneFrame').classList.remove('login-mode')
  $$('.view').forEach(view => view.classList.remove('active'))
  $(`#view-${tabName}`).classList.add('active')
  $$('.tab').forEach(tab => {
    const active = tab.dataset.tab === tabName
    tab.classList.toggle('active', active)
    if (active) tab.setAttribute('aria-current', 'page')
    else tab.removeAttribute('aria-current')
  })
}

async function login() {
  const phone = $('#phoneInput').value.trim()
  if (!/^1\d{10}$/.test(phone)) {
    showToast('请输入正确手机号')
    return
  }
  try {
    const data = await api('/api/login', { method: 'POST', body: { phone } })
    state.token = data.token
    storage.setItem(tokenKey, data.token)
    await refresh()
    activateTab('home')
    showToast(`欢迎，${data.member.name}`)
  } catch (error) {
    showToast(error.message)
  }
}

function logout(callServer = true) {
  if (callServer && state.token) api('/api/logout', { method: 'POST', body: {} }).catch(() => {})
  state.token = ''
  state.me = null
  storage.removeItem(tokenKey)
  closeModal()
  showLogin()
}

async function refresh() {
  state.me = await api('/api/me')
  render()
}

async function loadConfig() {
  try {
    state.config = await api('/api/config')
    render()
  } catch (error) {
    console.error(error)
  }
}

// ---------------- 入账 ----------------

async function submitEntry() {
  const input = $('#authorizationCodeInput')
  const code = input.value.trim()
  if (!/^\d{4}$/.test(code)) {
    showToast('请输入 4 位数字入账码')
    return
  }
  try {
    const result = await api('/api/entries', { method: 'POST', body: { code } })
    input.value = ''
    showToast(`¥${money(result.amount)} 已入账`)
    await refresh()
  } catch (error) {
    showToast(error.message)
  }
}

// ---------------- 兑换 ----------------

function last4Field() {
  return `<label class="field"><span>手机号后四位</span><input id="last4Input" type="tel" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="用于确认是本人操作" /></label>`
}

function openCashRedeem() {
  const balance = state.me?.balance || 0
  if (balance <= 0) {
    openModal('暂无可兑换积分', `<p>消费并获得返现后，就可以把积分兑换成金豆。</p>${closeButton}`)
    return
  }
  openModal('兑换金豆', `
    <p>1 积分 = 1 金豆。当前可兑换 <b>${points(balance)}</b> 积分。</p>
    <label class="field"><span>兑换数量（金豆）</span><input id="cashInput" type="number" inputmode="decimal" min="0.01" step="0.01" value="${(balance / 100).toFixed(2)}" /></label>
    ${last4Field()}
    <p class="hint">确认后积分将被冻结并生成兑换码，请联系前台或客服领取金豆。</p>
    <button class="modal-btn" type="button" data-action="confirm-cash">确认兑换</button>
  `)
}

function showProductDetail(productId) {
  const product = state.config.products.find(item => String(item.id) === String(productId))
  if (!product) return
  openModal(product.name, `
    <div class="product-detail">
      <div class="product-img coupon card${product.image ? ' custom' : ''}">${productVisual(product)}</div>
      <div class="product-detail-row"><span>所需积分</span><strong>${points(product.points)} 积分</strong></div>
      <div class="product-detail-row"><span>我的积分</span><strong>${points(state.me?.balance)} 积分</strong></div>
      ${last4Field()}
      <p class="hint">确认后将扣除积分，并生成兑换码，请联系前台或客服领取。</p>
      <button class="modal-btn" type="button" data-confirm-buy="${escapeHtml(product.id)}">确认兑换</button>
    </div>
  `)
}

async function redeem(body) {
  const last4 = $('#last4Input')?.value.trim() || ''
  if (!/^\d{4}$/.test(last4)) {
    showToast('请输入手机号后四位')
    return
  }
  try {
    const result = await api('/api/redemptions', { method: 'POST', body: { ...body, phoneLast4: last4 } })
    openModal('兑换码', `
      <div class="code-box">${escapeHtml(result.code)}</div>
      <p><b>${escapeHtml(result.title)}</b>，已冻结 ${points(result.points)} 积分，剩余 ${points(result.balance)} 积分。</p>
      <p class="hint">${result.expiresAt ? `请在 ${dateText(result.expiresAt)} 前使用，过期积分自动退回。` : '兑换码长期有效。'}请出示此兑换码给前台或客服。</p>
      ${contactBlock()}
      ${closeButton}
    `)
    await refresh()
  } catch (error) {
    showToast(error.message)
  }
}

function confirmCash() {
  const value = $('#cashInput')?.value.trim() || ''
  if (!/^\d+(\.\d{1,2})?$/.test(value) || Number(value) <= 0) {
    showToast('请输入正确的数量')
    return
  }
  return redeem({ kind: 'cash', amount: value })
}

// ---------------- 列表弹窗 ----------------

const redemptionStatus = { pending: '待使用', redeemed: '已使用', expired: '已过期', cancelled: '已取消' }

function redemptionLine(record) {
  const extra = record.status === 'pending' && record.expires_at ? ` · ${dateText(record.expires_at)} 前有效` : ''
  return `<div class="modal-line"><b>${escapeHtml(record.title)}</b><span>${escapeHtml(record.code)} · ${points(record.points)} 积分 · ${redemptionStatus[record.status] || record.status}${extra}</span></div>`
}

const eventLabels = { rebate: '返现', redeem: '兑换', refund: '退回', expire: '过期', revoke: '撤销', adjust: '调整' }

function progressItem(position, max) {
  const percent = position.cap > 0 ? Math.min(100, Math.round((position.received / position.cap) * 100)) : 0
  const done = position.status === 'done'
  const dots = Array.from({ length: max }, (_, i) => `<i class="${i < position.contributions ? 'on' : ''}"></i>`).join('')
  return `
    <div class="progress-item${done ? ' done' : ''}">
      <div class="progress-head">
        <span>消费 ¥${money(position.amount)}</span>
        <b>${done ? '已完成' : `${percent}%`}</b>
      </div>
      <div class="progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span style="width:${percent}%"></span></div>
      <div class="progress-foot">
        <span>已返 ${points(position.received)} / ${points(position.cap)} 积分</span>
        <span class="progress-dots" aria-label="已有 ${position.contributions} 位客户为你返现">${dots}</span>
      </div>
    </div>`
}

function openAction(action, node) {
  const me = state.me || { positions: [], redemptions: [], consumptions: [], events: [] }
  const max = me.maxContributions || state.config.maxContributions || 4
  switch (action) {
    case 'close-modal': return closeModal()
    case 'logout': return logout()
    case 'redeem-cash': return openCashRedeem()
    case 'confirm-cash': return runOnce('redeem', node, confirmCash)
    case 'save-name': return runOnce('name', node, saveName)
    case 'redeem-pending':
      return openModal('待使用', listOrEmpty(me.redemptions.filter(r => r.status === 'pending').map(redemptionLine), '暂无待使用的兑换码。') + contactBlock())
    case 'redeem-done':
      return openModal('已使用', listOrEmpty(me.redemptions.filter(r => r.status === 'redeemed').map(redemptionLine), '暂无已使用的兑换码。'))
    case 'redeem-closed':
      return openModal('已失效', listOrEmpty(me.redemptions.filter(r => ['expired', 'cancelled'].includes(r.status)).map(redemptionLine), '暂无已失效的兑换码。'))
    case 'redeem-records':
      return openModal('兑换记录', listOrEmpty(me.redemptions.map(redemptionLine), '暂无兑换记录。'))
    case 'consumptions':
      return openModal('消费记录', listOrEmpty(me.consumptions.map(c => `<div class="modal-line"><b>¥${money(c.amount)}</b><span>${dateText(c.created_at)}${c.status === 'revoked' ? ' · 已撤销' : ''}</span></div>`), '暂无消费记录。'))
    case 'points-detail':
      return openModal('积分明细', `<div class="modal-line"><b>可用积分</b><span>${points(me.balance)}</span></div>` +
        listOrEmpty(me.events.map(e => `<div class="modal-line"><b>${e.delta > 0 ? '+' : ''}${points(e.delta)} · ${eventLabels[e.kind] || e.kind}</b><span>${escapeHtml(e.note || '')} · ${dateText(e.created_at)}</span></div>`), '暂无积分变动。'))
    case 'progress-history':
      return openModal('返现进度', listOrEmpty(me.positions.map(p => progressItem(p, max)), '暂无返现记录。'))
    case 'progress-help':
      return openModal('返现规则', `
        <p>每次消费后，你会获得一条<b>返现进度条</b>。</p>
        <p>之后到店消费的客户，会按顺序为你返现（每位客户消费额的 ${state.config.rebatePercent || 20}%），最多 ${max} 位客户。</p>
        <p>进度条满了（达到你这笔消费额的 ${state.config.capPercent || 80}%）就完成了。积分实时到账，可兑换商品或金豆。</p>
        ${closeButton}`)
    case 'edit-profile':
      return openModal('会员资料', `
        <label class="field"><span>名字</span><input id="nameInput" type="text" maxlength="20" value="${escapeHtml(me.member?.name || '')}" /></label>
        <div class="modal-line"><b>手机号</b><span>${escapeHtml(me.member?.phone || '')}</span></div>
        <button class="modal-btn" type="button" data-action="save-name">保存</button>`)
    case 'contact':
      return openModal('联系客服', contactBlock() + closeButton)
    default:
      return undefined
  }
}

async function saveName() {
  const name = $('#nameInput')?.value.trim() || ''
  if (!name) {
    showToast('名字不能为空')
    return
  }
  try {
    await api('/api/me', { method: 'PATCH', body: { name } })
    closeModal()
    showToast('已保存')
    await refresh()
  } catch (error) {
    showToast(error.message)
  }
}

// ---------------- 渲染 ----------------

function productVisual(product) {
  if (product.image) return `<img class="coupon-art" src="${escapeHtml(product.image)}" alt="${escapeHtml(product.name)}" />`
  return `<div class="coupon-copy"><span>${escapeHtml(product.tag || 'COUPON')}</span><strong>权益券</strong></div><div class="coupon-mark">${escapeHtml(product.name.slice(0, 2))}</div>`
}

function renderProducts() {
  $('#productList').innerHTML = state.config.products.map(product => `
    <article class="product-card">
      <div class="product-hero-img card${product.image ? ' custom' : ''}" data-product-detail="${escapeHtml(product.id)}" role="button" tabindex="0" aria-label="查看${escapeHtml(product.name)}详情">
        ${productVisual(product)}
      </div>
      <div class="product-card-body">
        <span>${escapeHtml(product.brand || '门店权益')}</span>
        <h2 data-product-detail="${escapeHtml(product.id)}" role="button" tabindex="0">${escapeHtml(product.name)}</h2>
        <strong>${points(product.points)} 积分</strong>
      </div>
    </article>
  `).join('') || '<p class="hint">暂无可兑换商品</p>'
}

function renderHero() {
  const hero = $('.hero')
  const image = state.config.frontend?.homeHeroImage
  if (image) {
    hero.style.backgroundImage = `url(${JSON.stringify(image)})`
    hero.classList.add('has-image')
  } else {
    hero.style.backgroundImage = ''
    hero.classList.remove('has-image')
  }
}

function renderMember() {
  const me = state.me
  if (!me) return
  const max = me.maxContributions || 4
  $('#userAvatar').textContent = (me.member.name || '会').slice(0, 1)
  $('#userName').textContent = me.member.name
  $('#userPhone').textContent = me.member.phone
  $('#profilePoints').textContent = points(me.balance)
  $('#expiringHint').textContent = me.expiringSoon ? `${points(me.expiringSoon.amount)} 积分将于 ${dateText(me.expiringSoon.at)} 过期` : ''
  const open = me.positions.filter(p => p.status === 'open')
  const homeItems = (open.length ? open : me.positions.slice(0, 1)).slice(0, 3)
  $('#homeProgress').innerHTML = homeItems.map(p => progressItem(p, max)).join('') || '<p class="hint">输入收银员给你的入账码，就会出现返现进度条。</p>'
  $('#profileProgress').innerHTML = me.positions.slice(0, 3).map(p => progressItem(p, max)).join('') || '<p class="hint">暂无返现记录</p>'
}

function render() {
  renderHero()
  renderProducts()
  renderMember()
  const hours = state.config.contact?.hours
  if (hours) $('#contactHours').textContent = hours
}

// ---------------- 事件 ----------------

$$('[data-tab]').forEach(button => {
  button.addEventListener('click', async () => {
    if (!state.token) {
      showLogin()
      return
    }
    activateTab(button.dataset.tab)
    try {
      await refresh()
    } catch (error) {
      showToast(error.message)
    }
  })
})

document.addEventListener('click', event => {
  const actionNode = event.target.closest('[data-action]')
  if (actionNode) openAction(actionNode.dataset.action, actionNode)
  const buyNode = event.target.closest('[data-confirm-buy]')
  if (buyNode) runOnce('redeem', buyNode, () => redeem({ kind: 'product', productId: buyNode.dataset.confirmBuy }))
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

$('#payBtn').addEventListener('click', event => runOnce('pay', event.currentTarget, submitEntry))
$('#phoneLoginBtn').addEventListener('click', event => runOnce('login', event.currentTarget, login))
$('#modalClose').addEventListener('click', closeModal)

async function start() {
  loadConfig()
  if (!state.token) {
    showLogin()
    return
  }
  try {
    await refresh()
    activateTab('home')
  } catch (error) {
    showLogin()
    showToast(error.message)
  }
}

start()
