// 定向验证：添加面板的「协议」按 provider 事实给选项，选协议时地址联动（用户 11-25 决定）。
//
// 背景：宿主解析协议的顺序是 `request.api ?? base?.api ?? routeApi`——路由级 api 是**覆盖**
// 语义，写一种就把该路由下所有模型重指成那一种。所以：
//   - 目录内多协议家（opencode-go）必须逐协议列出，且给「默认（跟随模型）」；
//   - 目录内单协议家只读「默认」（写唯一协议会绕过目录 provider 复用）；
//   - 目录外（custom-gateway）只给宿主 supportedProtocols 的 4 种，且**不给默认**
//     （不写 api 宿主会报 route must name one）。
//   - 选协议 → API 地址自动填该协议在目录里的端点；选默认 → 清空（跟随目录）。
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
copyFileSync(process.env.CLIENT_SRC ?? join(here, '..', '..', 'lib', 'client.js'), join(here, 'client.js'))
const outDir = process.env.SHOT_DIR ?? join(tmpdir(), 'dsh-lp-protocol')
mkdirSync(outDir, { recursive: true })
const PORT = 9363
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmpdir(), 'dsh-lp-pc-' + Date.now())}`, 'about:blank',
], { stdio: 'ignore' })
const kill = () => { try { chrome.kill('SIGKILL') } catch {} }
process.on('exit', kill)
setTimeout(() => { console.log('WATCHDOG: 60s 未完成，强制退出'); process.exit(2) }, 60000)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function versionInfo() {
  for (let i = 0; i < 40; i += 1) {
    try { const res = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (res.ok) return res.json() } catch {}
    await sleep(200)
  }
  throw new Error('chrome down')
}
class Cdp {
  constructor(url) {
    this.socket = new WebSocket(url)
    this.id = 0
    this.pending = new Map()
    this.ready = new Promise((resolve) => { this.socket.onopen = () => resolve() })
    this.socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data))
      if (message.id !== undefined && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id)
        this.pending.delete(message.id)
        if (message.error !== undefined) reject(new Error(JSON.stringify(message.error)))
        else resolve(message.result)
      }
    }
  }
  send(method, params = {}) {
    this.id += 1
    const id = this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails !== undefined) throw new Error(result.exceptionDetails.text + ' ' + JSON.stringify(result.exceptionDetails.exception?.description ?? ''))
    return result.result.value
  }
}
await versionInfo()
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const cdp = new Cdp(list.find((t) => t.type === 'page').webSocketDebuggerUrl)
await cdp.ready
await cdp.send('Page.enable')
await cdp.send('Runtime.enable')
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 1200, deviceScaleFactor: 1, mobile: false })
await cdp.send('Page.navigate', { url: 'file:///' + join(here, 'harness.html').replace(/\\/g, '/') + '?addable=1' })
await sleep(1200)
if (await cdp.eval('window.__ready === true') !== true) throw new Error('harness not ready')

// 添加面板 = 含 .pv_pickBtn 的那个 .pv_pc（卡片没有供应商下拉）
const PANEL = `(function(){
  var pcs = document.querySelectorAll('.pv_pc')
  for (var i = 0; i < pcs.length; i += 1) { if (pcs[i].querySelector('.pv_pickBtn') !== null) return i }
  return -1
})()`

const checks = []
function check(name, cond, detail) {
  checks.push({ name, ok: cond === true })
  console.log((cond === true ? '  ok ' : '  FAIL ') + name + (detail !== undefined ? ' — ' + JSON.stringify(detail) : ''))
}

async function openAddPanel() {
  await cdp.eval(`(function(){ var b = document.querySelector('.pv_addBtn'); if (b !== null) b.click(); return 'ok' })()`)
  await sleep(250)
  if (await cdp.eval(PANEL) < 0) throw new Error('add panel not rendered')
}

async function pickPreset(label) {
  await cdp.eval(`(function(){
    var pi = ${PANEL}; if (pi < 0) throw new Error('no add panel')
    var panel = document.querySelectorAll('.pv_pc')[pi]
    if (panel.querySelector('.pv_pickMenu') === null) panel.querySelector('.pv_pickBtn').click()
    return 'ok'
  })()`)
  await sleep(200)
  await cdp.eval(`(function(){
    var pi = ${PANEL}; if (pi < 0) throw new Error('no add panel')
    var items = document.querySelectorAll('.pv_pc')[pi].querySelectorAll('.pv_pickMenu .pv_pickItem')
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].textContent.indexOf(${JSON.stringify(label)}) !== -1) { items[i].click(); return 'picked' }
    }
    throw new Error('preset not found: ' + ${JSON.stringify(label)})
  })()`)
  await sleep(250)
}

const PROTOCOL = `(function(){
  var pi = ${PANEL}; if (pi < 0) return JSON.stringify({ panel: false })
  var rows = document.querySelectorAll('.pv_pc')[pi].querySelectorAll('.pv_line.pv_row')
  var row = null
  for (var i = 0; i < rows.length; i += 1) {
    var sp = rows[i].querySelector('span')
    if (sp !== null && sp.textContent === '协议') { row = rows[i]; break }
  }
  if (row === null) return JSON.stringify({ row: false })
  var trig = row.querySelector('.pv_selTrigger')
  var val = row.querySelector('.pv_selValue')
  var ro = row.querySelector('span.pv_ro')
  var menu = row.querySelector('.pv_selMenu')
  var opts = []
  var optTitles = []
  if (menu !== null) {
    var os = menu.querySelectorAll('.pv_selOption')
    for (var j = 0; j < os.length; j += 1) {
      opts.push(os[j].textContent)
      optTitles.push(os[j].getAttribute('title') || '')
    }
  }
  return JSON.stringify({
    row: true,
    isSelect: trig !== null,
    triggerText: val === null ? null : val.textContent,
    triggerTitle: trig === null ? null : (trig.getAttribute('title') || ''),
    isReadonly: ro !== null,
    roText: ro === null ? null : ro.textContent,
    menuOpen: menu !== null,
    options: opts,
    optionTitles: optTitles,
  })
})()`

const URLROW = `(function(){
  var pi = ${PANEL}; if (pi < 0) return JSON.stringify({ panel: false })
  var rows = document.querySelectorAll('.pv_pc')[pi].querySelectorAll('.pv_line.pv_row')
  for (var i = 0; i < rows.length; i += 1) {
    var sp = rows[i].querySelector('span')
    if (sp !== null && sp.textContent === 'API 地址') {
      var input = rows[i].querySelector('input.pv_field')
      var ro = rows[i].querySelector('span.pv_ro')
      return JSON.stringify({
        row: true,
        isInput: input !== null,
        value: input === null ? null : input.value,
        isRo: ro !== null,
        roText: ro === null ? null : ro.textContent,
      })
    }
  }
  return JSON.stringify({ row: false })
})()`

async function proto() { return JSON.parse(await cdp.eval(PROTOCOL)) }
async function urlRow() { return JSON.parse(await cdp.eval(URLROW)) }

async function openProtocolMenu() {
  await cdp.eval(`(function(){
    var pi = ${PANEL}; var rows = document.querySelectorAll('.pv_pc')[pi].querySelectorAll('.pv_line.pv_row')
    for (var i = 0; i < rows.length; i += 1) {
      var sp = rows[i].querySelector('span')
      if (sp !== null && sp.textContent === '协议') {
        var trig = rows[i].querySelector('.pv_selTrigger')
        if (trig === null) throw new Error('protocol row is readonly')
        if (rows[i].querySelector('.pv_selMenu') === null) trig.click()
        return 'ok'
      }
    }
    throw new Error('protocol row not found')
  })()`)
  await sleep(200)
}

async function pickProtocol(label) {
  await cdp.eval(`(function(){
    var pi = ${PANEL}; var rows = document.querySelectorAll('.pv_pc')[pi].querySelectorAll('.pv_line.pv_row')
    for (var i = 0; i < rows.length; i += 1) {
      var sp = rows[i].querySelector('span')
      if (sp !== null && sp.textContent === '协议') {
        var opts = rows[i].querySelectorAll('.pv_selMenu .pv_selOption')
        for (var j = 0; j < opts.length; j += 1) {
          if (opts[j].textContent.indexOf(${JSON.stringify(label)}) !== -1) { opts[j].click(); return 'picked' }
        }
        throw new Error('option not found: ' + ${JSON.stringify(label)})
      }
    }
    throw new Error('protocol row not found')
  })()`)
  await sleep(250)
}

async function shot(name) {
  const s = await cdp.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(outDir, name), Buffer.from(s.data, 'base64'))
  console.log('  shot → ' + name)
}

console.log('== S-1 未选供应商 → 协议不显示任何默认文案（用户 11-26 报：没选供应商就冒出「默认（跟随模型）」）')
await openAddPanel()
const pUnselected = await proto()
check('未选供应商时协议是空只读', pUnselected.isReadonly === true && pUnselected.roText === '', pUnselected)
const uUnselected = await urlRow()
check('未选供应商时地址是空只读', uUnselected.isRo === true && (uUnselected.roText === '' || uUnselected.roText === null), uUnselected)
// 空只读框的高度不能塌：.pv_field 的 min-height 是内容盒语义（20+12+2=34），
// pv_fit240 一加 border-box 就变成总高 20（用户 11-26 报：竖向被压缩、框线看着不对）
const fieldHeights = JSON.parse(await cdp.eval(`(function(){
  var pi = ${PANEL}; if (pi < 0) return JSON.stringify({})
  var panel = document.querySelectorAll('.pv_pc')[pi]
  var rows = panel.querySelectorAll('.pv_line.pv_row')
  var out = {}
  for (var i = 0; i < rows.length; i += 1) {
    var sp = rows[i].querySelector('span')
    if (sp === null) continue
    var field = rows[i].querySelector('.pv_field')
    if (field !== null) out[sp.textContent] = Math.round(field.getBoundingClientRect().height)
  }
  return JSON.stringify(out)
})()`))
const heightValues = Object.keys(fieldHeights).map((k) => fieldHeights[k])
check('空只读框高度与输入框一致（34）', heightValues.length > 0 && heightValues.every((h) => h === 34), fieldHeights)

console.log('== S0 选中 opencode-go（多协议）')
await openAddPanel()
await pickPreset('OpenCode Go')
let p = await proto()
check('协议行是可点的下拉（不再只读）', p.row === true && p.isSelect === true && p.isReadonly === false, p)
check('默认显示「默认（跟随模型）」', p.triggerText === '默认（跟随模型）', p)
let u = await urlRow()
check('地址是可编辑 input（全放开）', u.isInput === true && u.isRo === false, u)
check('默认态地址为空（不写 baseURL）', u.value === '', u)
await shot('protocol-multi-default.png')

// 地址空着是目录内供应商的正常态（预设不预填 = 跟随目录），「发现模型」不能被地址空卡住
const KEY_INPUT = `(function(){ var pi = ${PANEL}; if (pi < 0) return null; return document.querySelectorAll('.pv_pc')[pi].querySelector('input[type=password]') })()`
const DISCOVER = `(function(){
  var pi = ${PANEL}; if (pi < 0) return JSON.stringify({ panel: false })
  var bs = document.querySelectorAll('.pv_pc')[pi].querySelectorAll('button')
  for (var i = 0; i < bs.length; i += 1) {
    if (bs[i].textContent === '发现模型' || bs[i].textContent === '发现中…') {
      return JSON.stringify({ found: true, disabled: bs[i].disabled, label: bs[i].textContent })
    }
  }
  return JSON.stringify({ found: false })
})()`
async function fill(expr, value) {
  return cdp.eval(`(function(){
    var el = ${expr}
    if (el === null) return 'no-input'
    var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return 'ok'
  })()`)
}

console.log('== S0b 目录内供应商：地址空也能「发现模型」')
await fill(KEY_INPUT, 'sk-test')
await sleep(250)
const disc = JSON.parse(await cdp.eval(DISCOVER))
check('发现模型按钮可点（不再要求地址）', disc.found === true && disc.disabled === false, disc)
u = await urlRow()
check('地址仍是空（跟随目录）', u.value === '', u)
await fill(KEY_INPUT, '')
await sleep(200)

console.log('== S1 展开：默认 + 该家 4 种协议')
await openProtocolMenu()
p = await proto()
check('菜单已展开', p.menuOpen === true, p)
check('共 5 项（默认 + 4 种）', p.options.length === 5, p.options)
check('第 1 项是「默认（跟随模型）」', p.options[0] === '默认（跟随模型）', p.options)
// 选项名只是简称，语义要 hover 得到（用户 11-30 批注）
check('「默认（跟随模型）」选项带悬浮说明', (p.optionTitles[0] || '').indexOf('同模型的 api') !== -1, p.optionTitles)
check('说明里不含「保存失败」这类后果文案（归未收录徽章）', (p.optionTitles[0] || '').indexOf('保存失败') === -1, p.optionTitles)
check('具体协议项不加悬浮说明', (p.optionTitles[1] || '') === '', p.optionTitles)
check('含 OpenAI Responses', p.options.some((t) => t.indexOf('OpenAI Responses') !== -1), p.options)
check('含 Google Generative AI', p.options.some((t) => t.indexOf('Google Generative AI') !== -1), p.options)
await shot('protocol-menu.png')

console.log('== S2 选 OpenAI Responses → 地址联动到该协议端点')
await pickProtocol('OpenAI Responses')
p = await proto()
check('协议显示 OpenAI Responses', p.triggerText === 'OpenAI Responses', p)
u = await urlRow()
check('地址自动填 /go/openai/v1', u.value === 'https://opencode.ai/inference/go/openai/v1', u)
await shot('protocol-responses.png')

console.log('== S3 选回「默认」→ 地址清空（跟随目录）')
await openProtocolMenu()
await pickProtocol('默认（跟随模型）')
u = await urlRow()
check('地址清空', u.value === '', u)
p = await proto()
check('协议显示「默认（跟随模型）」', p.triggerText === '默认（跟随模型）', p)
// 选中默认后收起菜单也要能 hover 出说明：说明挂在触发器上（用户 11-30 批注）
// 说明只讲「跟随模型」是什么；不收录的后果归「DSH 未收录」徽章与保存拦截文案（用户 11-30 批注）
check('选中默认时触发器也带悬浮说明', (p.triggerTitle || '') === '跟随模型：不写协议，保存时由宿主取 pi-ai 目录里同模型的 api', { triggerTitle: p.triggerTitle })

console.log('== S4 单协议家（deepseek）→ 只读显示唯一协议，不给「默认」')
await pickPreset('DeepSeek')
p = await proto()
check('协议是只读文案', p.isReadonly === true && p.isSelect === false, p)
// 「默认（跟随模型）」对单协议家是误导项（只有一种可选），直接显示那种协议（用户 11-26 批注）
check('只读文案是 OpenAI Completions', p.roText === 'OpenAI Completions', p)
// 地址也一样：协议只读时地址由目录决定，显示实际端点、框线与协议同款（不自填）
u = await urlRow()
check('地址只读显示实际端点', u.isInput === false && u.isRo === true && u.roText === 'https://api.deepseek.com/v1', u)

console.log('== S5 目录外（custom-gateway）→ 4 项、无「默认」')
await pickPreset('Custom Gateway')
p = await proto()
check('协议是可点下拉', p.isSelect === true, p)
await openProtocolMenu()
p = await proto()
check('共 4 项（宿主 supportedProtocols）', p.options.length === 4, p.options)
check('没有「默认（跟随模型）」项', p.options.every((t) => t.indexOf('默认') === -1), p.options)
check('含 OpenAI Completions', p.options.some((t) => t.indexOf('OpenAI Completions') !== -1), p.options)
check('不含 bedrock（宿主路由不了）', p.options.every((t) => t.indexOf('Bedrock') === -1), p.options)
await shot('protocol-custom.png')

console.log('== S6 旧宿主（/provider/presets 不带 apiGroups）→ 不得退化成固定 4 种')
// 用户 11-25 报「添加时协议始终四个」：宿主未重载时接口没带 apiGroups，
// 客户端必须收敛成「默认（跟随模型）」并给出原因，绝不猜成 4 种。
await cdp.send('Page.navigate', { url: 'file:///' + join(here, 'harness.html').replace(/\\/g, '/') + '?addable=1&noApiGroups=1' })
await sleep(1200)
if (await cdp.eval('window.__ready === true') !== true) throw new Error('harness not ready (noApiGroups)')
await openAddPanel()
await pickPreset('OpenCode Go')
p = await proto()
check('协议退化为只读（不是 4 项下拉）', p.isReadonly === true && p.isSelect === false, p)
check('只读文案仍是「默认（跟随模型）」', p.roText === '默认（跟随模型）', p)
const pendingTitle = await cdp.eval(`(function(){
  var pi = ${PANEL}; if (pi < 0) return null
  var rows = document.querySelectorAll('.pv_pc')[pi].querySelectorAll('.pv_line.pv_row')
  for (var i = 0; i < rows.length; i += 1) {
    var sp = rows[i].querySelector('span')
    if (sp !== null && sp.textContent === '协议') {
      var ro = rows[i].querySelector('span.pv_ro')
      return ro === null ? null : ro.title
    }
  }
  return null
})()`)
check('给出去因提示（提示重载插件）', typeof pendingTitle === 'string' && pendingTitle.indexOf('重载') !== -1, pendingTitle)
await shot('protocol-legacy-host.png')

console.log('== S7 长端点：只读地址单行截断，框高不随内容变（用户 11-26 批注）')
await cdp.send('Page.navigate', { url: 'file:///' + join(here, 'harness.html').replace(/\\/g, '/') + '?addable=1&longUrl=1' })
await sleep(1200)
if (await cdp.eval('window.__ready === true') !== true) throw new Error('harness not ready (longUrl)')
await openAddPanel()
await pickPreset('Z.ai Coding (CN)')
const longCase = JSON.parse(await cdp.eval(`(function(){
  var pi = ${PANEL}; if (pi < 0) return JSON.stringify({ panel: false })
  var rows = document.querySelectorAll('.pv_pc')[pi].querySelectorAll('.pv_line.pv_row')
  var urlRo = null, protoRo = null, urlRow = null
  for (var i = 0; i < rows.length; i += 1) {
    var sp = rows[i].querySelector('span')
    if (sp === null) continue
    if (sp.textContent === 'API 地址') { urlRow = rows[i]; urlRo = rows[i].querySelector('span.pv_ro') }
    if (sp.textContent === '协议') protoRo = rows[i].querySelector('span.pv_ro')
  }
  if (urlRo === null || protoRo === null) return JSON.stringify({ found: false, hasUrl: urlRo !== null, hasProto: protoRo !== null })
  var ur = urlRo.getBoundingClientRect()
  var pr = protoRo.getBoundingClientRect()
  var btn = urlRow === null ? null : urlRow.querySelector('button')
  var br = btn === null ? null : btn.getBoundingClientRect()
  var rr = urlRow === null ? null : urlRow.getBoundingClientRect()
  return JSON.stringify({
    found: true,
    urlHeight: Math.round(ur.height),
    protoHeight: Math.round(pr.height),
    urlWidth: Math.round(ur.width),
    rowWidth: rr === null ? null : Math.round(rr.width),
    btnRightGap: br === null || rr === null ? null : Math.round(rr.right - br.right),
    btnToUrlGap: br === null ? null : Math.round(br.left - ur.right),
    clipped: urlRo.scrollWidth > urlRo.clientWidth,
    title: urlRo.title || '',
    whiteSpace: getComputedStyle(urlRo).whiteSpace,
    text: urlRo.textContent,
  })
})()`))
check('地址只读格存在', longCase.found === true, longCase)
check('地址框高度与协议一致（单行）', Math.abs(longCase.urlHeight - longCase.protoHeight) <= 1, longCase)
check('长地址被截断（scrollWidth > clientWidth）', longCase.clipped === true, longCase)
check('title 保留完整地址', longCase.title === 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1', longCase)
check('文本不换行（nowrap）', longCase.whiteSpace === 'nowrap', longCase)
// 用户 11-26 再批注：进一步缩小地址框，但「查询配置」按钮位置不许动（仍贴行尾）
check('地址框宽度固定 300（不占满整行）', longCase.urlWidth === 300, longCase)
// 按钮在 80px 槽里右对齐：槽内左空 4px + 行 gap 10 → 离值列 14~16px
check('查询配置在按钮槽内（离值列 ≤ 20）', longCase.btnToUrlGap !== null && Math.abs(longCase.btnToUrlGap) <= 20, longCase)
await shot('protocol-long-url.png')

console.log('== S8 行内对齐：密钥/地址/协议值框同宽，查询配置与发现模型左对齐（用户 11-26 批注）')
await cdp.send('Page.navigate', { url: 'file:///' + join(here, 'harness.html').replace(/\\/g, '/') + '?addable=1' })
await sleep(1200)
if (await cdp.eval('window.__ready === true') !== true) throw new Error('harness not ready (align)')
await openAddPanel()
await pickPreset('Z.ai Coding (CN)')
const alignCase = JSON.parse(await cdp.eval(`(function(){
  var pi = ${PANEL}; if (pi < 0) return JSON.stringify({ panel: false })
  var panel = document.querySelectorAll('.pv_pc')[pi]
  var rows = panel.querySelectorAll('.pv_line.pv_row')
  function rowOf(label) {
    for (var i = 0; i < rows.length; i += 1) {
      var sp = rows[i].querySelector('span')
      if (sp !== null && sp.textContent === label) return rows[i]
    }
    return null
  }
  function btnOf(row, text) {
    if (row === null) return null
    var bs = row.querySelectorAll('button')
    for (var j = 0; j < bs.length; j += 1) if (bs[j].textContent === text) return bs[j]
    return null
  }
  var keyInput = panel.querySelector('input[type=password]')
  var urlRow = rowOf('API 地址'), protoRow = rowOf('协议')
  var urlRo = urlRow === null ? null : urlRow.querySelector('span.pv_ro')
  var protoRo = protoRow === null ? null : protoRow.querySelector('span.pv_ro')
  var discover = btnOf(rowOf('API 密钥'), '发现模型')
  var query = btnOf(urlRow, '查询配置')
  var link = panel.querySelector('a.pv_pcLink')
  if (keyInput === null || urlRo === null || protoRo === null || discover === null || query === null) {
    return JSON.stringify({ found: false })
  }
  var kr = keyInput.getBoundingClientRect(), ur = urlRo.getBoundingClientRect(), pr = protoRo.getBoundingClientRect()
  var dr = discover.getBoundingClientRect(), qr = query.getBoundingClientRect()
  var lr = link === null ? null : link.getBoundingClientRect()
  return JSON.stringify({
    found: true,
    keyWidth: Math.round(kr.width),
    urlWidth: Math.round(ur.width),
    protoWidth: Math.round(pr.width),
    protoRightDelta: Math.round(Math.abs(pr.right - ur.right)),
    keyRightDelta: Math.round(Math.abs(kr.right - ur.right)),
    btnLeftDelta: Math.round(Math.abs(qr.left - dr.left)),
    linkLeftGap: lr === null ? null : Math.round(lr.left - dr.right),
    hasLink: link !== null,
  })
})()`))
check('夹具覆盖了「获取密钥」链接', alignCase.hasLink === true, alignCase)
check('密钥框与地址框同宽', alignCase.keyWidth === alignCase.urlWidth, alignCase)
check('协议框与地址框同宽且右端对齐', alignCase.protoWidth === alignCase.urlWidth && alignCase.protoRightDelta <= 1, alignCase)
check('查询配置与发现模型左对齐', alignCase.btnLeftDelta <= 1, alignCase)
// 值列加宽到 320 后，发现模型右缘应贴到「获取密钥」左侧（用户 11-26 批注：别留一大片空白）
check('发现模型贴着获取密钥（间隙 ≤ 30）', alignCase.linkLeftGap !== null && alignCase.linkLeftGap >= 0 && alignCase.linkLeftGap <= 30, alignCase)
await shot('row-align.png')

console.log('== S10 窄行：按钮不换行、链接不截断（用户 11-26 报 qwen 的「发现模型」变两行）')
// 320 固定宽在窄面板里放不下（72+320+按钮+链接 ≈ 558 > 行宽），flex 把按钮压成两行、
// 链接压成「获取密…」。宽度降到 300，并让按钮/链接不参与压缩（值列先缩并截断）。
// 视口 override 对固定 max-width 的 #root 不生效，直接压 #root 宽度模拟窄面板。
await cdp.eval(`(function(){ var r = document.getElementById('root'); if (r !== null) r.style.maxWidth = '560px'; return 'ok' })()`)
await sleep(400)
const narrowCase = JSON.parse(await cdp.eval(`(function(){
  var pi = ${PANEL}; if (pi < 0) return JSON.stringify({ panel: false })
  var panel = document.querySelectorAll('.pv_pc')[pi]
  var rows = panel.querySelectorAll('.pv_line.pv_row')
  function rowOf(label) {
    for (var i = 0; i < rows.length; i += 1) {
      var sp = rows[i].querySelector('span')
      if (sp !== null && sp.textContent === label) return rows[i]
    }
    return null
  }
  function btnOf(row, text) {
    if (row === null) return null
    var bs = row.querySelectorAll('button')
    for (var j = 0; j < bs.length; j += 1) if (bs[j].textContent === text) return bs[j]
    return null
  }
  var keyRow = rowOf('API 密钥'), urlRow = rowOf('API 地址')
  var discover = btnOf(keyRow, '发现模型')
  var query = btnOf(urlRow, '查询配置')
  var link = panel.querySelector('a.pv_pcLink')
  var urlRo = urlRow === null ? null : urlRow.querySelector('span.pv_ro')
  if (discover === null || query === null || link === null || urlRo === null || keyRow === null) {
    return JSON.stringify({ found: false })
  }
  var kr = keyRow.getBoundingClientRect(), dr = discover.getBoundingClientRect()
  var qr = query.getBoundingClientRect(), ur = urlRo.getBoundingClientRect()
  return JSON.stringify({
    found: true,
    rowWidth: Math.round(kr.width),
    discoverHeight: Math.round(dr.height),
    discoverSingleLine: dr.height <= 40,
    linkTruncated: link.scrollWidth > link.clientWidth + 1,
    urlWidth: Math.round(ur.width),
    btnLeftDelta: Math.round(Math.abs(qr.left - dr.left)),
  })
})()`))
check('窄视口下按钮保持单行（不换行）', narrowCase.found === true && narrowCase.discoverSingleLine === true, narrowCase)
check('「获取密钥」链接不被截断', narrowCase.found === true && narrowCase.linkTruncated === false, narrowCase)
check('窄行下两个按钮仍左对齐', narrowCase.found === true && narrowCase.btnLeftDelta <= 1, narrowCase)
await shot('row-narrow.png')
await cdp.eval(`(function(){ var r = document.getElementById('root'); if (r !== null) r.style.maxWidth = ''; return 'ok' })()`)

console.log('== S11 Custom Gateway（目录外）：四个可编辑框同样宽、右端对齐（用户 11-26 批注）')
// 目录外预设的路由 ID / API 地址是可编辑 input，此前只有只读格和密钥框加了固定宽，
// 这两个仍是内容宽（≈265）→ 与其它行右端对不齐。
await pickPreset('Custom Gateway')
await sleep(250)
const gatewayCase = JSON.parse(await cdp.eval(`(function(){
  var pi = ${PANEL}; if (pi < 0) return JSON.stringify({ panel: false })
  var panel = document.querySelectorAll('.pv_pc')[pi]
  var rows = panel.querySelectorAll('.pv_line.pv_row')
  var want = ['路由 ID', 'API 密钥', 'API 地址', '协议']
  var out = {}
  var rights = []
  for (var i = 0; i < rows.length; i += 1) {
    var sp = rows[i].querySelector('span')
    if (sp === null || want.indexOf(sp.textContent) === -1) continue
    // 协议行是自绘下拉：触发器没有 pv_field 类，只有 .pv_selTrigger（几何同 pv_field）
    var field = rows[i].querySelector('.pv_field, .pv_selTrigger')
    if (field === null) continue
    var r = field.getBoundingClientRect()
    out[sp.textContent] = Math.round(r.width)
    rights.push(Math.round(r.right))
  }
  return JSON.stringify({
    widths: out,
    rightSpread: rights.length === 0 ? null : Math.max.apply(null, rights) - Math.min.apply(null, rights),
    count: rights.length,
  })
})()`))
check('四行都量到了', gatewayCase.count === 4, gatewayCase)
check('四个框同样宽（300）', Object.keys(gatewayCase.widths).every((k) => gatewayCase.widths[k] === 300), gatewayCase)
check('四个框右端对齐', gatewayCase.rightSpread !== null && gatewayCase.rightSpread <= 1, gatewayCase)
await shot('gateway-align.png')

console.log('== S12 窄面板（583）下四框仍同宽（用户 11-26 报：API 密钥框短一截）')
// 用户面板宽 583；「发现模型」+「获取密钥」都比宽面板时多占位置，
// 要确认 flex 收缩不会让密钥行单独变窄。
await cdp.eval(`(function(){ var r = document.getElementById('root'); if (r !== null) r.style.maxWidth = '583px'; return 'ok' })()`)
await sleep(400)
await pickPreset('Z.ai Coding (CN)')
await sleep(250)
const narrowWidths = JSON.parse(await cdp.eval(`(function(){
  var pi = ${PANEL}; if (pi < 0) return JSON.stringify({ panel: false })
  var panel = document.querySelectorAll('.pv_pc')[pi]
  var rows = panel.querySelectorAll('.pv_line.pv_row')
  var want = ['路由 ID', 'API 密钥', 'API 地址', '协议']
  var out = {}, rights = [], rowW = null
  for (var i = 0; i < rows.length; i += 1) {
    var sp = rows[i].querySelector('span')
    if (sp === null || want.indexOf(sp.textContent) === -1) continue
    var field = rows[i].querySelector('.pv_field, .pv_selTrigger')
    if (field === null) continue
    var r = field.getBoundingClientRect()
    out[sp.textContent] = Math.round(r.width)
    rights.push(Math.round(r.right))
    if (rowW === null) rowW = Math.round(rows[i].getBoundingClientRect().width)
  }
  return JSON.stringify({ widths: out, rightSpread: rights.length === 0 ? null : Math.max.apply(null, rights) - Math.min.apply(null, rights), rowWidth: rowW })
})()`))
check('窄面板下四框同宽', narrowWidths.rightSpread !== null && narrowWidths.rightSpread <= 1, narrowWidths)
await shot('narrow-widths.png')
await cdp.eval(`(function(){ var r = document.getElementById('root'); if (r !== null) r.style.maxWidth = ''; return 'ok' })()`)

console.log('== S9 添加块与 provider 卡片同宽（用户 11-26 批注）')
const widthCase = JSON.parse(await cdp.eval(`(function(){
  var pcs = document.querySelectorAll('.pv_pc')
  var panel = null, card = null
  for (var i = 0; i < pcs.length; i += 1) {
    if (pcs[i].querySelector('.pv_pickBtn') !== null) panel = pcs[i]
    else if (card === null && pcs[i].querySelector('.pv_pcHead') !== null) card = pcs[i]
  }
  if (panel === null || card === null) return JSON.stringify({ found: false, hasPanel: panel !== null, hasCard: card !== null })
  var pr = panel.getBoundingClientRect(), cr = card.getBoundingClientRect()
  return JSON.stringify({
    found: true,
    panelWidth: Math.round(pr.width),
    cardWidth: Math.round(cr.width),
    panelLeft: Math.round(pr.left),
    panelRight: Math.round(pr.right),
    cardLeft: Math.round(cr.left),
    cardRight: Math.round(cr.right),
    panelParent: panel.parentElement === null ? null : panel.parentElement.className,
    cardParent: card.parentElement === null ? null : card.parentElement.className,
  })
})()`))
check('添加面板与卡片同宽', widthCase.found === true && Math.abs(widthCase.panelWidth - widthCase.cardWidth) <= 1, widthCase)
check('两者左缘对齐', widthCase.found === true && Math.abs(widthCase.panelLeft - widthCase.cardLeft) <= 1, widthCase)

console.log('== S13a 目录外模型 + 路由写了 api：只标徽章、允许保存（用户 11-30 批注）')
// 夹具 ?hostMissing=1：opencode-go 的 deepseek-flash 不在宿主目录，但路由写了 api——
// 宿主按 `request.api ?? base?.api ?? routeApi` 能物化它（provider 级 baseUrl 也从目录来），
// 所以这里只该标「DSH 未收录」，不拦保存、不显示报错。
await cdp.send('Page.navigate', { url: 'file:///' + join(here, 'harness.html').replace(/\\/g, '/') + '?hostMissing=1' })
await sleep(1200)
if (await cdp.eval('window.__ready === true') !== true) throw new Error('harness not ready (hostMissing)')
await cdp.eval(`document.querySelector('.pv_pc .pv_pcHead').click()`)
await sleep(350)
await cdp.eval(`document.querySelector('.pv_pc .pv_mHead').click()`)
await sleep(350)
await cdp.eval(`(function(){
  var b = Array.from(document.querySelectorAll('button')).find(function (x) { return x.textContent === '编辑模型' })
  if (b === undefined) throw new Error('编辑模型按钮缺失')
  b.click()
  return 'ok'
})()`)
for (let i = 0; i < 20; i += 1) {
  if (await cdp.eval('document.querySelectorAll(".pv_meRow").length > 0') === true) break
  await sleep(150)
}
if (await cdp.eval('document.querySelectorAll(".pv_meRow").length > 0') !== true) throw new Error('模型编辑器没出来')
await sleep(300)
// 候选行上要有「DSH 未收录」标注（用户 11-26 批注），不用等保存才发现被拒
const missBadge = await cdp.eval(`(function(){
  var rows = Array.from(document.querySelectorAll('.pv_meRow'))
  for (var i = 0; i < rows.length; i += 1) {
    var id = (rows[i].querySelector('.pv_mId') || {}).textContent
    if (id !== 'deepseek-flash') continue
    var badge = rows[i].querySelector('.pv_hostMiss')
    return JSON.stringify({ found: badge !== null, title: badge === null ? '' : (badge.getAttribute('title') || '') })
  }
  return null
})()`)
const miss = JSON.parse(missBadge)
check('候选项标出「DSH 未收录」', miss.found === true, miss)
// 徽章的悬浮说明要讲清「怎么补救」（用户 11-30 批注）
check('徽章说明提到需要显式选择协议', miss.title.indexOf('显式选择协议') !== -1, miss)
// 路由写了 api：目录外模型也能被宿主物化 → 只标徽章，不拦保存、不显示报错
const apiPresent = JSON.parse(await cdp.eval(`(function(){
  var b = Array.from(document.querySelectorAll('.pv_meActs button')).find(function (x) { return x.textContent === '保存' })
  var note = document.querySelector('.pv_me .plan_badText')
  return JSON.stringify({
    found: b !== undefined,
    disabled: b === undefined ? null : b.disabled,
    errorText: note === null ? '' : note.textContent,
  })
})()`))
check('路由写了 api 时保存按钮可点', apiPresent.found === true && apiPresent.disabled !== true, apiPresent)
check('路由写了 api 时不显示未收录报错', apiPresent.errorText === '', apiPresent)
await cdp.eval('delete window.__lastSetModels')
await cdp.eval(`(function(){
  var b = Array.from(document.querySelectorAll('.pv_meActs button')).find(function (x) { return x.textContent === '保存' })
  b.click()
  return 'ok'
})()`)
await sleep(700)
const withApiSaved = JSON.parse(await cdp.eval(`(function(){
  return JSON.stringify({ setModels: window.__lastSetModels === undefined ? null : window.__lastSetModels })
})()`))
check('路由写了 api 时保存真的发出（未收录模型照常写入）', withApiSaved.setModels !== null, withApiSaved)
check('保存内容包含那个目录外模型', JSON.stringify(withApiSaved.setModels || {}).indexOf('deepseek-flash') !== -1, withApiSaved)
await shot('host-catalog-guard-with-api.png')

console.log('== S13b 目录外模型 + 路由没写 api：禁用保存并常驻说明（用户 11-30 批注）')
// 夹具 ?hostMissingNoApi=1：同上但把 opencode-go 的 api 删掉——只有这种路由宿主会拒
// 「needs an api」，界面才该拦。
await cdp.send('Page.navigate', { url: 'file:///' + join(here, 'harness.html').replace(/\\/g, '/') + '?hostMissingNoApi=1' })
await sleep(1200)
if (await cdp.eval('window.__ready === true') !== true) throw new Error('harness not ready (hostMissingNoApi)')
await cdp.eval(`document.querySelector('.pv_pc .pv_pcHead').click()`)
await sleep(350)
await cdp.eval(`document.querySelector('.pv_pc .pv_mHead').click()`)
await sleep(350)
await cdp.eval(`(function(){
  var b = Array.from(document.querySelectorAll('button')).find(function (x) { return x.textContent === '编辑模型' })
  if (b === undefined) throw new Error('编辑模型按钮缺失')
  b.click()
  return 'ok'
})()`)
for (let i = 0; i < 20; i += 1) {
  if (await cdp.eval('document.querySelectorAll(".pv_meRow").length > 0') === true) break
  await sleep(150)
}
await sleep(250)
const blockedState = JSON.parse(await cdp.eval(`(function(){
  var b = Array.from(document.querySelectorAll('.pv_meActs button')).find(function (x) { return x.textContent === '保存' })
  var note = document.querySelector('.pv_me .plan_badText')
  return JSON.stringify({
    found: b !== undefined,
    disabled: b === undefined ? null : b.disabled,
    title: b === undefined ? '' : (b.getAttribute('title') || ''),
    errorText: note === null ? '' : note.textContent,
  })
})()`))
check('没写 api 时未收录模型勾着 → 保存按钮禁用', blockedState.found === true && blockedState.disabled === true, blockedState)
check('按钮 title 说明为什么不能保存', blockedState.title.indexOf('未收录') !== -1, blockedState)
check('不用点保存就显示未收录提示', blockedState.errorText.indexOf('不在 DSH 内置 pi-ai 目录中') !== -1, blockedState)
check('提示里不推荐替代 id', blockedState.errorText.indexOf('当前可用') === -1, blockedState)
// 先勾一个能存的模型（取消未收录那个之后清单不能空）
await cdp.eval(`(function(){
  var rows = Array.from(document.querySelectorAll('.pv_meRow'))
  for (var i = 0; i < rows.length; i += 1) {
    var id = (rows[i].querySelector('.pv_mId') || {}).textContent
    if (id === 'kimi-k3') {
      var c = rows[i].querySelector('.pv_meCheck')
      if (c !== null && c.checked !== true) c.click()
      return 'toggled'
    }
  }
  return 'not-found'
})()`)
await sleep(300)
await cdp.eval(`(function(){
  var rows = Array.from(document.querySelectorAll('.pv_meRow'))
  for (var i = 0; i < rows.length; i += 1) {
    var id = (rows[i].querySelector('.pv_mId') || {}).textContent
    if (id === 'deepseek-flash') {
      var c = rows[i].querySelector('.pv_meCheck')
      if (c !== null && c.checked === true) c.click()
      return 'unchecked'
    }
  }
  return 'not-found'
})()`)
await sleep(300)
const unblocked = JSON.parse(await cdp.eval(`(function(){
  var b = Array.from(document.querySelectorAll('.pv_meActs button')).find(function (x) { return x.textContent === '保存' })
  var note = document.querySelector('.pv_me .plan_badText')
  return JSON.stringify({ disabled: b === undefined ? null : b.disabled, errorText: note === null ? '' : note.textContent })
})()`))
check('取消勾选未收录模型后按钮恢复可点', unblocked.disabled === false && unblocked.errorText === '', unblocked)
await cdp.eval('delete window.__lastSetModels')
await cdp.eval(`(function(){
  var b = Array.from(document.querySelectorAll('.pv_meActs button')).find(function (x) { return x.textContent === '保存' })
  b.click()
  return 'ok'
})()`)
await sleep(700)
const hostGuard = JSON.parse(await cdp.eval(`(function(){
  return JSON.stringify({ setModels: window.__lastSetModels === undefined ? null : window.__lastSetModels })
})()`))
check('取消勾选后保存真的发出（不再卡住）', hostGuard.setModels !== null, hostGuard)
await shot('host-catalog-guard.png')

console.log('== S13c 卡片协议改回「跟随模型」+ 目录外模型：保存前拦下并给可见提示（用户 11-30 批注）')
// 该路由已写 api，改回「跟随模型」等于删掉 api：目录外模型没有条目可回退，宿主必然拒绝。
// 必须前置拦下并给**看得见**的提示（原来错误落在页面底部，看起来像「点了没反应」）。
await cdp.send('Page.navigate', { url: 'file:///' + join(here, 'harness.html').replace(/\\/g, '/') + '?hostMissing=1' })
await sleep(1200)
if (await cdp.eval('window.__ready === true') !== true) throw new Error('harness not ready (s13c)')
await cdp.eval(`document.querySelector('.pv_pc .pv_pcHead').click()`)
await sleep(350)
await cdp.eval(`(function(){
  var trig = document.querySelector('.pv_pc .pv_line.pv_row .pv_selTrigger')
  if (trig === null) throw new Error('协议下拉缺失')
  trig.click()
  return 'ok'
})()`)
await sleep(250)
await cdp.eval(`(function(){
  var opts = document.querySelectorAll('.pv_selMenu .pv_selOption')
  for (var i = 0; i < opts.length; i += 1) {
    if (opts[i].textContent.indexOf('默认（跟随模型）') !== -1) { opts[i].click(); return 'picked' }
  }
  throw new Error('默认项缺失')
})()`)
await sleep(350)
const saveEditBtn = JSON.parse(await cdp.eval(`(function(){
  var b = Array.from(document.querySelectorAll('.pv_editActs button')).find(function (x) { return x.textContent === '保存修改' })
  return JSON.stringify({ found: b !== undefined })
})()`))
check('改回跟随模型后出现「保存修改」', saveEditBtn.found === true, saveEditBtn)
await cdp.eval(`(function(){
  var b = Array.from(document.querySelectorAll('.pv_editActs button')).find(function (x) { return x.textContent === '保存修改' })
  if (b !== undefined) b.click()
  return 'ok'
})()`)
await sleep(700)
const guardText = await cdp.eval(`document.body.textContent || ''`)
check('拦下并提示「这条路由含目录外模型」', guardText.indexOf('这条路由含目录外模型') !== -1, {})
await shot('card-protocol-follow-guard.png')

console.log('== S14 单协议家（zai）不标「DSH 未收录」，保存也不拦（用户 11-30 批注）')
// 夹具 ?hostMissingSingle=1 把 zai 的 glm-5.3-flash 从宿主目录删掉；zai 是单协议家，
// 宿主会用唯一协议兜底，所以既不该标徽章、也不该在保存时被拦。
await cdp.send('Page.navigate', { url: 'file:///' + join(here, 'harness.html').replace(/\\/g, '/') + '?hostMissingSingle=1' })
await sleep(1200)
if (await cdp.eval('window.__ready === true') !== true) throw new Error('harness not ready (hostMissingSingle)')
await cdp.eval(`(function(){
  var cards = document.querySelectorAll('.pv_pc')
  for (var i = 0; i < cards.length; i += 1) {
    var nm = cards[i].querySelector('.pv_pcName')
    if (nm !== null && nm.textContent === 'Z.ai Coding (CN)') { cards[i].querySelector('.pv_pcHead').click(); return 'opened' }
  }
  throw new Error('zai 卡不存在')
})()`)
await sleep(400)
await cdp.eval(`(function(){
  var cards = document.querySelectorAll('.pv_pc')
  for (var i = 0; i < cards.length; i += 1) {
    var nm = cards[i].querySelector('.pv_pcName')
    if (nm !== null && nm.textContent === 'Z.ai Coding (CN)') {
      var mh = cards[i].querySelector('.pv_mHead')
      if (mh !== null) mh.click()
      return 'ok'
    }
  }
  return 'no-card'
})()`)
await sleep(400)
await cdp.eval(`(function(){
  var b = Array.from(document.querySelectorAll('button')).find(function (x) { return x.textContent === '编辑模型' })
  if (b === undefined) throw new Error('编辑模型按钮缺失')
  b.click()
  return 'ok'
})()`)
for (let i = 0; i < 20; i += 1) {
  if (await cdp.eval('document.querySelectorAll(".pv_meRow").length > 0') === true) break
  await sleep(150)
}
await sleep(250)
const singleProto = JSON.parse(await cdp.eval(`(function(){
  return JSON.stringify({
    rows: document.querySelectorAll('.pv_meRow').length,
    badges: document.querySelectorAll('.pv_hostMiss').length,
  })
})()`))
check('单协议家编辑器没有「DSH 未收录」徽章', singleProto.rows > 0 && singleProto.badges === 0, singleProto)
await shot('single-proto-no-badge.png')
// 保存豁免不在这里点：zai 是「跟随目录」，任意改动都会先撞上既有的「自定义模型要填上下文」
// 校验（与本次改动无关）。豁免逻辑由 test/model-editor.mjs 的 isMultiProtocolHost +
// buildEditRows 用例覆盖（单协议家 hostMissing 恒 false，submit 也就不会拦）。

console.log('== S15 目录外路由按 baseURL 一对一继承目录家：协议显示与目录家一致（用户 11-30 批注）')
// zai-coding-cn-ykw 的 baseUrl 与目录里 zai-coding-cn 的端点完全相等 → 继承那家的协议形态：
// 单协议家就该像 zai 卡片一样只读显示 OpenAI Completions，不再给下拉、也不给「跟随模型」。
await cdp.send('Page.navigate', { url: 'file:///' + join(here, 'harness.html').replace(/\\/g, '/') })
await sleep(1200)
if (await cdp.eval('window.__ready === true') !== true) throw new Error('harness not ready (custom route)')
const INHERIT_PROTO = (name) => `(function(){
  var cards = document.querySelectorAll('.pv_pc')
  for (var i = 0; i < cards.length; i += 1) {
    var nm = cards[i].querySelector('.pv_pcName')
    if (nm === null || nm.textContent !== ${JSON.stringify(name)}) continue
    if (cards[i].querySelector('.pv_line.pv_row .pv_selTrigger') === null && cards[i].querySelector('.pv_line.pv_row span.pv_ro') === null) {
      cards[i].querySelector('.pv_pcHead').click()
    }
    var rows = cards[i].querySelectorAll('.pv_line.pv_row')
    for (var j = 0; j < rows.length; j += 1) {
      var sp = rows[j].querySelector('span')
      if (sp === null || sp.textContent !== '协议') continue
      var trig = rows[j].querySelector('.pv_selTrigger')
      var ro = rows[j].querySelector('span.pv_ro')
      var val = rows[j].querySelector('.pv_selValue')
      return JSON.stringify({
        row: true,
        isSelect: trig !== null,
        isReadonly: ro !== null,
        roText: ro === null ? null : ro.textContent,
        triggerText: val === null ? null : val.textContent,
      })
    }
    return JSON.stringify({ row: false })
  }
  return JSON.stringify({ card: false })
})()`
const customRow = JSON.parse(await cdp.eval(`(function(){
  var cards = document.querySelectorAll('.pv_pc')
  for (var i = 0; i < cards.length; i += 1) {
    var nm = cards[i].querySelector('.pv_pcName')
    if (nm === null || nm.textContent !== 'Zai Coding Cn Ykw') continue
    if (cards[i].querySelector('.pv_line.pv_row .pv_selTrigger') === null && cards[i].querySelector('.pv_line.pv_row span.pv_ro') === null) {
      cards[i].querySelector('.pv_pcHead').click()
    }
    return JSON.stringify({ found: true })
  }
  return JSON.stringify({ found: false })
})()`))
await sleep(400)
check('找到自定义路由卡片', customRow.found === true, customRow)
const customProto = JSON.parse(await cdp.eval(INHERIT_PROTO('Zai Coding Cn Ykw')))
check('继承到 zai 的自定义路由：协议只读显示 OpenAI Completions', customProto.isReadonly === true && customProto.isSelect !== true && customProto.roText === 'OpenAI Completions', customProto)
check('继承后的协议文案不含「跟随模型」', (customProto.roText || '').indexOf('跟随模型') === -1, customProto)
// 与目录家对照：zai 卡片自己的协议行必须是同一段文案
await cdp.eval(`(function(){
  var cards = document.querySelectorAll('.pv_pc')
  for (var i = 0; i < cards.length; i += 1) {
    var nm = cards[i].querySelector('.pv_pcName')
    if (nm === null || nm.textContent !== 'Z.ai Coding (CN)') continue
    if (cards[i].querySelector('.pv_line.pv_row span.pv_ro') === null) cards[i].querySelector('.pv_pcHead').click()
    return 'ok'
  }
  return 'no-card'
})()`)
await sleep(400)
const zaiProto = JSON.parse(await cdp.eval(INHERIT_PROTO('Z.ai Coding (CN)')))
check('自定义路由与目录家 zai 显示同一协议', zaiProto.roText === customProto.roText && zaiProto.roText !== null, { zai: zaiProto.roText, custom: customProto.roText })
await shot('custom-inherit-protocol.png')

console.log('== S15b 目录外且没写 api 的自定义路由：协议也给下拉（不放行只读「跟随模型」）')
// 老配置 / 手写 provider 可能没写 api：这种路由同样没有目录可回退，只能让用户选。
await cdp.send('Page.navigate', { url: 'file:///' + join(here, 'harness.html').replace(/\\/g, '/') + '?foreignNoApi=1' })
await sleep(1200)
if (await cdp.eval('window.__ready === true') !== true) throw new Error('harness not ready (foreignNoApi)')
const noApiRow = JSON.parse(await cdp.eval(`(function(){
  var cards = document.querySelectorAll('.pv_pc')
  for (var i = 0; i < cards.length; i += 1) {
    var nm = cards[i].querySelector('.pv_pcName')
    if (nm === null || nm.textContent !== 'My Gateway') continue
    cards[i].querySelector('.pv_pcHead').click()
    return JSON.stringify({ found: true })
  }
  return JSON.stringify({ found: false })
})()`))
await sleep(400)
check('找到无 api 的自定义路由卡片', noApiRow.found === true, noApiRow)
const noApiProto = JSON.parse(await cdp.eval(`(function(){
  var cards = document.querySelectorAll('.pv_pc')
  for (var i = 0; i < cards.length; i += 1) {
    var nm = cards[i].querySelector('.pv_pcName')
    if (nm === null || nm.textContent !== 'My Gateway') continue
    var rows = cards[i].querySelectorAll('.pv_line.pv_row')
    for (var j = 0; j < rows.length; j += 1) {
      var sp = rows[j].querySelector('span')
      if (sp === null || sp.textContent !== '协议') continue
      var trig = rows[j].querySelector('.pv_selTrigger')
      var ro = rows[j].querySelector('span.pv_ro')
      var val = rows[j].querySelector('.pv_selValue')
      return JSON.stringify({
        row: true,
        isSelect: trig !== null,
        isReadonly: ro !== null,
        roText: ro === null ? null : ro.textContent,
        triggerText: val === null ? null : val.textContent,
      })
    }
    return JSON.stringify({ row: false })
  }
  return JSON.stringify({ card: false })
})()`))
check('无 api 的自定义路由协议仍是下拉', noApiProto.isSelect === true && noApiProto.isReadonly !== true, noApiProto)
check('触发器不显示「默认（跟随模型）」', noApiProto.triggerText !== '默认（跟随模型）' && noApiProto.roText !== '默认（跟随模型）', noApiProto)
await shot('custom-route-no-api.png')

const failed = checks.filter((c) => c.ok !== true)
console.log((failed.length === 0 ? 'PASS' : 'FAIL') + ': ' + (checks.length - failed.length) + '/' + checks.length + ' 项通过'
  + (failed.length > 0 ? '；失败项：' + failed.map((c) => c.name).join(' | ') : ''))
console.log('screenshots → ' + outDir)
process.exit(failed.length === 0 ? 0 : 1)
