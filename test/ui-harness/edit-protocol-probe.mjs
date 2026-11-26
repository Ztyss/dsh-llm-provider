// 定向验证：provider 卡片就地编辑的「协议」行（用户 11-25 决定）。
//
// 与添加面板同一套事实规则，但卡片面对的是**已有配置**：
//   - 选项 = 默认 + 这家在目录里支持的协议（宿主 supportedProtocols 求交）；
//   - 单协议家也保留下拉——老路由可能写死了 api，用户要能清掉它；
//   - 选协议 → 端点联动到该协议的目录端点；选默认 → 端点清空（unset）；
//   - 保存只写改过的字段（ops 精确可比）。
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
copyFileSync(process.env.CLIENT_SRC ?? join(here, '..', '..', 'lib', 'client.js'), join(here, 'client.js'))
const outDir = process.env.SHOT_DIR ?? join(tmpdir(), 'dsh-lp-editproto')
mkdirSync(outDir, { recursive: true })
const PORT = 9364
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmpdir(), 'dsh-lp-ep-' + Date.now())}`, 'about:blank',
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
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 1400, deviceScaleFactor: 1, mobile: false })
await cdp.send('Page.navigate', { url: 'file:///' + join(here, 'harness.html').replace(/\\/g, '/') })
await sleep(1400)
if (await cdp.eval('window.__ready === true') !== true) throw new Error('harness not ready')

const checks = []
function check(name, cond, detail) {
  checks.push({ name, ok: cond === true })
  console.log((cond === true ? '  ok ' : '  FAIL ') + name + (detail !== undefined ? ' — ' + JSON.stringify(detail) : ''))
}
async function shot(name) {
  const s = await cdp.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(outDir, name), Buffer.from(s.data, 'base64'))
  console.log('  shot → ' + name)
}

// 展开第一张卡（harness 的 PLAN 第一项就是 opencode-go）
await cdp.eval(`document.querySelector('.pv_pc .pv_pcHead').click()`)
await sleep(400)

const CARD = `(function(){
  var cards = document.querySelectorAll('.pv_pc')
  for (var i = 0; i < cards.length; i += 1) {
    if (cards[i].querySelector('.pv_pcBody') === null) continue
    if (cards[i].querySelector('.pv_pickBtn') !== null) continue  // 跳过添加面板
    return i
  }
  return -1
})()`

const STATE = `(function(){
  var ci = ${CARD}; if (ci < 0) return JSON.stringify({ card: false })
  var body = document.querySelectorAll('.pv_pc')[ci].querySelector('.pv_pcBody')
  var rows = body.querySelectorAll('.pv_line.pv_row')
  var protoRow = null, urlRow = null
  for (var i = 0; i < rows.length; i += 1) {
    var sp = rows[i].querySelector('span')
    if (sp === null) continue
    if (sp.textContent === '协议') protoRow = rows[i]
    if (sp.textContent === 'API 地址') urlRow = rows[i]
  }
  var trig = protoRow === null ? null : protoRow.querySelector('.pv_selTrigger')
  var val = protoRow === null ? null : protoRow.querySelector('.pv_selValue')
  var ro = protoRow === null ? null : protoRow.querySelector('span.pv_ro')
  var menu = protoRow === null ? null : protoRow.querySelector('.pv_selMenu')
  var opts = []
  if (menu !== null) {
    var os = menu.querySelectorAll('.pv_selOption')
    for (var j = 0; j < os.length; j += 1) opts.push(os[j].textContent)
  }
  var urlInput = urlRow === null ? null : urlRow.querySelector('input.pv_field')
  return JSON.stringify({
    card: true,
    isSelect: trig !== null,
    triggerText: val === null ? null : val.textContent,
    isReadonly: ro !== null,
    menuOpen: menu !== null,
    options: opts,
    urlValue: urlInput === null ? null : urlInput.value,
    dirty: document.querySelector('.pv_editActs') !== null,
  })
})()`

async function state() { return JSON.parse(await cdp.eval(STATE)) }

async function openMenu() {
  await cdp.eval(`(function(){
    var ci = ${CARD}; var body = document.querySelectorAll('.pv_pc')[ci].querySelector('.pv_pcBody')
    var rows = body.querySelectorAll('.pv_line.pv_row')
    for (var i = 0; i < rows.length; i += 1) {
      var sp = rows[i].querySelector('span')
      if (sp !== null && sp.textContent === '协议') {
        var trig = rows[i].querySelector('.pv_selTrigger')
        if (trig === null) throw new Error('protocol row readonly')
        if (rows[i].querySelector('.pv_selMenu') === null) trig.click()
        return 'ok'
      }
    }
    throw new Error('protocol row not found')
  })()`)
  await sleep(220)
}

async function pick(label) {
  await cdp.eval(`(function(){
    var ci = ${CARD}; var body = document.querySelectorAll('.pv_pc')[ci].querySelector('.pv_pcBody')
    var rows = body.querySelectorAll('.pv_line.pv_row')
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
  await sleep(260)
}

async function save() {
  await cdp.eval(`(function(){
    var b = Array.from(document.querySelectorAll('.pv_editActs button')).find(function (x) { return x.textContent === '保存修改' })
    if (b === undefined) throw new Error('save button missing')
    b.click()
    return 'clicked'
  })()`)
  await sleep(600)
  return cdp.eval('window.__lastMutate ?? null')
}

console.log('== S0 卡片协议行 = 下拉，当前值来自路由快照')
let s = await state()
check('卡片展开', s.card === true, s)
check('协议是可点下拉', s.isSelect === true && s.isReadonly === false, s)
check('当前值 OpenAI Completions', s.triggerText === 'OpenAI Completions', s)
check('当前端点 = 路由快照', s.urlValue === 'https://opencode.ai/zen/go/v1', s)
check('没改动时无操作区', s.dirty === false, s)
await shot('card-protocol-initial.png')

console.log('== S1 展开：默认 + 该家 4 种')
await openMenu()
s = await state()
check('菜单已展开', s.menuOpen === true, s)
check('共 5 项', s.options.length === 5, s.options)
check('第 1 项是「默认（跟随模型）」', s.options[0] === '默认（跟随模型）', s.options)
check('含 OpenAI Responses', s.options.some((t) => t.indexOf('OpenAI Responses') !== -1), s.options)
await shot('card-protocol-menu.png')

console.log('== S2 选 OpenAI Responses → 端点联动')
await pick('OpenAI Responses')
s = await state()
check('协议显示 OpenAI Responses', s.triggerText === 'OpenAI Responses', s)
check('端点联动到 /go/openai/v1', s.urlValue === 'https://opencode.ai/inference/go/openai/v1', s)
check('浮出操作区', s.dirty === true, s)

console.log('== S3 保存：只写 api + baseURL 两条')
const mut = await save()
check('记到 settings/mutate 载荷', mut !== null && mut.ns === 'llm-pi-ai', mut)
const ops = mut === null ? [] : mut.ops
check('两条 op', Array.isArray(ops) && ops.length === 2, ops)
check('api 改成 openai-responses', ops.some((o) => o.op === 'set' && o.path[2] === 'api' && o.value === 'openai-responses'), ops)
check('baseURL 联动到目录端点', ops.some((o) => o.op === 'set' && o.path[2] === 'baseURL' && o.value === 'https://opencode.ai/inference/go/openai/v1'), ops)
check('路径带字段名（不整段替换）', ops.every((o) => o.path.length === 3), ops)
await shot('card-protocol-saved.png')

console.log('== S4 单协议家（zai）卡片 → 协议只读显示唯一协议，不给「默认」')
// 「默认（跟随模型）」对单协议家是误导项：目录里只有 openai-completions，选它和选协议等价，
// 而写死 api 只会丢掉目录 provider 复用（用户 11-26 批注）。
await cdp.eval(`(function(){
  window.__cardByName = function (name) {
    var cards = document.querySelectorAll('.pv_pc')
    for (var i = 0; i < cards.length; i += 1) {
      var nm = cards[i].querySelector('.pv_pcName')
      if (nm !== null && nm.textContent === name) return cards[i]
    }
    return null
  }
})()`)
// 保存后 refresh(true) 会重渲染卡片，等它落地再展开（否则点击可能落在旧节点上）
await sleep(900)
for (let attempt = 0; attempt < 3; attempt += 1) {
  const expanded = await cdp.eval(`(function(){
    var card = window.__cardByName('Z.ai Coding (CN)')
    if (card === null) throw new Error('找不到 zai 卡片')
    if (card.querySelector('.pv_pcBody') !== null) return true
    card.querySelector('.pv_pcHead').click()
    return false
  })()`)
  if (expanded === true) break
  await sleep(400)
}
const zaiProto = JSON.parse(await cdp.eval(`(function(){
  var card = window.__cardByName('Z.ai Coding (CN)')
  if (card === null) return JSON.stringify({ card: false })
  var body = card.querySelector('.pv_pcBody')
  if (body === null) return JSON.stringify({ body: false })
  var rows = body.querySelectorAll('.pv_line.pv_row')
  for (var i = 0; i < rows.length; i += 1) {
    var sp = rows[i].querySelector('span')
    if (sp !== null && sp.textContent === '协议') {
      var trig = rows[i].querySelector('.pv_selTrigger')
      var ro = rows[i].querySelector('span.pv_ro')
      return JSON.stringify({ row: true, isSelect: trig !== null, isReadonly: ro !== null, roText: ro === null ? null : ro.textContent })
    }
  }
  return JSON.stringify({ row: false })
})()`))
check('zai 协议行只读（没有下拉）', zaiProto.row === true && zaiProto.isReadonly === true && zaiProto.isSelect === false, zaiProto)
check('zai 只读文案是 OpenAI Completions', zaiProto.roText === 'OpenAI Completions', zaiProto)
const zaiUrl = JSON.parse(await cdp.eval(`(function(){
  var card = window.__cardByName('Z.ai Coding (CN)')
  var body = card.querySelector('.pv_pcBody')
  var rows = body.querySelectorAll('.pv_line.pv_row')
  for (var i = 0; i < rows.length; i += 1) {
    var sp = rows[i].querySelector('span')
    if (sp !== null && sp.textContent === 'API 地址') {
      var input = rows[i].querySelector('input.pv_field')
      var ro = rows[i].querySelector('span.pv_ro')
      return JSON.stringify({ row: true, isInput: input !== null, isRo: ro !== null, roText: ro === null ? null : ro.textContent })
    }
  }
  return JSON.stringify({ row: false })
})()`))
// 协议只读 → 地址也只读显示实际端点（用户 11-26 批注：不要「默认」占位、不许自填）
check('zai 地址只读显示实际端点', zaiUrl.isInput === false && zaiUrl.isRo === true && zaiUrl.roText === 'https://open.bigmodel.cn/api/coding/paas/v4', zaiUrl)
await shot('card-single-protocol.png')

console.log('== S5 切「默认（跟随模型）」后保存 = 两条 unset（不再被「每一项都要有值」拦）')
// 用户 11-26 报：opencode-go 改成默认后点保存没反应。根因是 validateProviderEdit 里
// 09-23 那条 mustKeep（api/baseURL 清空即拦），而「默认」的合法表达正是清空→unset。
await cdp.eval(`(function(){
  var card = window.__cardByName('OpenCode Go')
  if (card === null) throw new Error('找不到 opencode-go 卡片')
  if (card.querySelector('.pv_pcBody') === null) card.querySelector('.pv_pcHead').click()
  return 'ok'
})()`)
await sleep(450)
await cdp.eval(`(function(){
  var card = window.__cardByName('OpenCode Go')
  var body = card.querySelector('.pv_pcBody')
  if (body === null) throw new Error('opencode-go 卡片没展开')
  var rows = body.querySelectorAll('.pv_line.pv_row')
  for (var i = 0; i < rows.length; i += 1) {
    var sp = rows[i].querySelector('span')
    if (sp !== null && sp.textContent === '协议') {
      var trig = rows[i].querySelector('.pv_selTrigger')
      if (trig === null) throw new Error('opencode-go 协议行不是下拉')
      if (rows[i].querySelector('.pv_selMenu') === null) trig.click()
      return 'opened'
    }
  }
  throw new Error('protocol row not found')
})()`)
await sleep(240)
await cdp.eval(`(function(){
  var card = window.__cardByName('OpenCode Go')
  var body = card.querySelector('.pv_pcBody')
  var rows = body.querySelectorAll('.pv_line.pv_row')
  for (var i = 0; i < rows.length; i += 1) {
    var sp = rows[i].querySelector('span')
    if (sp !== null && sp.textContent === '协议') {
      var opts = rows[i].querySelectorAll('.pv_selMenu .pv_selOption')
      for (var j = 0; j < opts.length; j += 1) {
        if (opts[j].textContent.indexOf('默认（跟随模型）') !== -1) { opts[j].click(); return 'picked' }
      }
      throw new Error('default option not found')
    }
  }
  throw new Error('protocol row not found')
})()`)
await sleep(260)
await cdp.eval('delete window.__lastMutate')
await cdp.eval(`(function(){
  var card = window.__cardByName('OpenCode Go')
  var b = Array.from(card.querySelectorAll('.pv_editActs button')).find(function (x) { return x.textContent === '保存修改' })
  if (b === undefined) throw new Error('save button missing')
  b.click()
  return 'clicked'
})()`)
await sleep(700)
const mutDefault = await cdp.eval('window.__lastMutate ?? null')
const opsDefault = mutDefault === null ? [] : mutDefault.ops
check('保存成功（有 mutate 载荷）', mutDefault !== null, mutDefault)
check('两条 op', Array.isArray(opsDefault) && opsDefault.length === 2, opsDefault)
check('api 写成 unset', opsDefault.some((o) => o.op === 'unset' && o.path[2] === 'api'), opsDefault)
check('baseURL 写成 unset', opsDefault.some((o) => o.op === 'unset' && o.path[2] === 'baseURL'), opsDefault)
check('没有 set 空串', opsDefault.every((o) => o.op !== 'set' || (o.value !== '' && o.value !== undefined)), opsDefault)
await shot('card-default-unset.png')

const failed = checks.filter((c) => c.ok !== true)
console.log((failed.length === 0 ? 'PASS' : 'FAIL') + ': ' + (checks.length - failed.length) + '/' + checks.length + ' 项通过'
  + (failed.length > 0 ? '；失败项：' + failed.map((c) => c.name).join(' | ') : ''))
console.log('screenshots → ' + outDir)
process.exit(failed.length === 0 ? 0 : 1)
