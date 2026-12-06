// 新美业管理后台（收银员 / 老板）。金额与积分单位均为“分”。
const tokenKey = 'mzStaffTokenV1'
const state = { token: localStorage.getItem(tokenKey) || '', staff: null, stores: [], storeId: 'main', page: 'entry', timer: 0 }

const $ = selector => document.querySelector(selector)
const $$ = selector => Array.from(document.querySelectorAll(selector))
const h = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;')
const yuan = cents => (Number(cents || 0) / 100).toFixed(2)
const pts = cents => (Number(cents || 0) / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })
const isOwner = () => state.staff?.role === 'owner'
const time = ms => {
  if (!ms) return ''
  const d = new Date(ms)
  const p = n => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
const statusTag = {
  pending: '<span class="tag warn">待使用</span>', redeemed: '<span class="tag ok">已核销</span>',
  expired: '<span class="tag">已过期</span>', cancelled: '<span class="tag bad">已取消</span>',
  active: '<span class="tag ok">有效</span>', revoked: '<span class="tag bad">已撤销</span>',
  open: '<span class="tag warn">返现中</span>', done: '<span class="tag ok">已完成</span>'
}
const eventLabels = { rebate: '返现', redeem: '兑换', refund: '退回', expire: '过期', revoke: '撤销', adjust: '人工调整' }

let toastTimer = 0
function toast(text) {
  const node = $('#toast')
  node.textContent = text
  node.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => node.classList.remove('show'), 2600)
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = {}
  if (state.token) headers.authorization = `Bearer ${state.token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  let response
  try {
    response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch (error) {
    throw new Error('网络连接失败')
  }
  const data = await response.json().catch(() => ({}))
  if (response.status === 401 && path !== '/api/admin/login') {
    showLogin()
    throw new Error(data.error || '登录已过期')
  }
  if (!response.ok) throw new Error(data.error || '请求失败')
  return data
}

const withStore = path => `${path}${path.includes('?') ? '&' : '?'}storeId=${encodeURIComponent(state.storeId)}`

/** 按钮防重复点击 */
async function busy(button, task) {
  if (button?.disabled) return
  if (button) button.disabled = true
  try {
    await task()
  } catch (error) {
    toast(error.message)
  } finally {
    if (button) button.disabled = false
  }
}

function openDialog(title, html) {
  $('#dialogTitle').textContent = title
  $('#dialogBody').innerHTML = html
  $('#dialog').hidden = false
  setTimeout(() => ($('#dialogBody input') || $('#dialogClose')).focus(), 0)
}
function closeDialog() {
  $('#dialog').hidden = true
}
$('#dialogClose').onclick = closeDialog
$('#dialog').addEventListener('click', event => { if (event.target.id === 'dialog') closeDialog() })
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeDialog() })

function formData(form) {
  return Object.fromEntries(new FormData(form).entries())
}

function bar(received, cap) {
  const percent = cap > 0 ? Math.min(100, Math.round((received / cap) * 100)) : 0
  return `<div class="bar" title="${percent}%"><span style="width:${percent}%"></span></div>`
}

// ---------------- 登录 ----------------

function showLogin() {
  state.token = ''
  localStorage.removeItem(tokenKey)
  clearInterval(state.timer)
  $('#appView').hidden = true
  $('#loginView').hidden = false
}

$('#loginForm').addEventListener('submit', event => {
  event.preventDefault()
  const button = event.target.querySelector('button')
  busy(button, async () => {
    const data = await api('/api/admin/login', { method: 'POST', body: formData(event.target) })
    state.token = data.token
    localStorage.setItem(tokenKey, data.token)
    event.target.reset()
    await boot()
  })
})

$('#logoutBtn').onclick = () => {
  api('/api/admin/logout', { method: 'POST', body: {} }).catch(() => {})
  showLogin()
}

async function boot() {
  if (!state.token) return showLogin()
  try {
    const data = await api('/api/admin/me')
    state.staff = data.staff
    state.stores = data.stores
    state.storeId = isOwner() ? (state.stores.find(s => s.id === state.storeId && s.active) ? state.storeId : 'main') : data.staff.storeId
  } catch (error) {
    return showLogin()
  }
  $('#loginView').hidden = true
  $('#appView').hidden = false
  $('#whoami').textContent = `${state.staff.displayName}（${isOwner() ? '老板' : '收银员'}）`
  $$('[data-owner]').forEach(node => { node.hidden = !isOwner() })
  const select = $('#storeSelect')
  const activeStores = state.stores.filter(s => s.active)
  select.hidden = !isOwner() || activeStores.length < 2
  select.innerHTML = activeStores.map(s => `<option value="${h(s.id)}"${s.id === state.storeId ? ' selected' : ''}>${h(s.name)}</option>`).join('')
  navigate(state.page)
}

$('#storeSelect').onchange = event => {
  state.storeId = event.target.value
  navigate(state.page)
}

$$('[data-nav]').forEach(button => { button.onclick = () => navigate(button.dataset.nav) })

function navigate(page) {
  state.page = page
  clearInterval(state.timer)
  $$('#nav [data-nav]').forEach(button => button.classList.toggle('active', button.dataset.nav === page))
  const render = pages[page] || pages.entry
  render().catch(error => toast(error.message))
}

// ---------------- 页面 ----------------

const pages = {}

pages.entry = async () => {
  const stats = await api(withStore('/api/admin/stats'))
  $('#main').innerHTML = `
    <div class="stats">
      <div class="card stat"><span class="muted">今日入账</span><b>${stats.today.count} 笔</b></div>
      <div class="card stat"><span class="muted">今日金额</span><b>¥${yuan(stats.today.amount)}</b></div>
      <div class="card stat"><span class="muted">待核销兑换</span><b>${stats.pendingRedemptions.count} 个</b></div>
      <div class="card stat"><span class="muted">会员总数</span><b>${stats.members}</b></div>
    </div>
    <div class="grid2">
      <form class="card" id="entryForm">
        <h2>生成入账码</h2>
        <label>本次消费金额（元）<input class="amount-input" name="amount" inputmode="decimal" placeholder="0.00" required autocomplete="off" /></label>
        <button class="btn primary" type="submit" style="width:100%;padding:12px">生成入账码</button>
        <div id="codeResult"></div>
      </form>
      <div class="card">
        <h2>最近入账码 <span class="muted">（24 小时内）</span></h2>
        <div class="table-wrap" id="codeList"></div>
      </div>
    </div>`
  $('#entryForm').addEventListener('submit', event => {
    event.preventDefault()
    busy(event.submitter, async () => {
      const amount = event.target.amount.value.trim()
      const data = await api('/api/admin/entry-codes', { method: 'POST', body: { amount, storeId: state.storeId } })
      event.target.amount.value = ''
      $('#codeResult').innerHTML = `
        <div class="big-code">${h(data.code)}</div>
        <p class="muted" style="text-align:center">金额 ¥${yuan(data.amount)} · 请让客户在会员页输入此码 · <span id="countdown"></span></p>`
      startCountdown(data.expiresAt)
      loadCodes()
    })
  })
  await loadCodes()
  state.timer = setInterval(loadCodes, 5000)
}

function startCountdown(expiresAt) {
  const tick = () => {
    const node = $('#countdown')
    if (!node) return
    const left = Math.max(0, Math.round((expiresAt - Date.now()) / 1000))
    node.textContent = left > 0 ? `${Math.floor(left / 60)}分${String(left % 60).padStart(2, '0')}秒后失效` : '已失效'
    if (left > 0) setTimeout(tick, 1000)
  }
  tick()
}

async function loadCodes() {
  const target = $('#codeList')
  if (!target) return
  const { codes } = await api(withStore('/api/admin/entry-codes'))
  const now = Date.now()
  target.innerHTML = codes.length ? `<table><tr><th>入账码</th><th>金额</th><th>状态</th><th></th></tr>${codes.map(c => {
    const status = c.used_at ? `<span class="tag ok">已入账</span> ${h(c.member_name || '')} ${h(c.phone || '')}`
      : c.expires_at > now ? '<span class="tag warn">等待客户输入</span>' : '<span class="tag">已失效</span>'
    const action = !c.used_at && c.expires_at > now ? `<button class="btn small danger" data-cancel-code="${c.id}">作废</button>` : ''
    return `<tr><td><b>${h(c.code)}</b><br><span class="muted">${time(c.created_at)}</span></td><td>¥${yuan(c.amount)}</td><td>${status}</td><td>${action}</td></tr>`
  }).join('')}</table>` : '<p class="muted">暂无</p>'
  target.querySelectorAll('[data-cancel-code]').forEach(button => {
    button.onclick = () => busy(button, async () => {
      await api(`/api/admin/entry-codes/${button.dataset.cancelCode}/cancel`, { method: 'POST', body: {} })
      toast('已作废')
      loadCodes()
    })
  })
}

pages.verify = async () => {
  $('#main').innerHTML = `
    <form class="card" id="verifyForm">
      <h2>核销兑换码</h2>
      <p class="muted">客户兑换商品或金豆后会得到 8 位兑换码，核对后在这里核销。</p>
      <div class="row"><input name="code" placeholder="输入兑换码" autocomplete="off" style="text-transform:uppercase" required /><button class="btn primary">查询</button></div>
    </form>
    <div id="verifyResult"></div>`
  $('#verifyForm').addEventListener('submit', event => {
    event.preventDefault()
    busy(event.submitter, () => showRedemption(event.target.code.value.trim()))
  })
}

async function showRedemption(code) {
  const { redemption: r } = await api(`/api/admin/redemptions/${encodeURIComponent(code)}`)
  const target = $('#verifyResult') || $('#main')
  target.innerHTML = `
    <div class="card">
      <h2>${h(r.title)} ${statusTag[r.status] || ''}</h2>
      <table>
        <tr><th>兑换码</th><td><b>${h(r.code)}</b></td></tr>
        <tr><th>类型</th><td>${r.kind === 'cash' ? `金豆 ${pts(r.points)} 个` : '商品'}</td></tr>
        <tr><th>积分</th><td>${pts(r.points)}</td></tr>
        <tr><th>会员</th><td>${h(r.member_name)} ${h(r.phone)}</td></tr>
        <tr><th>兑换时间</th><td>${time(r.created_at)}</td></tr>
        <tr><th>有效期至</th><td>${r.expires_at ? time(r.expires_at) : '长期有效'}</td></tr>
        ${r.handled_at ? `<tr><th>处理时间</th><td>${time(r.handled_at)}</td></tr>` : ''}
      </table>
      <div class="row" style="margin-top:14px">
        ${r.status === 'pending' ? `<button class="btn accent" id="doVerify">确认核销${r.kind === 'cash' ? `（发放金豆 ${pts(r.points)} 个）` : ''}</button>` : ''}
        ${r.status === 'pending' && isOwner() ? '<button class="btn danger" id="doCancel">取消并退回积分</button>' : ''}
      </div>
    </div>`
  $('#doVerify')?.addEventListener('click', event => busy(event.currentTarget, async () => {
    await api(`/api/admin/redemptions/${encodeURIComponent(r.code)}/verify`, { method: 'POST', body: {} })
    toast('核销成功')
    showRedemption(r.code)
  }))
  $('#doCancel')?.addEventListener('click', event => busy(event.currentTarget, async () => {
    if (!confirm('确定取消这个兑换码？积分会退回给客户。')) return
    await api(`/api/admin/redemptions/${encodeURIComponent(r.code)}/cancel`, { method: 'POST', body: {} })
    toast('已取消，积分已退回')
    showRedemption(r.code)
  }))
}

pages.consumptions = async () => {
  const { consumptions } = await api(withStore('/api/admin/consumptions'))
  $('#main').innerHTML = `
    <div class="card">
      <h2>消费记录</h2>
      <p class="muted">录错金额可以“修改”（原记录撤销，新金额重新排到队尾）或“撤销”（收回这笔消费产生的返现）。${isOwner() ? '' : '收银员只能处理 24 小时内本店的记录。'}</p>
      <div class="table-wrap"><table>
        <tr><th>时间</th><th>会员</th><th>金额</th><th>状态</th><th>经办</th><th></th></tr>
        ${consumptions.map(c => `<tr>
          <td>${time(c.created_at)}</td>
          <td>${h(c.member_name)}<br><span class="muted">${h(c.phone)}</span></td>
          <td>¥${yuan(c.amount)}</td>
          <td>${statusTag[c.status]}${c.note ? `<br><span class="muted">${h(c.note)}</span>` : ''}</td>
          <td>${h(c.staff_name || '')}</td>
          <td>${c.status === 'active' ? `<button class="btn small" data-amend="${c.id}" data-amount="${yuan(c.amount)}">修改</button> <button class="btn small danger" data-revoke="${c.id}">撤销</button>` : ''}</td>
        </tr>`).join('') || '<tr><td colspan="6" class="muted">暂无</td></tr>'}
      </table></div>
    </div>`
  $$('[data-revoke]').forEach(button => { button.onclick = () => busy(button, () => confirmRevoke(button.dataset.revoke)) })
  $$('[data-amend]').forEach(button => { button.onclick = () => amendDialog(button.dataset.amend, button.dataset.amount) })
}

async function confirmRevoke(id) {
  const preview = await api(`/api/admin/consumptions/${id}/revoke-preview`)
  const lines = preview.outgoing.map(row => `<li>${h(row.name)} ${h(row.phone)}：收回 ${pts(row.amount)} 积分</li>`)
  if (preview.incoming > 0) lines.push(`<li>这笔消费的客户本人：收回该笔排队已得的 ${pts(preview.incoming)} 积分</li>`)
  openDialog('确认撤销这笔消费？', `
    <p>撤销后会产生以下影响：</p>
    <ul>${lines.join('') || '<li>没有产生过返现，不影响其他客户</li>'}</ul>
    <p class="muted">积分已被花掉的客户会出现欠分，之后的返现会先抵扣欠分。</p>
    <div class="row"><button class="btn danger" id="revokeConfirm">确认撤销</button><button class="btn" onclick="document.getElementById('dialog').hidden=true">取消</button></div>`)
  $('#revokeConfirm').onclick = event => busy(event.currentTarget, async () => {
    await api(`/api/admin/consumptions/${id}/revoke`, { method: 'POST', body: {} })
    closeDialog()
    toast('已撤销')
    navigate(state.page)
  })
}

function amendDialog(id, amount) {
  openDialog('修改消费金额', `
    <form id="amendForm">
      <p class="muted">原金额 ¥${h(amount)}。修改后原记录撤销、返现收回，并按新金额重新入账（排到队尾）。</p>
      <label>新金额（元）<input name="amount" inputmode="decimal" required /></label>
      <button class="btn primary">确认修改</button>
    </form>`)
  $('#amendForm').addEventListener('submit', event => {
    event.preventDefault()
    busy(event.submitter, async () => {
      await api(`/api/admin/consumptions/${id}/amend`, { method: 'POST', body: { amount: event.target.amount.value.trim() } })
      closeDialog()
      toast('已修改')
      navigate(state.page)
    })
  })
}

pages.members = async () => {
  $('#main').innerHTML = `
    <form class="card" id="memberSearch">
      <h2>会员</h2>
      <div class="row"><input name="q" placeholder="手机号或名字（留空显示最新会员）" /><button class="btn primary">搜索</button></div>
    </form>
    <div class="card"><div class="table-wrap" id="memberList"></div></div>`
  const load = async q => {
    const { members } = await api(`/api/admin/members?q=${encodeURIComponent(q || '')}`)
    $('#memberList').innerHTML = `<table><tr><th>名字</th><th>手机号</th><th>可用积分</th><th>注册时间</th><th></th></tr>
      ${members.map(m => `<tr><td>${h(m.name)}</td><td>${h(m.phone)}</td><td class="${m.balance < 0 ? 'neg' : ''}">${pts(m.balance)}</td><td>${time(m.created_at)}</td><td><button class="btn small" data-member="${m.id}">详情</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">没有找到会员</td></tr>'}</table>`
    $$('[data-member]').forEach(button => { button.onclick = () => busy(button, () => memberDialog(button.dataset.member)) })
  }
  $('#memberSearch').addEventListener('submit', event => {
    event.preventDefault()
    busy(event.submitter, () => load(event.target.q.value.trim()))
  })
  await load('')
}

async function memberDialog(id) {
  const d = await api(`/api/admin/members/${id}`)
  openDialog(`${d.member.name}`, `
    <p>${h(d.member.phone)} · 可用积分 <b class="${d.balance < 0 ? 'neg' : ''}">${pts(d.balance)}</b>${d.member.debt ? ` <span class="tag bad">欠分 ${pts(d.member.debt)}</span>` : ''}</p>
    ${isOwner() ? `<form id="adjustForm" class="row" style="margin-bottom:12px">
      <input name="delta" placeholder="调整积分，如 10 或 -10" required style="max-width:160px" />
      <input name="note" placeholder="原因" required />
      <button class="btn">调整</button></form>` : ''}
    <h3>排队位置</h3>
    <table><tr><th>消费</th><th>进度</th><th>笔数</th><th>状态</th><th></th></tr>
      ${d.positions.map(p => `<tr><td>¥${yuan(p.amount)}<br><span class="muted">${h(p.poolLabel)}</span></td><td>${bar(p.received, p.cap)}<span class="muted">${pts(p.received)}/${pts(p.cap)}</span></td><td>${p.contributions}</td><td>${statusTag[p.status]}</td><td>${p.status === 'open' && isOwner() ? `<button class="btn small" data-promote="${p.id}">插队到最前</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">暂无</td></tr>'}
    </table>
    <h3 style="margin-top:16px">积分明细</h3>
    <table>${d.events.map(e => `<tr><td>${time(e.created_at)}</td><td class="${e.delta < 0 ? 'neg' : 'pos'}">${e.delta > 0 ? '+' : ''}${pts(e.delta)}</td><td>${eventLabels[e.kind] || h(e.kind)}</td><td class="muted">${h(e.note || '')}</td></tr>`).join('') || '<tr><td class="muted">暂无</td></tr>'}</table>
    <h3 style="margin-top:16px">兑换记录</h3>
    <table>${d.redemptions.map(r => `<tr><td>${time(r.created_at)}</td><td>${h(r.title)}</td><td>${h(r.code)}</td><td>${statusTag[r.status]}</td></tr>`).join('') || '<tr><td class="muted">暂无</td></tr>'}</table>`)
  $('#adjustForm')?.addEventListener('submit', event => {
    event.preventDefault()
    busy(event.submitter, async () => {
      await api(`/api/admin/members/${id}/adjust`, { method: 'POST', body: formData(event.target) })
      toast('已调整')
      memberDialog(id)
    })
  })
  bindPromote(() => memberDialog(id))
}

function bindPromote(after) {
  $$('[data-promote]').forEach(button => {
    button.onclick = () => busy(button, async () => {
      if (!confirm('把这个排队位置调到所在队伍的最前面？下一笔消费的返现会先给它。')) return
      await api(`/api/admin/positions/${button.dataset.promote}/promote`, { method: 'POST', body: {} })
      toast('已插队')
      after()
    })
  })
}

pages.queues = async () => {
  const data = await api(withStore('/api/admin/queues'))
  $('#main').innerHTML = `
    <div class="card"><h2>排队情况</h2><p class="muted">每个池子按顺序返现，排在第一位的正在接收返现。${data.scope === 'chain' ? '当前为连锁合并排队。' : '当前为本店独立排队。'}${isOwner() ? '老板可以点“插队”把某个位置调到最前。' : ''}</p></div>
    ${Object.values(data.queues).map(queue => `
      <div class="card">
        <h2>${h(queue.label)} <span class="muted">${queue.positions.length} 个位置在排队</span></h2>
        <div class="table-wrap"><table><tr><th>#</th><th>会员</th><th>消费</th><th>进度</th><th>已返笔数</th><th></th></tr>
        ${queue.positions.map((p, i) => `<tr><td>${i + 1}</td><td>${h(p.name)}<br><span class="muted">${h(p.phone)}</span></td><td>¥${yuan(p.amount)}<br><span class="muted">${time(p.created_at)}</span></td><td>${bar(p.received, p.cap)}<span class="muted">${pts(p.received)}/${pts(p.cap)}</span></td><td>${p.contributions}/${data.maxContributions}</td><td>${isOwner() && i > 0 ? `<button class="btn small" data-promote="${p.id}">插队</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">暂无排队</td></tr>'}
        </table></div>
      </div>`).join('')}`
  bindPromote(() => navigate('queues'))
}

pages.redemptions = async (status = '') => {
  const { redemptions } = await api(`/api/admin/redemptions${status ? `?status=${status}` : ''}`)
  $('#main').innerHTML = `
    <div class="card">
      <div class="row" style="justify-content:space-between"><h2>兑换记录</h2>
        <select id="redeemFilter" style="width:auto">
          ${[['', '全部'], ['pending', '待使用'], ['redeemed', '已核销'], ['expired', '已过期'], ['cancelled', '已取消']].map(([v, l]) => `<option value="${v}"${v === status ? ' selected' : ''}>${l}</option>`).join('')}
        </select></div>
      <div class="table-wrap"><table><tr><th>时间</th><th>会员</th><th>内容</th><th>兑换码</th><th>状态</th><th></th></tr>
        ${redemptions.map(r => `<tr><td>${time(r.created_at)}</td><td>${h(r.member_name)}<br><span class="muted">${h(r.phone)}</span></td><td>${h(r.title)}<br><span class="muted">${pts(r.points)} 积分</span></td><td><b>${h(r.code)}</b></td><td>${statusTag[r.status]}</td><td>${r.status === 'pending' ? `<button class="btn small" data-open-code="${h(r.code)}">处理</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">暂无</td></tr>'}
      </table></div>
    </div>`
  $('#redeemFilter').onchange = event => pages.redemptions(event.target.value).catch(error => toast(error.message))
  $$('[data-open-code]').forEach(button => {
    button.onclick = () => busy(button, async () => {
      await pages.verify()
      $('#nav [data-nav="verify"]').click()
      $('#verifyForm').code.value = button.dataset.openCode
      await showRedemption(button.dataset.openCode)
    })
  })
}

pages.products = async () => {
  const { products } = await api('/api/admin/products')
  $('#main').innerHTML = `
    <div class="card">
      <div class="row" style="justify-content:space-between"><h2>可兑换商品</h2><button class="btn primary" id="addProduct">新增商品</button></div>
      <div class="table-wrap"><table><tr><th>图片</th><th>名称</th><th>积分</th><th>排序</th><th>状态</th><th></th></tr>
        ${products.map(p => `<tr><td>${p.image ? `<img src="${h(p.image.startsWith('./') ? `.${p.image}` : p.image)}" alt="" style="width:48px;height:48px;object-fit:cover;border-radius:8px">` : ''}</td><td>${h(p.name)}<br><span class="muted">${h(p.brand)}</span></td><td>${pts(p.points)}</td><td>${p.sort}</td><td>${p.active ? '<span class="tag ok">上架</span>' : '<span class="tag">下架</span>'}</td><td><button class="btn small" data-edit-product="${p.id}">编辑</button></td></tr>`).join('')}
      </table></div>
    </div>`
  const edit = product => {
    const p = product || { name: '', brand: '', points: 0, image: '', tag: '', sort: products.length + 1, active: 1 }
    openDialog(product ? '编辑商品' : '新增商品', `
      <form id="productForm">
        <label>名称<input name="name" value="${h(p.name)}" required /></label>
        <label>品牌<input name="brand" value="${h(p.brand)}" /></label>
        <label>所需积分<input name="points" inputmode="decimal" value="${p.points ? yuan(p.points) : ''}" required /></label>
        <label>图片地址<input name="image" value="${h(p.image)}" placeholder="./assets/generated/xxx.png 或 https://..." /></label>
        <label>标签<input name="tag" value="${h(p.tag)}" placeholder="如 COFFEE" /></label>
        <label>排序（越小越靠前）<input name="sort" type="number" value="${p.sort}" /></label>
        <label class="check"><input name="active" type="checkbox" ${p.active ? 'checked' : ''} /> 上架</label>
        <button class="btn primary">保存</button>
      </form>`)
    $('#productForm').addEventListener('submit', event => {
      event.preventDefault()
      busy(event.submitter, async () => {
        const body = formData(event.target)
        body.active = event.target.active.checked
        await api(product ? `/api/admin/products/${product.id}` : '/api/admin/products', { method: product ? 'PUT' : 'POST', body })
        closeDialog()
        toast('已保存')
        navigate('products')
      })
    })
  }
  $('#addProduct').onclick = () => edit(null)
  $$('[data-edit-product]').forEach(button => { button.onclick = () => edit(products.find(p => String(p.id) === button.dataset.editProduct)) })
}

// 客户端可编辑文字：[字段, 说明, 是否多行]
const textFields = [
  ['loginTip', '登录页提示', false],
  ['entryTitle', '首页：输入入账码标题', false],
  ['progressTitle', '首页：返现进度标题', false],
  ['progressEmpty', '首页：还没有返现时的提示', false],
  ['progressHelp', '返现规则说明（可用 {返现比例} {返现笔数} {上限比例}，换行分段）', true],
  ['memberCardSubtitle', '我的：会员卡副标题', false],
  ['mallTitle', '商城：页面标题', false],
  ['beanBannerTitle', '商城：金豆横幅标题', false],
  ['beanBannerSubtitle', '商城：金豆横幅副标题', false],
  ['beanHint', '兑换金豆弹窗提示', true],
  ['productHint', '兑换商品弹窗提示', true],
  ['shortHint', '积分不够时的提示', true],
  ['redeemResultHint', '生成兑换码后的提示', true],
  ['steps', '商城：如何兑换（每行一步）', true],
  ['contactEmpty', '没填客服电话时的提示', false]
]

pages.settings = async () => {
  const { settings: s, defaults } = await api('/api/admin/settings')
  const r = s.rebate
  $('#main').innerHTML = `
    <form class="card" id="settingsForm">
      <h2>返现规则</h2>
      <div class="grid2">
        <label>返现比例（%）<input name="ratio" type="number" step="0.1" min="0" max="100" value="${r.ratio * 100}" /></label>
        <label>每个位置最多接收几笔返现<input name="maxContributions" type="number" min="1" value="${r.maxContributions}" /></label>
        <label>上限比例（消费额的 %）<input name="capRate" type="number" step="0.1" min="1" value="${r.capRate * 100}" /></label>
        <label class="check" style="margin-top:22px"><input name="carryOverflow" type="checkbox" ${r.carryOverflow ? 'checked' : ''} /> 超出上限的部分结转给下一位</label>
        <label class="check"><input name="selfRebate" type="checkbox" ${r.selfRebate ? 'checked' : ''} /> 本人消费也立即返积分（算第 1 笔，后面只需 笔数−1 位客户）</label>
        <label>小池：单笔不超过（元）<input name="smallMax" inputmode="decimal" value="${yuan(r.smallMax)}" /></label>
        <label>中池：单笔不超过（元），以上进大池<input name="mediumMax" inputmode="decimal" value="${yuan(r.mediumMax)}" /></label>
        <label>多门店排队方式<select name="queueScope"><option value="store"${r.queueScope === 'store' ? ' selected' : ''}>各门店独立排队</option><option value="chain"${r.queueScope === 'chain' ? ' selected' : ''}>所有门店合并排队</option></select></label>
      </div>
      <h2 style="margin-top:12px">有效期</h2>
      <div class="grid2">
        <label>积分有效期（天，0 = 永久）<input name="pointsDays" type="number" min="0" value="${s.validity.pointsDays}" /></label>
        <label>兑换码有效期（天，0 = 永久）<input name="redemptionDays" type="number" min="0" value="${s.validity.redemptionDays}" /></label>
        <label>入账码有效时间（分钟）<input name="entryCodeMinutes" type="number" min="1" value="${s.validity.entryCodeMinutes}" /></label>
      </div>
      <h2 style="margin-top:12px">门店信息（显示给客户）</h2>
      <div class="grid2">
        <label>客服电话<input name="phone" value="${h(s.contact.phone)}" /></label>
        <label>营业时间<input name="hours" value="${h(s.contact.hours)}" /></label>
        <label>门店地址<input name="address" value="${h(s.contact.address)}" /></label>
        <label>首页大图地址<input name="homeHeroImage" value="${h(s.frontend.homeHeroImage)}" /></label>
      </div>
      <h2 style="margin-top:12px">页面文字（客户看到的说明）</h2>
      <p class="muted">留空保存会恢复默认文字。</p>
      <div class="grid2">
        ${textFields.map(([key, label, multi]) => `<label>${h(label)}${multi
          ? `<textarea name="text_${key}" rows="3">${h(s.texts?.[key] ?? '')}</textarea>`
          : `<input name="text_${key}" value="${h(s.texts?.[key] ?? '')}" />`}</label>`).join('')}
      </div>
      <button class="btn" type="button" id="resetTexts">全部恢复默认文字</button>
      <p class="muted">修改规则只影响之后的消费；已经在排队的位置，上限按当时的规则计算。切换多门店排队方式后，新消费进入新的队伍。</p>
      <button class="btn primary">保存设置</button>
    </form>`
  $('#settingsForm').addEventListener('submit', event => {
    event.preventDefault()
    const f = event.target
    busy(event.submitter, async () => {
      const toCents = value => Math.round(Number(value) * 100)
      await api('/api/admin/settings', {
        method: 'PUT',
        body: {
          rebate: {
            ratio: Number(f.ratio.value) / 100, maxContributions: Number(f.maxContributions.value), capRate: Number(f.capRate.value) / 100,
            carryOverflow: f.carryOverflow.checked, selfRebate: f.selfRebate.checked, smallMax: toCents(f.smallMax.value), mediumMax: toCents(f.mediumMax.value), queueScope: f.queueScope.value
          },
          validity: { pointsDays: Number(f.pointsDays.value), redemptionDays: Number(f.redemptionDays.value), entryCodeMinutes: Number(f.entryCodeMinutes.value) },
          contact: { phone: f.phone.value, hours: f.hours.value, address: f.address.value },
          frontend: { homeHeroImage: f.homeHeroImage.value },
          texts: Object.fromEntries(textFields.map(([key]) => [key, f[`text_${key}`].value]))
        }
      })
      toast('设置已保存')
    })
  })
  $('#resetTexts').onclick = () => {
    textFields.forEach(([key]) => { $('#settingsForm')[`text_${key}`].value = defaults[key] })
    toast('已填入默认文字，点“保存设置”生效')
  }
}

pages.staff = async () => {
  const { staff } = await api('/api/admin/staff')
  const me = await api('/api/admin/me')
  state.stores = me.stores
  const storeName = id => state.stores.find(s => s.id === id)?.name || id
  const storeOptions = selected => state.stores.filter(s => s.active).map(s => `<option value="${h(s.id)}"${s.id === selected ? ' selected' : ''}>${h(s.name)}</option>`).join('')
  $('#main').innerHTML = `
    <div class="grid2">
      <div class="card">
        <h2>门店</h2>
        <table>${state.stores.map(s => `<tr><td>${h(s.name)}</td><td>${s.active ? '<span class="tag ok">营业</span>' : '<span class="tag">停用</span>'}</td><td><button class="btn small" data-rename-store="${h(s.id)}">改名</button>${s.id !== 'main' ? ` <button class="btn small" data-toggle-store="${h(s.id)}" data-active="${s.active}">${s.active ? '停用' : '启用'}</button>` : ''}</td></tr>`).join('')}</table>
        <form id="storeForm" class="row" style="margin-top:12px"><input name="name" placeholder="新门店名称" required /><button class="btn primary">添加门店</button></form>
      </div>
      <div class="card">
        <h2>添加收银员</h2>
        <form id="staffForm">
          <label>姓名<input name="displayName" required /></label>
          <label>用户名（登录用，字母或数字）<input name="username" required /></label>
          <label>初始密码（至少 8 位）<input name="password" type="text" required minlength="8" /></label>
          <label>所属门店<select name="storeId">${storeOptions('main')}</select></label>
          <button class="btn primary">添加</button>
        </form>
      </div>
    </div>
    <div class="card">
      <h2>账号</h2>
      <div class="table-wrap"><table><tr><th>姓名</th><th>用户名</th><th>角色</th><th>门店</th><th>状态</th><th></th></tr>
        ${staff.map(s => `<tr><td>${h(s.displayName)}</td><td>${h(s.username)}</td><td>${s.role === 'owner' ? '老板' : '收银员'}</td><td>${s.role === 'owner' ? '全部' : h(storeName(s.storeId))}</td><td>${s.active ? '<span class="tag ok">正常</span>' : '<span class="tag">停用</span>'}</td>
          <td>${s.role === 'cashier' ? `<button class="btn small" data-reset="${s.id}">重置密码</button> <button class="btn small" data-toggle-staff="${s.id}" data-active="${s.active}">${s.active ? '停用' : '启用'}</button>` : ''}</td></tr>`).join('')}
      </table></div>
    </div>`
  $('#storeForm').addEventListener('submit', event => {
    event.preventDefault()
    busy(event.submitter, async () => {
      await api('/api/admin/stores', { method: 'POST', body: formData(event.target) })
      toast('门店已添加')
      await boot()
      navigate('staff')
    })
  })
  $('#staffForm').addEventListener('submit', event => {
    event.preventDefault()
    busy(event.submitter, async () => {
      await api('/api/admin/staff', { method: 'POST', body: formData(event.target) })
      toast('收银员已添加')
      navigate('staff')
    })
  })
  $$('[data-rename-store]').forEach(button => {
    button.onclick = () => busy(button, async () => {
      const name = prompt('新的门店名称', storeName(button.dataset.renameStore))
      if (!name) return
      await api(`/api/admin/stores/${button.dataset.renameStore}`, { method: 'PUT', body: { name } })
      await boot()
      navigate('staff')
    })
  })
  $$('[data-toggle-store]').forEach(button => {
    button.onclick = () => busy(button, async () => {
      await api(`/api/admin/stores/${button.dataset.toggleStore}`, { method: 'PUT', body: { active: button.dataset.active !== 'true' } })
      await boot()
      navigate('staff')
    })
  })
  $$('[data-reset]').forEach(button => {
    button.onclick = () => busy(button, async () => {
      const password = prompt('输入新密码（至少 8 位）')
      if (!password) return
      await api(`/api/admin/staff/${button.dataset.reset}`, { method: 'PUT', body: { password } })
      toast('密码已重置')
    })
  })
  $$('[data-toggle-staff]').forEach(button => {
    button.onclick = () => busy(button, async () => {
      await api(`/api/admin/staff/${button.dataset.toggleStaff}`, { method: 'PUT', body: { active: button.dataset.active !== 'true' } })
      navigate('staff')
    })
  })
}

pages.password = async () => {
  $$('#nav [data-nav]').forEach(button => button.classList.remove('active'))
  $('#main').innerHTML = `
    <form class="card" id="pwdForm" style="max-width:420px">
      <h2>修改密码</h2>
      <label>原密码<input name="oldPassword" type="password" required autocomplete="current-password" /></label>
      <label>新密码（至少 8 位）<input name="newPassword" type="password" required minlength="8" autocomplete="new-password" /></label>
      <button class="btn primary">保存</button>
    </form>`
  $('#pwdForm').addEventListener('submit', event => {
    event.preventDefault()
    busy(event.submitter, async () => {
      await api('/api/admin/password', { method: 'POST', body: formData(event.target) })
      event.target.reset()
      toast('密码已修改')
    })
  })
}

boot()
