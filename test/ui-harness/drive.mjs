/**
 * UI 渲染验证驱动（本机新增）：headless Chrome + CDP，把 harness.html 里的真实 lib/client.js
 * 渲染出来，按步骤点开界面并截图。
 *
 *   node test/ui-harness/drive.mjs [输出目录]
 *
 * 默认把 profile 里装好的那份 client.js 复制到 harness 目录再渲染（验证真产物）。
 * 环境变量：CLIENT_SRC 覆盖被测 client.js，CHROME 覆盖浏览器路径。
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { homedir, tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
// 默认值全部可移植：证据输出进系统临时目录，被测 client.js 取本机 profile 里装好的那份，
// 浏览器按常见安装位探测（Chrome → Edge）——不再硬编码某一台机器的路径
const outDir = process.argv[2] ?? join(tmpdir(), 'dsh-lp-evidence')
const clientSrc = process.env.CLIENT_SRC
  ?? join(homedir(), '.dsh', 'profiles', 'web', 'node_modules', '@ztyss', 'dsh-llm-provider', 'lib', 'client.js')
const chromePath = process.env.CHROME
  ?? [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].find((candidate) => candidate !== '' && existsSync(candidate))
if (chromePath === undefined || chromePath === '') throw new Error('找不到 Chrome/Edge，用 CHROME 环境变量指定浏览器路径')
if (!existsSync(clientSrc)) throw new Error(`找不到被测 client.js：${clientSrc}（用 CLIENT_SRC 指定，或先把插件装进 web profile）`)
const PORT = Number(process.env.CDP_PORT ?? 9333)

mkdirSync(outDir, { recursive: true })
copyFileSync(clientSrc, join(here, 'client.js'))
const sha = createHash('sha256').update(readFileSync(clientSrc)).digest('hex').slice(0, 16)
console.log(`被测 client.js: ${clientSrc}\n  sha256[:16]=${sha} → test/ui-harness/client.js`)

const profileDir = join(tmpdir(), `dsh-lp-chrome-${Date.now()}`)
const chrome = spawn(chromePath, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', '--allow-file-access-from-files', '--window-size=1500,1500',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profileDir}`, 'about:blank',
], { stdio: 'ignore' })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function versionInfo() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`)
      if (res.ok) return await res.json()
    } catch { /* 还没起来 */ }
    await sleep(250)
  }
  throw new Error('Chrome 没起来（CDP 端口无响应）')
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
  async waitFor(selector, timeoutMs = 10000) {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      const found = await this.eval(`document.querySelector(${JSON.stringify(selector)}) !== null`)
      if (found === true) return true
      await sleep(150)
    }
    return false
  }
  async shot(name) {
    const result = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
    const file = join(outDir, `${name}.png`)
    writeFileSync(file, Buffer.from(result.data, 'base64'))
    console.log(`  截图 → ${file}`)
    return file
  }
}

const shots = []
try {
  const version = await versionInfo()
  console.log(`浏览器: ${version.Browser}`)
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
  const page = list.find((target) => target.type === 'page')
  const cdp = new Cdp(page.webSocketDebuggerUrl)
  await cdp.ready
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  const consoleLogs = []
  cdp.socket.addEventListener('message', function (event) {
    var m = JSON.parse(String(event.data))
    if (m.method === 'Runtime.consoleAPICalled') {
      consoleLogs.push(m.params.args.map(function (a) { return a.value !== undefined ? String(a.value) : (a.description || a.type) }).join(' '))
    }
  })

  const url = 'file:///' + join(here, 'harness.html').replace(/\\/g, '/')

  // 0) providers 立即可见（用户批注）：?planDelay=1500 把 /plan/status 拖慢——
  //    页面打开即出 provider 界面（路由表骨架卡 + 添加按钮，无用量 chips，绝无整页占位）；
  //    plan 到货后用量 chips 异步补齐
  await cdp.send('Page.navigate', { url: url + '?planDelay=1500' })
  await sleep(400)
  const waitProbe = await cdp.eval(`(function () {
    var metas = document.querySelectorAll('.pv_pcMeta')
    var filled = 0
    for (var i = 0; i < metas.length; i += 1) {
      // 窗口 chip 有 label（'5h:'）；骨架态只有无 label 的名字兜底 chip，不算用量
      var labels = metas[i].querySelectorAll('.pv_chipLabel')
      for (var j = 0; j < labels.length; j += 1) if (labels[j].textContent.indexOf('5h') !== -1) { filled += 1; break }
    }
    return {
      loadingGone: document.querySelector('.pv_usageLoading') === null,
      addBtn: document.querySelector('.pv_addBtn') !== null,
      cards: document.querySelectorAll('.pv_pc').length,
      chipsFilled: filled,
    }
  })()`)
  console.log('  立即渲染探针:', JSON.stringify(waitProbe))
  if (waitProbe.loadingGone !== true || waitProbe.addBtn !== true || waitProbe.cards < 2 || waitProbe.chipsFilled !== 0) {
    throw new Error('用量未到时 provider 界面没有立即渲染：' + JSON.stringify(waitProbe))
  }
  shots.push(await cdp.shot('00-providers-first-usage-pending'))
  // 用量到货：chips 异步补齐（卡片头部出现 5h/7d/30d 窗口）
  let chipsOk = false
  for (let wi = 0; wi < 30; wi += 1) {
    chipsOk = await cdp.eval(`(function () {
      var metas = document.querySelectorAll('.pv_pcMeta')
      var filled = 0
      for (var i = 0; i < metas.length; i += 1) {
        var labels = metas[i].querySelectorAll('.pv_chipLabel')
        for (var j = 0; j < labels.length; j += 1) if (labels[j].textContent.indexOf('5h') !== -1) { filled += 1; break }
      }
      return filled >= 2
    })()`)
    if (chipsOk === true) break
    await sleep(200)
  }
  const waitDone = await cdp.eval(`({
    cards: document.querySelectorAll('.pv_pc').length,
    addBtn: document.querySelector('.pv_addBtn') !== null,
    firstChips: (document.querySelector('.pv_pcMeta') || {}).textContent || '',
  })`)
  console.log('  用量到货探针:', JSON.stringify({ chipsOk, waitDone }))
  if (chipsOk !== true || waitDone.cards < 2 || waitDone.addBtn !== true) {
    throw new Error('用量 chips 没有异步补齐：' + JSON.stringify({ chipsOk, waitDone }))
  }

  await cdp.send('Page.navigate', { url })
  await sleep(500)

  const ready = await cdp.eval('window.__ready === true')
  if (ready !== true) {
    const fatal = await cdp.eval('window.__fatal ?? document.getElementById("err").textContent')
    throw new Error(`harness 没跑起来：${fatal}`)
  }
  console.log('harness 就绪')

  // 0) /model 命令贡献的官方契约（上游 issue #7：缺 available 会让整批 / 候选、含 composer 的「＋」全废）
  const cmdContract = await cdp.eval(`(function () {
    var c = window.__commandContribution
    if (!c) return { ok: false, why: '没捕获到 /model 贡献（registerModelCommand 没注册？）' }
    var out = { name: c.name, hasAvailable: typeof c.available === 'function', cases: {} }
    if (out.hasAvailable !== true) return out
    var inputs = { nullSession: null, plain: { sessionId: 'plain-session' }, subagent: { sessionId: 'subagent-session' }, boom: { sessionId: 'boom-session' } }
    for (var key in inputs) {
      try { out.cases[key] = c.available(inputs[key]) } catch (cause) { out.cases[key] = 'THREW: ' + (cause && cause.message ? cause.message : cause) }
    }
    out.ok = out.cases.nullSession === true && out.cases.plain === true && out.cases.subagent === false && out.cases.boom === true
    return out
  })()`)
  console.log('  /model 贡献契约:', JSON.stringify(cmdContract))
  if (cmdContract.ok !== true) throw new Error('/model 贡献的 available 契约没满足（issue #7）：' + JSON.stringify(cmdContract))

  // 0b) 桥接页加载态：status 还在路上（?statusDelay=700）时切进桥接页，卡内应给「正在读取…」占位行，
  //     而不是先闪一个空框、数据到了内容再蹦出来（用户报的「每次点进都闪烁」）
  await cdp.send('Page.navigate', { url: url + '?statusDelay=700' })
  await sleep(150)
  await cdp.eval(`var t = Array.from(document.querySelectorAll('.pv_tab')).find(function (x) { return x.textContent.indexOf('pi-ai 桥接') !== -1 }); if (t) t.click();`)
  await sleep(120)
  const bridgeLoading = await cdp.eval(`(function () {
    var box = document.querySelector('.pv_pc')
    var line = box !== null ? box.querySelector('.pv_line') : null
    return {
      loadingLine: line !== null ? line.textContent : '',
      spin: box !== null && box.querySelector('.pv_spin') !== null,
      versionYet: box !== null && box.textContent.indexOf('当前 pi-ai 版本') !== -1,
    }
  })()`)
  console.log('  桥接加载态探针:', JSON.stringify(bridgeLoading))
  if (bridgeLoading.spin !== true || bridgeLoading.loadingLine.indexOf('正在读取') === -1 || bridgeLoading.versionYet !== false) {
    throw new Error('status 加载中桥接卡没有给加载占位（会闪空框）：' + JSON.stringify(bridgeLoading))
  }
  shots.push(await cdp.shot('00b-bridge-loading'))
  for (var wi = 0; wi < 30; wi += 1) {
    const done = await cdp.eval(`document.body.textContent.indexOf('当前 pi-ai 版本') !== -1`)
    if (done === true) break
    await sleep(100)
  }
  const bridgeLoaded = await cdp.eval(`({
    spinGone: document.querySelector('.pv_spin') === null,
    versionShown: document.body.textContent.indexOf('当前 pi-ai 版本') !== -1,
  })`)
  console.log('  桥接加载完成探针:', JSON.stringify(bridgeLoaded))
  if (bridgeLoaded.spinGone !== true || bridgeLoaded.versionShown !== true) {
    throw new Error('桥接卡加载完成后没有切到版本行：' + JSON.stringify(bridgeLoaded))
  }
  // 切回服务商标签，后面各步都在这张页面上进行
  await cdp.eval(`var t = Array.from(document.querySelectorAll('.pv_tab')).find(function (x) { return x.textContent === '服务商' }); if (t) t.click();`)
  await sleep(200)

  // 1) Provider 卡片（含 30d 月窗口 chip）
  await cdp.waitFor('.pv_pc')
  await cdp.eval(`document.querySelector('.pv_pc .pv_pcHead').click()`)
  await sleep(300)
  const chips = await cdp.eval(`Array.from(document.querySelectorAll('.pv_pc .pv_chipItem')).map(function (el) { return el.textContent.trim() })`)
  console.log('  卡片头部 chips:', JSON.stringify(chips))
  // 模型框保持折叠——展开是第 2 步的事；此前这里提前展开，01/02 曾截出两张逐字节相同的图
  await cdp.eval(`window.scrollTo(0, 0)`)
  shots.push(await cdp.shot('01-provider-card-30d-chip'))
  // 1b) Provider 卡就地编辑：无改动无编辑痕迹；已配置的端点/协议直接显示实际值；
  //     有草稿浮出操作区；只写改动过的字段；校验拦截；取消回落
  await cdp.waitFor('.pv_row input.pv_key')
  const edit0 = await cdp.eval(`(function () {
    var el = document.querySelector('.pv_row input[placeholder="opencode-go"]')
    var url = document.querySelector('.pv_row input[placeholder="留空回到官方默认端点"]')
    var sel = document.querySelector('.pv_selTrigger .pv_selValue')
    return {
      initial: el ? el.value : null,
      urlInitial: url ? url.value : null,
      apiInitial: sel ? sel.textContent : null,
      actsGone: document.querySelector('.pv_editActs') === null,
      noPencil: Array.from(document.querySelectorAll('.pv_metaActs button')).every(function (b) { return b.textContent !== '✎' }),
    }
  })()`)
  console.log('  就地编辑·初始:', JSON.stringify(edit0))
  // 协议文案自 09-23 起就是人类可读名（providerApiLabel），不再显示裸 api 串
  if (edit0.initial !== '' || edit0.urlInitial !== 'https://opencode.ai/zen/go/v1' || edit0.apiInitial !== 'OpenAI Completions' || edit0.actsGone !== true || edit0.noPencil !== true) {
    throw new Error('就地编辑初始态不对（已配置的端点/协议要直接显示实际值）：' + JSON.stringify(edit0))
  }

  // 密钥行：始终可编辑（密码框，占位 = 掩码）+ 保存按钮（空草稿禁用）；凭据名行不再出现。
  // 此前已配置的路由只显示掩码文本，实质改不了 key（用户报的就是它）
  const keyRow = await cdp.eval(`(function () {
    var rows = Array.from(document.querySelectorAll('.pv_pcBody .pv_row'))
    var row = rows.find(function (r) { return r.textContent.indexOf('API 密钥') !== -1 })
    if (row === undefined) return null
    var input = row.querySelector('input[type=password]')
    var btn = row.querySelector('button')
    return {
      hasPassword: input !== null,
      placeholder: input === null ? '' : input.placeholder,
      saveDisabled: btn === null ? null : btn.disabled,
      saveLabel: btn === null ? '' : btn.textContent,
      credNameRowGone: rows.every(function (r) { return r.textContent.indexOf('凭据名') === -1 }),
    }
  })()`)
  console.log('  密钥行探针:', JSON.stringify(keyRow))
  if (keyRow === null || keyRow.hasPassword !== true || keyRow.placeholder !== 'sk-****abcd'
    || keyRow.saveDisabled !== true || keyRow.saveLabel !== '保存' || keyRow.credNameRowGone !== true) {
    throw new Error('密钥行不对（要可编辑、掩码占位、空草稿禁用、无凭据名行）：' + JSON.stringify(keyRow))
  }

  // 只改显示名 → 操作区浮出（保存修改可点 + 取消 + 清空语义提示）
  await cdp.eval(`
    var el = document.querySelector('.pv_row input[placeholder="opencode-go"]')
    el.value = '我的网关'
    el.dispatchEvent(new Event('change', { bubbles: true }))
  `)
  await sleep(300)
  const edit1 = await cdp.eval(`(function () {
    var box = document.querySelector('.pv_editActs')
    if (box === null) return null
    var buttons = Array.from(box.querySelectorAll('button'))
    var cancel = buttons.find(function (b) { return b.textContent === '取消' })
    return {
      buttons: buttons.map(function (b) { return b.textContent + (b.disabled ? '(disabled)' : '') }),
      hint: (document.querySelector('.pv_editHint') || {}).textContent || '',
      hintOutsideActs: box.querySelector('.plan_note') === null,
      // 取消要贴着保存修改排（用户批注：不要右对齐，但留 8px 间距不紧贴）——
      // 取「取消」左缘与「保存修改」右缘的水平距离，落在 gap 8px 附近即算贴排
      cancelNextToSave: (function () {
        var save = buttons.find(function (b) { return b.textContent === '保存修改' })
        if (save === undefined || cancel === undefined) return false
        var gap = cancel.getBoundingClientRect().left - save.getBoundingClientRect().right
        return gap >= 4 && gap <= 16
      })(),
    }
  })()`)
  console.log('  就地编辑·草稿:', JSON.stringify(edit1))
  if (edit1 === null || JSON.stringify(edit1.buttons) !== '["保存修改","取消"]' || edit1.hint.indexOf('沿用路由 ID') === -1
    || edit1.hintOutsideActs !== true || edit1.cancelNextToSave !== true) {
    throw new Error('草稿态操作区不对（提示独立成行、取消贴排保存修改）：' + JSON.stringify(edit1))
  }
  shots.push(await cdp.shot('01b-provider-edit-dirty'))

  // 保存 → settings/mutate 只发一条 displayName 的 set（此前 undefined 字段会被误判 badApi 静默拦截）
  await cdp.eval(`
    var b = Array.from(document.querySelectorAll('.pv_editActs button')).find(function (x) { return x.textContent === '保存修改' })
    b.click()
  `)
  await sleep(500)
  const mut1 = await cdp.eval('window.__lastMutate ?? null')
  console.log('  settings/mutate 载荷:', JSON.stringify(mut1))
  const mut1Ok = mut1 !== null && mut1.ns === 'llm-pi-ai' && JSON.stringify(mut1.ops) === JSON.stringify([
    { op: 'set', path: ['providers', 'opencode-go', 'displayName'], value: '我的网关' },
  ])
  if (mut1Ok !== true) throw new Error('mutate 载荷不是「只写改动过的字段」：' + JSON.stringify(mut1))
  await sleep(300)
  if (await cdp.eval(`document.querySelector('.pv_editActs') !== null`)) throw new Error('保存成功后草稿没被丢弃（操作区还在）')

  // 校验：非法端点被拦下，不发 mutate
  await cdp.eval(`
    var el = document.querySelector('.pv_row input[placeholder="留空回到官方默认端点"]')
    el.value = 'ftp://bad.example'
    el.dispatchEvent(new Event('change', { bubbles: true }))
  `)
  await sleep(300)
  await cdp.eval(`
    var b = Array.from(document.querySelectorAll('.pv_editActs button')).find(function (x) { return x.textContent === '保存修改' })
    b.click()
  `)
  await sleep(400)
  const mutCount = await cdp.eval('(window.__mutateCalls || []).length')
  if (mutCount !== 1) throw new Error('非法端点竟然发起了 mutate（次数 ' + mutCount + '）')
  console.log('  非法端点被校验拦下，mutate 次数仍为 1')
  // 报错必须在本页看得见（提示行渲染在标签栏正下方）——此前它的唯一渲染位在桥接页 body 里，
  // 服务商页点「保存修改」像没反应一样，报错要切到桥接页才冒出来
  const noteVisible = await cdp.eval(`(function () {
    var el = document.querySelector('.pv_pageNote')
    return {
      present: el !== null,
      text: el ? el.textContent : '',
      inBody: document.body.textContent.indexOf('端点必须以') !== -1,
      underTabs: el !== null && el.previousElementSibling !== null && el.previousElementSibling.className.indexOf('pv_tabs') !== -1,
    }
  })()`)
  console.log('  校验报错本页可见:', JSON.stringify(noteVisible))
  if (noteVisible.present !== true || noteVisible.text.indexOf('端点必须以') === -1 || noteVisible.underTabs !== true) {
    throw new Error('校验报错没有在服务商页渲染出来：' + JSON.stringify(noteVisible))
  }

  // 清空已配置的端点 = 「跟随目录」（11-26 改：默认项出现后清空是显式意图，
  // 保存必须写成 unset；此前按 09-23 的「每一项都要有值」被拦下）
  await cdp.eval(`
    var el = document.querySelector('.pv_row input[placeholder="留空回到官方默认端点"]')
    el.value = ''
    el.dispatchEvent(new Event('change', { bubbles: true }))
  `)
  await sleep(300)
  await cdp.eval(`
    var b = Array.from(document.querySelectorAll('.pv_editActs button')).find(function (x) { return x.textContent === '保存修改' })
    b.click()
  `)
  await sleep(500)
  const mutCount2 = await cdp.eval('(window.__mutateCalls || []).length')
  const clearMut = await cdp.eval('(window.__mutateCalls || [])[(window.__mutateCalls || []).length - 1] || null')
  const clearOps = clearMut === null ? [] : (clearMut.ops || [])
  console.log('  清空端点 = 跟随目录:', JSON.stringify({ mutCount2: mutCount2, clearMut: clearMut }))
  if (mutCount2 !== 2 || clearOps.length !== 1 || clearOps[0].op !== 'unset' || clearOps[0].path[2] !== 'baseURL') {
    throw new Error('清空端点没有写成 unset（应允许保存 = 跟随目录）：' + JSON.stringify({ mutCount2: mutCount2, clearMut: clearMut }))
  }

  // 取消：重新造一份草稿，丢弃后字段回落（上一段保存成功已经清掉了草稿）
  await cdp.eval(`
    var el = document.querySelector('.pv_row input[placeholder="opencode-go"]')
    el.value = '临时草稿'
    el.dispatchEvent(new Event('change', { bubbles: true }))
  `)
  await sleep(250)
  await cdp.eval(`
    var b = Array.from(document.querySelectorAll('.pv_editActs button')).find(function (x) { return x.textContent === '取消' })
    b.click()
  `)
  await sleep(300)
  const edit2 = await cdp.eval(`(function () {
    return {
      actsGone: document.querySelector('.pv_editActs') === null,
      urlValue: document.querySelector('.pv_row input[placeholder="留空回到官方默认端点"]').value,
    }
  })()`)
  console.log('  就地编辑·取消:', JSON.stringify(edit2))
  if (edit2.actsGone !== true || edit2.urlValue !== 'https://opencode.ai/zen/go/v1') throw new Error('取消后没回落到原值：' + JSON.stringify(edit2))
  // 取消 = 丢弃草稿，草稿的校验报错要跟着一起清掉
  const noteGone = await cdp.eval(`document.querySelector('.pv_pageNote') === null && document.body.textContent.indexOf('端点必须以') === -1`)
  console.log('  取消后报错已清:', noteGone)
  if (noteGone !== true) throw new Error('取消后校验报错还在（报错应跟着草稿一起清）')

  // 协议下拉：已换成自绘下拉（用户批注：原生弹层与页面视觉不协调）——
  // 展开 → 选项行左对齐 + 首项（默认）+ 选中项高亮 → Escape 收起
  const selProbe = await cdp.eval(`(function () {
    var t = document.querySelector('.pv_selTrigger')
    if (t === null) return { found: false }
    t.click()
    return { found: true, label: (t.querySelector('.pv_selValue') || {}).textContent }
  })()`)
  await sleep(250)
  const selMenu = await cdp.eval(`(function () {
    var menu = document.querySelector('.pv_selMenu')
    if (menu === null) return { open: false }
    var opts = menu.querySelectorAll('.pv_selOption')
    var trg = document.querySelector('.pv_selTrigger')
    var b = trg.getBoundingClientRect()
    var m = menu.getBoundingClientRect()
    return {
      open: true,
      count: opts.length,
      firstOption: opts.length > 0 ? opts[0].textContent : '',
      firstAlign: opts.length > 0 ? getComputedStyle(opts[0]).textAlign : null,
      onCount: menu.querySelectorAll('.pv_selOptionOn').length,
      // 弹层外沿与触发器严格等宽（用户批注：下拉框和协议填写框长度未对齐）
      leftDelta: Math.round(Math.abs(m.left - b.left) * 10) / 10,
      rightDelta: Math.round(Math.abs(m.right - b.right) * 10) / 10,
      // 展开态=悬停同款 1px 深边框，不得再叠 inset（用户批注：太黑太粗）
      openShadow: getComputedStyle(trg).boxShadow,
    }
  })()`)
  await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
  await sleep(200)
  console.log('  协议下拉:', JSON.stringify(selProbe), JSON.stringify(selMenu))
  // 首项是「默认（跟随模型）」：不写 api 键，由目录模型自己的协议决定（11-25 起与添加面板同文案）
  if (selProbe.found !== true || selMenu.open !== true || selMenu.firstOption !== '默认（跟随模型）' || selMenu.firstAlign !== 'left' || selMenu.onCount !== 1) {
    throw new Error('协议自绘下拉不对：' + JSON.stringify({ selProbe: selProbe, selMenu: selMenu }))
  }
  if (selMenu.leftDelta > 0.6 || selMenu.rightDelta > 0.6 || selMenu.openShadow !== 'none') {
    throw new Error('弹层几何/展开态样式不对：' + JSON.stringify(selMenu))
  }

  // 1c) 目录外思考模型的「裸 reasoning: true」修复（用户报 step-5-preview：档位「看着配置了」、
  //     保存后模型选择器仍报 model-unavailable ... does not support reasoning effort "high"）——
  //     打开档位面板确认预填展示，然后不动任何控件直接保存，载荷必须补齐 reasoningEfforts
  const stepCard0 = await cdp.eval(`(function () {
    var names = Array.from(document.querySelectorAll('.pv_pc .pv_pcName')).map(function (x) { return x.textContent })
    var cards = document.querySelectorAll('.pv_pc')
    for (var i = 0; i < cards.length; i += 1) {
      var name = cards[i].querySelector('.pv_pcName')
      if (name !== null && name.textContent === 'StepFun Test') {
        cards[i].querySelector('.pv_pcHead').click()
        return { names: names, clicked: true, openClass: cards[i].className }
      }
    }
    return { names: names, clicked: false }
  })()`)
  console.log('  stepfun 卡头:', JSON.stringify(stepCard0))
  await sleep(400)
  const stepCard1 = await cdp.eval(`(function () {
    var cards = document.querySelectorAll('.pv_pc')
    for (var i = 0; i < cards.length; i += 1) {
      var name = cards[i].querySelector('.pv_pcName')
      if (name !== null && name.textContent === 'StepFun Test') {
        return {
          openClass: cards[i].className,
          bodyRows: cards[i].querySelectorAll('.pv_row').length,
          buttons: Array.from(cards[i].querySelectorAll('button')).map(function (x) { return x.textContent }),
        }
      }
    }
    return { found: false }
  })()`)
  console.log('  stepfun 展开后:', JSON.stringify(stepCard1))
  // 模型框独立折叠（卡片展开时默认收起）：先点「模型（N）」头展开清单页，再进勾选编辑器
  await cdp.eval(`(function () {
    var cards = document.querySelectorAll('.pv_pc')
    for (var i = 0; i < cards.length; i += 1) {
      var name = cards[i].querySelector('.pv_pcName')
      if (name === null || name.textContent !== 'StepFun Test') continue
      var b = Array.from(cards[i].querySelectorAll('button')).find(function (x) { return x.textContent.indexOf('模型（') === 0 })
      if (b !== undefined) { b.click(); return }
    }
  })()`)
  await sleep(300)
  await cdp.eval(`(function () {
    var cards = document.querySelectorAll('.pv_pc')
    for (var i = 0; i < cards.length; i += 1) {
      var name = cards[i].querySelector('.pv_pcName')
      if (name === null || name.textContent !== 'StepFun Test') continue
      var b = Array.from(cards[i].querySelectorAll('button')).find(function (x) { return x.textContent === '编辑模型' })
      if (b !== undefined) { b.click(); return }
    }
  })()`)
  const stepEditorWait = await cdp.waitFor('.pv_meRow')
  console.log('  stepfun 编辑器出现:', stepEditorWait)
  await sleep(300)
  // 打开行内面板：推理勾选态来自声明回填，档位 chips 展示预填（用户以为「已配置」的来源）
  const stepIdClick = await cdp.eval(`(function () {
    var cards = document.querySelectorAll('.pv_pc')
    for (var i = 0; i < cards.length; i += 1) {
      var name = cards[i].querySelector('.pv_pcName')
      if (name === null || name.textContent !== 'StepFun Test') continue
      var rows = cards[i].querySelectorAll('.pv_meRow')
      var idEl = cards[i].querySelector('.pv_meRow .pv_mId')
      return {
        rows: rows.length,
        idFound: idEl !== null,
        idClass: idEl !== null ? idEl.className : '',
        idText: idEl !== null ? idEl.textContent : '',
        editorOpen: cards[i].querySelector('.pv_meList') !== null,
      }
    }
    return { cardFound: false }
  })()`)
  console.log('  stepfun 卡诊断:', JSON.stringify(stepIdClick))
  if (stepIdClick.idFound === true) {
    await cdp.eval(`(function () {
      var cards = document.querySelectorAll('.pv_pc')
      for (var i = 0; i < cards.length; i += 1) {
        var name = cards[i].querySelector('.pv_pcName')
        if (name === null || name.textContent !== 'StepFun Test') continue
        var idEl = cards[i].querySelector('.pv_meRow .pv_mId')
        if (idEl !== null) { idEl.click(); return }
      }
    })()`)
  }
  await sleep(300)
  const stepPanel = await cdp.eval(`(function () {
    var panel = document.querySelector('.pv_meEditPanel')
    if (panel === null) return { open: false }
    var pool = panel.querySelector('.pv_meEffPool')
    var check = panel.querySelector('input[type=checkbox]')
    return {
      open: true,
      reasoningChecked: check !== null && check.checked === true,
      chips: pool !== null ? Array.from(pool.querySelectorAll('.pv_meCap')).map(function (x) { return x.textContent.trim() }) : [],
      on: pool !== null ? Array.from(pool.querySelectorAll('.pv_meCap.pv_meEffOn')).map(function (x) { return x.textContent.trim() }) : [],
    }
  })()`)
  console.log('  裸 reasoning 面板:', JSON.stringify(stepPanel))
  if (stepPanel.open !== true || stepPanel.reasoningChecked !== true
    || stepPanel.on.indexOf('low') === -1 || stepPanel.on.indexOf('medium') === -1 || stepPanel.on.indexOf('high') === -1) {
    throw new Error('思考档位面板没有按预填展示：' + JSON.stringify(stepPanel))
  }
  shots.push(await cdp.shot('01c-stepfun-effort-repair'))
  // 不碰任何控件：完成收面板 → 保存——载荷里必须有补齐的档位表（修复点）。
  // 保存按钮限定 .pv_meActs（编辑器操作区）：卡片的 API 密钥行也有一个「保存」
  await cdp.eval(`(function () {
    var panel = document.querySelector('.pv_meEditPanel')
    if (panel === null) return
    var b = Array.from(panel.querySelectorAll('button')).find(function (x) { return x.textContent === '完成' })
    if (b !== undefined) b.click()
  })()`)
  await sleep(200)
  const stepSaveClick = await cdp.eval(`(function () {
    var cards = document.querySelectorAll('.pv_pc')
    for (var i = 0; i < cards.length; i += 1) {
      var name = cards[i].querySelector('.pv_pcName')
      if (name === null || name.textContent !== 'StepFun Test') continue
      var acts = cards[i].querySelectorAll('.pv_meActs button')
      var texts = Array.from(acts).map(function (x) { return x.textContent + (x.disabled ? '[disabled]' : '') })
      for (var j = 0; j < acts.length; j += 1) {
        if (acts[j].textContent === '保存') { acts[j].click(); return { clicked: true, texts: texts } }
      }
      return { clicked: false, texts: texts }
    }
    return { clicked: false, card: false }
  })()`)
  console.log('  stepfun 保存点击:', JSON.stringify(stepSaveClick))
  await sleep(300)
  const stepAfterSave = await cdp.eval(`({
    toast: (document.querySelector('.pv_toast') || {}).textContent || '',
    editorStillOpen: document.querySelector('.pv_meRow') !== null,
    errorNote: (document.querySelector('.pv_me .plan_badText') || {}).textContent || '',
  })`)
  console.log('  stepfun 保存后:', JSON.stringify(stepAfterSave))
  // 模型清单保存走插件自己的 /provider/set-models（桩记在 __lastSetModels），不是 settings/mutate
  const stepMutate = await cdp.eval(`(function () {
    var m = window.__lastSetModels
    if (m === undefined || m === null) return { captured: false }
    var model = m.models && m.models[0]
    return {
      captured: true,
      providerId: m.providerId,
      efforts: model ? model.reasoningEfforts : undefined,
      compatKept: model !== undefined && model.compat !== undefined && model.compat.chatTemplateKwargs !== undefined,
      reasoningTrue: model !== undefined && model.reasoning === true,
    }
  })()`)
  console.log('  裸 reasoning 保存载荷:', JSON.stringify(stepMutate))
  if (stepMutate.captured !== true || stepMutate.providerId !== 'stepfun-test'
    || stepMutate.efforts === undefined || stepMutate.efforts.low !== 'low'
    || stepMutate.efforts.medium !== 'medium' || stepMutate.efforts.high !== 'high'
    || stepMutate.compatKept !== true || stepMutate.reasoningTrue !== true) {
    throw new Error('裸 reasoning: true 保存没补齐档位表：' + JSON.stringify(stepMutate))
  }
  // 清掉本段留下的桩记录：后面的「勾选草稿」探针断言全场此时没有任何 set-models 调用
  await cdp.eval('delete window.__lastSetModels')
  // 还原现场：卡片展开互斥（展开本卡时 opencode-go 被自动收起），后续既有探针假定
  // 「第一张卡展开、模型框收起」——先收本卡的模型框（复位编辑态）与卡片，再展开 opencode-go
  await cdp.eval(`(function () {
    var cards = document.querySelectorAll('.pv_pc')
    for (var i = 0; i < cards.length; i += 1) {
      var name = cards[i].querySelector('.pv_pcName')
      if (name === null || name.textContent !== 'StepFun Test') continue
      var mh = cards[i].querySelector('.pv_mHead')
      if (mh !== null) mh.click()
      return
    }
  })()`)
  await sleep(200)
  await cdp.eval(`(function () {
    var cards = document.querySelectorAll('.pv_pc')
    for (var i = 0; i < cards.length; i += 1) {
      var name = cards[i].querySelector('.pv_pcName')
      if (name !== null && name.textContent === 'OpenCode Go') { cards[i].querySelector('.pv_pcHead').click(); return }
    }
  })()`)
  await sleep(300)

  // 2) 模型框展开 → 先是「当前清单」只读页；点「编辑模型」才进勾选编辑器
  await cdp.eval(`document.querySelector('.pv_pc .pv_mHead').click()`)
  await sleep(300)
  await cdp.waitFor('.pv_mRow')
  const listProbe = await cdp.eval(`(function () {
    var box = document.querySelectorAll('.pv_mBox')[0]
    var head = box.querySelector('.pv_mHeadRow')
    var idCell = box.querySelector('.pv_mRow .pv_mId')
    var maxCell = box.querySelector('.pv_mRow .pv_mMax')
    return {
      listRows: box.querySelectorAll('.pv_mRow').length,
      listHead: head !== null,
      editBtn: Array.from(box.querySelectorAll('button')).some(function (b) { return b.textContent === '编辑模型' }),
      editorHidden: document.querySelector('.pv_meRow') === null,
      // 列改版：不放名称列，补最大输出列（表头 + 数据行都在）
      noNameCol: box.querySelector('.pv_mName') === null && head.textContent.indexOf('名称') === -1,
      maxCol: head.textContent.indexOf('最大输出') !== -1,
      maxShown: maxCell !== null && maxCell.textContent !== '',
      // 模型 ID 超长时单行省略号截断（完整 ID 走 title 悬停）——绝不换行挤高行、更不叠到徽标上
      idTruncates: idCell !== null && getComputedStyle(idCell).whiteSpace === 'nowrap' && getComputedStyle(idCell).textOverflow === 'ellipsis',
      // 「编辑模型」按钮与模型框下边框留了呼吸距
      btnBreath: (function () {
        var row = box.querySelector('.pv_mEditRow')
        var boxRect = box.getBoundingClientRect()
        var btn = row !== null ? row.querySelector('button') : null
        if (row === null || btn === null) return false
        return boxRect.bottom - btn.getBoundingClientRect().bottom >= 8
      })(),
    }
  })()`)
  console.log('  清单页探针:', JSON.stringify(listProbe))
  if (listProbe.listRows === 0 || listProbe.listHead !== true || listProbe.editBtn !== true || listProbe.editorHidden !== true
    || listProbe.noNameCol !== true || listProbe.maxCol !== true || listProbe.maxShown !== true || listProbe.idTruncates !== true || listProbe.btnBreath !== true) {
    throw new Error('清单页结构没满足（只读清单 + 编辑模型 + 列改版 + ID 截断 + 按钮呼吸距）：' + JSON.stringify(listProbe))
  }
  shots.push(await cdp.shot('02-model-list-page'))
  await cdp.eval(`
    var b = Array.from(document.querySelectorAll('.pv_mBox')[0].querySelectorAll('button')).find(function (x) { return x.textContent === '编辑模型' })
    b.click()
  `)
  await cdp.waitFor('.pv_meRow')
  const editorProbe = await cdp.eval(`(function () {
    var rows = Array.from(document.querySelectorAll('.pv_meRow'))
    var checkedIds = rows.filter(function (el) { return el.querySelector('.pv_meCheck').checked })
      .map(function (el) { return (el.querySelector('.pv_mId') || {}).textContent })
    function aligned() {
      var head = document.querySelector('.pv_meHeadRow')
      if (head === null || rows.length === 0) return false
      // 新 ✕ 规则下已知行没有第 6 列（✕），只比较两侧行都存在的前 N 列
      var n = Math.min(head.children.length, rows[0].children.length)
      if (n === 0) return false
      for (var i = 0; i < n; i += 1) {
        if (Math.abs(head.children[i].getBoundingClientRect().left - rows[0].children[i].getBoundingClientRect().left) > 1.5) return false
      }
      return true
    }
    return {
      rows: rows.length,
      ids: rows.map(function (el) { return (el.querySelector('.pv_mId') || {}).textContent }),
      colhead: document.querySelector('.pv_meHeadRow') !== null,
      noConfigBtn: document.querySelector('.pv_meOpen') === null,
      // 自定义行也只读：编辑器里没有任何输入框，也没有「自定义」徽标（用户要求）
      allRowsReadOnly: document.querySelectorAll('.pv_meNum').length === 0,
      noCustomBadge: (function () {
        var texts = Array.from(document.querySelectorAll('.pv_me .pv_capDeclared')).map(function (el) { return el.textContent })
        return texts.indexOf('自定义') === -1
      })(),
      // 长 ID 单行省略号截断（v0.1.1 的「换行完整可见」按用户反馈改成截断：省略号好过挤高行/叠徽标）
      idTruncates: rows.length > 0 && (function () {
        var el = rows[0].querySelector('.pv_mId')
        var s = getComputedStyle(el)
        return s.whiteSpace === 'nowrap' && s.textOverflow === 'ellipsis'
      })(),
      noFilter: document.querySelector('.pv_mFilter') === null,
      // ✕ 只给「pi-ai 目录之外」的行：夹具里 deepseek-flash 的详情是 declared 兜底（pi-ai
      // 目录没收录这个 id）→ 必须有 ✕；kimi-k3 / glm-5.3 是 pi-ai 自带（source:'pi-ai'）→
      // 无 ✕（用户要求：目录里没有的模型就该能删，目录自带的取消勾选即可）
      delRows: rows.filter(function (el) { return el.querySelector('.pv_iconBtn') !== null })
        .map(function (el) { return (el.querySelector('.pv_mId') || {}).textContent }),
      delOnlyDeclared: (function () {
        var dels = rows.filter(function (el) { return el.querySelector('.pv_iconBtn') !== null })
          .map(function (el) { return (el.querySelector('.pv_mId') || {}).textContent })
        return JSON.stringify(dels) === '["deepseek-flash"]'
      })(),
      // 全选框与「模型 ID」文字的对齐：垂直中心偏差 ≤2px，且与数据行勾选框左缘对齐 ≤2px
      headCheckAligned: (function () {
        var headCheck = document.querySelector('.pv_meHeadRow input.pv_meCheck')
        var headId = document.querySelectorAll('.pv_meHeadRow > span')[1]
        var rowCheck = document.querySelector('.pv_meRow .pv_meCheck')
        if (headCheck === null || headId === undefined || headId === null || rowCheck === null) return false
        var hc = headCheck.getBoundingClientRect()
        var hi = headId.getBoundingClientRect()
        var rc = rowCheck.getBoundingClientRect()
        var dv = Math.abs((hc.top + hc.bottom) / 2 - (hi.top + hi.bottom) / 2)
        var dh = Math.abs(hc.left - rc.left)
        return dv <= 2 && dh <= 2
      })(),
      // 名称列删除：无 .pv_meName，表头 6 列
      noNameCol: document.querySelector('.pv_meName') === null && document.querySelectorAll('.pv_meHeadRow > span').length === 6,
      // 只预勾 settings.yaml 声明过的模型（夹具里 opencode-go 只声明 deepseek-flash）
      declaredOnly: JSON.stringify(checkedIds) === '["deepseek-flash"]',
      // 不再显示「已勾 N / M」计数器
      noCounter: document.querySelector('.pv_me .pv_push') === null,
      // 旧的「加一行」内联输入已移除
      noInlineAdd: document.querySelector('.pv_me input[placeholder^="自定义模型 ID"]') === null,
      // 目录已知模型的上下文/最大输出两列都有值；自定义行（有 ✕ 的声明行 deepseek-flash）同样有值
      ctxMaxShown: rows.length > 0 && rows.every(function (el) {
        return (el.querySelector('.pv_mCtx') || {}).textContent !== '' && (el.querySelector('.pv_mMax') || {}).textContent !== ''
      }),
      // 表头与数据行逐列对齐（每列左缘偏差 ≤1.5px）
      colAligned: aligned(),
    }
  })()`)
  console.log('  清单探针:', JSON.stringify(editorProbe))
  if (editorProbe.rows === 0 || editorProbe.colhead !== true || editorProbe.noConfigBtn !== true || editorProbe.allRowsReadOnly !== true || editorProbe.noCustomBadge !== true || editorProbe.idTruncates !== true || editorProbe.noFilter !== true || editorProbe.delOnlyDeclared !== true || editorProbe.headCheckAligned !== true || editorProbe.noNameCol !== true || editorProbe.declaredOnly !== true || editorProbe.noCounter !== true || editorProbe.noInlineAdd !== true || editorProbe.ctxMaxShown !== true || editorProbe.colAligned !== true) {
    const cardCensus = await cdp.eval(`(function () {
      var out = []
      var cards = document.querySelectorAll('.pv_pc')
      for (var i = 0; i < cards.length; i += 1) {
        out.push({
          i: i,
          name: (cards[i].querySelector('.pv_pcName') || {}).textContent,
          open: cards[i].className.indexOf('pv_pcOpen') !== -1,
          meRows: cards[i].querySelectorAll('.pv_meRow').length,
          mRows: cards[i].querySelectorAll('.pv_mRow').length,
        })
      }
      return out
    })()`)
    throw new Error('模型清单结构没满足：' + JSON.stringify(editorProbe) + ' 卡片普查：' + JSON.stringify(cardCensus))
  }
  shots.push(await cdp.shot('02b-model-list-editor'))

  // 2a0) 点击目录外模型的 ID → 行内编辑面板：预填原值 → 改最大输出 → 完成收起（草稿态）
  await cdp.eval(`
    var first = document.querySelector('.pv_meRow')
    first.querySelector('.pv_mIdEdit').click()
  `)
  await cdp.waitFor('.pv_meEditPanel')
  const panelProbe = await cdp.eval(`(function () {
    var panel = document.querySelector('.pv_meEditPanel')
    var texts = Array.from(panel.querySelectorAll('input[type=text]'))
    var caps = Array.from(panel.querySelectorAll('.pv_meCap input'))
    return {
      id: texts[0].value,      // [0]=模型 ID（用户批注：ID 也要可改）
      name: texts[1].value,
      ctx: texts[2].value,
      max: texts[3].value,
      visionOn: caps[0].checked,
      reasonOn: caps[1].checked,
      piAiRowClickable: (function () {
        var kimi = Array.from(document.querySelectorAll('.pv_meRow')).find(function (el) { return el.textContent.indexOf('kimi-k3') !== -1 })
        return kimi !== undefined && kimi.querySelector('.pv_mIdEdit') !== null
      })(),
    }
  })()`)
  console.log('  行内编辑探针:', JSON.stringify(panelProbe))
  if (panelProbe.id !== 'deepseek-flash' || panelProbe.name !== 'DeepSeek V4.1 Flash' || panelProbe.ctx !== '1000000' || panelProbe.max !== '384000'
    || panelProbe.visionOn !== true || panelProbe.reasonOn !== true || panelProbe.piAiRowClickable !== false) {
    throw new Error('行内编辑面板没按预期预填：' + JSON.stringify(panelProbe))
  }
  // 面板「测试」：验证端点真的在供这个模型（与添加模型表单同款，走 /provider/test-model）
  await cdp.eval(`
    var b = Array.from(document.querySelectorAll('.pv_meEditPanel button')).find(function (x) { return x.textContent === '测试' })
    b.click()
  `)
  await sleep(500)
  const panelTest = await cdp.eval(`(function () {
    var panel = document.querySelector('.pv_meEditPanel')
    return {
      msg: panel === null ? '' : panel.textContent,
      recorded: window.__lastTestModel ?? null,
    }
  })()`)
  console.log('  面板测试探针:', JSON.stringify(panelTest))
  // 实连语义：结果 = 「✓ 连通正常 · <id> · <耗时>ms」（桩固定回 latencyMs:812）
  // opencode-go 特例：宿主探测被 400 拒 → 退回清单校验（桩返回清单形状）
  if (panelTest.msg.indexOf('清单校验：端点共 2 个模型，包含 deepseek-flash') === -1 || panelTest.recorded === null
    || panelTest.recorded.modelId !== 'deepseek-flash' || panelTest.recorded.providerId !== 'opencode-go') {
    throw new Error('行内编辑面板测试按钮没按预期工作：' + JSON.stringify(panelTest))
  }
  await cdp.eval(`
    var texts = Array.from(document.querySelectorAll('.pv_meEditPanel input[type=text]'))
    var set = function (el, v) { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })) }
    set(texts[3], '200000')   // [0]=模型 ID [1]=显示名 [2]=上下文 [3]=最大输出
    var done = Array.from(document.querySelectorAll('.pv_meEditPanel button')).find(function (b) { return b.textContent === '完成' })
    done.click()
  `)
  await sleep(300)
  const editedCell = await cdp.eval(`(function () {
    var row = Array.from(document.querySelectorAll('.pv_meRow'))[0]
    return {
      panelGone: document.querySelector('.pv_meEditPanel') === null,
      maxCell: (row.querySelector('.pv_mMax') || {}).textContent,
    }
  })()`)
  console.log('  行内编辑改参:', JSON.stringify(editedCell))
  if (editedCell.panelGone !== true || editedCell.maxCell !== '200K') throw new Error('行内编辑改参没生效：' + JSON.stringify(editedCell))
  shots.push(await cdp.shot('02b1-model-inline-edited'))

  // 2b2) 模型 ID 也可改（用户批注）：改名进草稿、面板跟随不收起、重名要拦（含目录内条目）
  await cdp.eval(`
    var b = Array.from(document.querySelectorAll('.pv_meRow'))[0].querySelector('.pv_mIdEdit')
    b.click()
  `)
  await sleep(300)
  await cdp.eval(`
    var texts = Array.from(document.querySelectorAll('.pv_meEditPanel input[type=text]'))
    var set = function (el, v) { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })) }
    set(texts[0], 'kimi-k3')   // 撞已有条目 → 必须被拦
  `)
  await sleep(300)
  const dupProbe = await cdp.eval(`(function () {
    var line = document.querySelector('.pv_meTestLine')
    return { blocked: line !== null && line.textContent.indexOf('已存在') !== -1 }
  })()`)
  console.log('  ID 查重探针:', JSON.stringify(dupProbe))
  if (dupProbe.blocked !== true) throw new Error('改 ID 没有拦截重名：' + JSON.stringify(dupProbe))
  await cdp.eval(`
    var texts = Array.from(document.querySelectorAll('.pv_meEditPanel input[type=text]'))
    var set = function (el, v) { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })) }
    set(texts[0], 'deepseek-flash-v2')   // 合法改名
  `)
  await sleep(300)
  const renameProbe = await cdp.eval(`(function () {
    var row = Array.from(document.querySelectorAll('.pv_meRow'))[0]
    var panel = document.querySelector('.pv_meEditPanel')
    var inputs = panel === null ? [] : Array.from(panel.querySelectorAll('input[type=text]'))
    return {
      rowId: (row.querySelector('.pv_mId') || {}).textContent,
      panelOpen: panel !== null,
      idField: inputs.length > 0 ? inputs[0].value : '',
    }
  })()`)
  console.log('  ID 改名探针:', JSON.stringify(renameProbe))
  if (renameProbe.rowId !== 'deepseek-flash-v2' || renameProbe.panelOpen !== true || renameProbe.idField !== 'deepseek-flash-v2') {
    throw new Error('改 ID 没生效或面板没收住：' + JSON.stringify(renameProbe))
  }
  shots.push(await cdp.shot('02b2-model-id-renamed'))
  // 改回原名，保持后续步骤的草稿基线（deepseek-flash + kimi-k3 + my-custom）
  await cdp.eval(`
    var texts = Array.from(document.querySelectorAll('.pv_meEditPanel input[type=text]'))
    var set = function (el, v) { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })) }
    set(texts[0], 'deepseek-flash')
  `)
  await sleep(300)
  const revertProbe = await cdp.eval(`(function () {
    var row = Array.from(document.querySelectorAll('.pv_meRow'))[0]
    return { rowId: (row.querySelector('.pv_mId') || {}).textContent }
  })()`)
  console.log('  ID 还原探针:', JSON.stringify(revertProbe))
  if (revertProbe.rowId !== 'deepseek-flash') throw new Error('ID 改回失败：' + JSON.stringify(revertProbe))
  await cdp.eval(`
    var done = Array.from(document.querySelectorAll('.pv_meEditPanel button')).find(function (b) { return b.textContent === '完成' })
    done.click()
  `)
  await sleep(200)

  // 2mid) 表头复选框 = 一键全选 / 全不选（用户要求）。全不选后手动把 deepseek-flash 勾回来，
  //       保持后续步骤的草稿基线（deepseek-flash + kimi-k3 + my-custom）。
  await cdp.eval(`
    var head = document.querySelector('.pv_meHeadRow input.pv_meCheck')
    head.click()
  `)
  await sleep(300)
  const allSel = await cdp.eval(`(function () {
    var boxes = document.querySelectorAll('.pv_meRow .pv_meCheck')
    var all = true
    for (var i = 0; i < boxes.length; i += 1) if (boxes[i].checked !== true) all = false
    return { all: all, hint: (document.querySelector('.pv_hint') || {}).textContent || '' }
  })()`)
  console.log('  一键全选探针:', JSON.stringify(allSel))
  if (allSel.all !== true || allSel.hint.indexOf('3') === -1) throw new Error('一键全选没生效：' + JSON.stringify(allSel))
  await cdp.eval(`
    var head = document.querySelector('.pv_meHeadRow input.pv_meCheck')
    head.click()
  `)
  await sleep(300)
  await cdp.eval(`
    document.querySelectorAll('.pv_meRow .pv_meCheck')[0].click()
  `)
  await sleep(300)
  const afterUnsel = await cdp.eval(`(function () {
    var boxes = document.querySelectorAll('.pv_meRow .pv_meCheck')
    var states = []
    for (var i = 0; i < boxes.length; i += 1) states.push(boxes[i].checked)
    return { states: states, first: boxes[0].checked }
  })()`)
  console.log('  一键全不选探针:', JSON.stringify(afterUnsel))
  // 全不选后重新勾回 deepseek-flash（恢复后续步骤的草稿基线）：期望恰好 [true,false,false]
  if (JSON.stringify(afterUnsel.states) !== JSON.stringify([true, false, false]) || afterUnsel.first !== true) throw new Error('一键全不选没生效：' + JSON.stringify(afterUnsel))

  // 2pre) 勾上一个未配置的目录模型：只改草稿，不落盘（此前版本是即时写入，用户要求改回草稿制）。
  //       放在「添加模型」之前：此时草稿里还没有自定义行，保存载荷就是干净的「原清单 + 新勾的这条」
  //       （两步分开点，同一 eval 里连点会命中重渲染前的旧闭包——真实 UI 的两次点击在不同任务里）
  await cdp.eval(`
    var boxes = document.querySelectorAll('.pv_meRow .pv_meCheck');
    boxes[1].click();
  `)
  await sleep(400)
  const instant = await cdp.eval('window.__lastSetModels ?? null')
  const kimiChecked = await cdp.eval(`document.querySelectorAll('.pv_meRow .pv_meCheck')[1].checked`)
  console.log('  勾选草稿探针:', JSON.stringify({ noWrite: instant === null, kimiChecked: kimiChecked }))
  if (instant !== null || kimiChecked !== true) throw new Error('勾选居然落盘了或没勾上：' + JSON.stringify({ instant: instant, kimiChecked: kimiChecked }))

  // 2a) 「添加模型」表单：空 ID 报错 → 填全参数 → 行追加（草稿态，保存才落盘）
  await cdp.eval(`
    var b = Array.from(document.querySelectorAll('.pv_meActs button')).find(function (x) { return x.textContent === '添加模型' })
    b.click()
  `)
  await cdp.waitFor('.pv_meForm')
  await cdp.eval(`
    var add = Array.from(document.querySelectorAll('.pv_meForm button')).find(function (x) { return x.textContent === '添加' })
    add.click()
  `)
  await sleep(300)
  const emptyErr = await cdp.eval(`(document.querySelector('.pv_me .plan_badText') || {}).textContent || ''`)
  if (emptyErr === '') throw new Error('空 ID 没有报错')
  // 上下文留空（最小档默认：已知模型里最小的窗口 1000000）、最大输出显式填 100000（显式值优先）、
  // 勾视觉 + 推理——后面的 set-models 载荷断言同时钉住默认值 / 显式值 / 推理三条路径
  await cdp.eval(`
    var q = function (sel) { return document.querySelector('.pv_meForm ' + sel) }
    var set = function (el, v) { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })) }
    set(q('input[placeholder="目录里没有的自定义 ID"]'), 'my-custom')
    set(q('input[placeholder="留空则同模型 ID"]'), 'My Custom')
    var texts = document.querySelectorAll('.pv_meForm input[type=text]')
    set(texts[3], '100000')
    var caps = document.querySelectorAll('.pv_meFormCaps label input')
    caps[0].click()
    caps[1].click()
  `)
  await sleep(300)
  // 「测试」：像添加供应商一样，保存前先验证端点供这个模型（桩固定返回 served:true）
  await cdp.eval(`
    var b = Array.from(document.querySelectorAll('.pv_meForm button')).find(function (x) { return x.textContent === '测试' })
    b.click()
  `)
  await sleep(400)
  const testProbe = await cdp.eval(`(function () {
    var lines = Array.from(document.querySelectorAll('.pv_me .pv_line'))
    var msg = lines.length > 0 ? lines[lines.length - 1].textContent : ''
    return { msg: msg, recorded: window.__lastTestModel ?? null }
  })()`)
  console.log('  测试按钮探针:', JSON.stringify(testProbe))
  if (testProbe.msg.indexOf('清单校验：端点共 2 个模型，包含 my-custom') === -1 || testProbe.recorded === null
    || testProbe.recorded.modelId !== 'my-custom' || testProbe.recorded.providerId !== 'opencode-go') {
    throw new Error('测试按钮没有按预期工作：' + JSON.stringify(testProbe))
  }
  shots.push(await cdp.shot('02a1-add-model-form'))
  await cdp.eval(`
    var add = Array.from(document.querySelectorAll('.pv_meForm button')).find(function (x) { return x.textContent === '添加' })
    add.click()
  `)
  await sleep(400)
  const addProbe = await cdp.eval(`(function () {
    var rows = Array.from(document.querySelectorAll('.pv_meRow'))
    var last = rows[rows.length - 1]
    return {
      rows: rows.length,
      lastId: (last.querySelector('.pv_mId') || {}).textContent,
      lastEnabled: last.querySelector('.pv_meCheck').checked,
      lastHasDel: last.querySelector('.pv_iconBtn') !== null,
      lastReasoning: last.querySelector('.pv_capReason') !== null,
      readOnly: document.querySelectorAll('.pv_meNum').length === 0,
      formClosed: document.querySelector('.pv_meForm') === null,
    }
  })()`)
  console.log('  添加模型探针:', JSON.stringify(addProbe))
  if (addProbe.rows !== 4 || addProbe.lastId !== 'my-custom' || addProbe.lastEnabled !== true || addProbe.lastHasDel !== true || addProbe.lastReasoning !== true || addProbe.readOnly !== true || addProbe.formClosed !== true) {
    throw new Error('添加模型表单没按预期追加行：' + JSON.stringify(addProbe))
  }
  shots.push(await cdp.shot('02c-model-added'))

  // 2b+) 添加自定义条目后点「保存」才落盘：勾选 / ✕ / 添加模型都是草稿操作，保存 = 修改整个清单。
  //      「保存」按钮右对齐（用户要求）；「还原清单」按钮已删（用户要求）；
  //      按钮行与模型框下边框留呼吸距 ≥8px（与「编辑模型」按钮同等待遇）。
  const saveProbe = await cdp.eval(`(function () {
    var acts = document.querySelector('.pv_meActs')
    var save = null
    var names = []
    Array.from(acts.querySelectorAll('button')).forEach(function (b) {
      names.push(b.textContent)
      if (b.textContent === '保存') save = b
    })
    var rightGap = null
    var breath = null
    if (save !== null) {
      rightGap = Math.abs(acts.getBoundingClientRect().right - save.getBoundingClientRect().right)
      var box = save.closest('.pv_mBox')
      if (box !== null) breath = box.getBoundingClientRect().bottom - acts.getBoundingClientRect().bottom
    }
    return { names: names, saveFound: save !== null, rightGap: rightGap, noRevert: names.indexOf('还原清单') === -1, breath: breath }
  })()`)
  console.log('  保存按钮探针:', JSON.stringify(saveProbe))
  if (saveProbe.saveFound !== true || saveProbe.rightGap > 2 || saveProbe.noRevert !== true || saveProbe.breath === null || saveProbe.breath < 8) {
    throw new Error('保存按钮没右对齐、还原清单还在、或按钮行没留呼吸距：' + JSON.stringify(saveProbe))
  }
  await cdp.eval('delete window.__lastSetModels')
  await cdp.eval(`
    var n = Array.from(document.querySelectorAll('.pv_meActs button')).find(function (b) { return b.textContent === '保存' });
    n.click();
  `)
  await sleep(600)
  const payload = await cdp.eval('window.__lastSetModels ?? null')
  console.log('  set-models 载荷:', JSON.stringify(payload))
  // 11-26 起：目录内**多协议** provider 加自定义模型（不在 DSH 内置 pi-ai 目录中）会在保存前
  // 被拦下——真实宿主同样会拒（route api 不唯一时它没法给目录外模型定协议）。这里两种结局
  // 都接受：拦下则断言提示文案；放行（夹具放宽时）则断言载荷构造。
  if (payload === null) {
    const guardText = await cdp.eval(`(document.querySelector('.pv_me') || {}).textContent || ''`)
    console.log('  保存被宿主目录校验拦下:', guardText.indexOf('不在 DSH 内置 pi-ai 目录中') !== -1)
    if (guardText.indexOf('不在 DSH 内置 pi-ai 目录中') === -1) {
      throw new Error('保存既没发请求也没给出宿主目录提示：' + guardText)
    }
  } else {
    const payloadOk = payload.providerId === 'opencode-go' && JSON.stringify(payload.models) === JSON.stringify([
      { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 1000000, maxTokens: 200000, input: ['text', 'image'], reasoningEfforts: { low: 'low', high: 'high', max: 'max' } },
      { id: 'kimi-k3' },
      // 添加表单勾推理 → 物化默认阶梯 low/medium/high（用户批注：自定义档位进 UI，不手写 yaml）
      { id: 'my-custom', name: 'My Custom', contextWindow: 1000000, maxTokens: 100000, input: ['text', 'image'], reasoning: true, reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' } },
    ])
    if (payloadOk !== true) throw new Error('勾选保存载荷不对（行内编辑覆盖 + reasoningEfforts 原样保留 + 已知只写 id + 自定义全参数含推理）：' + JSON.stringify(payload))
  }
  shots.push(await cdp.shot('03-model-list-saved-toast'))

  // 2d) 跟随目录的 provider（夹具里 zai 没配 models）：编辑器必须把目录里的模型全部预勾——
  //     此前这种情况一个都不勾，用户会以为已启用的模型没启用（深度求索官方路由报的就是它）
  //
  // 定位必须按卡片名，不能用「最后一张卡」：夹具 09-28 追加了 zai-coding-cn-ykw（custom 路由，
  // 手填 2 个模型）之后，最后一张卡不再是注释里那张「没配 models」的（历史漂移：
  // 期望 2 行/实际 4 行、checked 从目录模型变成手填模型）。
  await cdp.eval(`
    window.__cardByName = function (name) {
      var cards = document.querySelectorAll('.pv_pc')
      for (var i = 0; i < cards.length; i += 1) {
        var nm = cards[i].querySelector('.pv_pcName')
        if (nm !== null && nm.textContent === name) return cards[i]
      }
      return null
    }
  `)
  await cdp.eval(`
    var card = window.__cardByName('Z.ai Coding (CN)')
    if (card === null) throw new Error('找不到 Z.ai Coding (CN) 卡片')
    card.querySelector('.pv_pcHead').click()
  `)
  await sleep(300)
  await cdp.eval(`
    var card = window.__cardByName('Z.ai Coding (CN)')
    if (card === null) throw new Error('找不到 Z.ai Coding (CN) 卡片')
    card.querySelector('.pv_mHead').click()
  `)
  await sleep(300)
  // 2d0) 悬浮详情卡：真实鼠标移到模型行上 → 能力行左侧要有「能力」标签（与供应商/模型 ID 对齐）
  const tipRect = await cdp.eval(`(function () {
    var card = window.__cardByName('Z.ai Coding (CN)')
    var row = card.querySelector('.pv_mRow')
    var r = row.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })()`)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: tipRect.x, y: tipRect.y })
  await sleep(300)
  const tipProbe = await cdp.eval(`(function () {
    var rows = Array.from(document.querySelectorAll('.pv_mRow'))
    for (var i = 0; i < rows.length; i += 1) {
      var tip = rows[i].querySelector('.pv_tip')
      if (tip !== null && getComputedStyle(tip).display !== 'none') {
        var labels = Array.from(tip.querySelectorAll('.pv_tipLabel')).map(function (x) { return x.textContent })
        var capsRow = Array.from(tip.querySelectorAll('.pv_tipRow')).find(function (r) { return (r.querySelector('.pv_tipLabel') || {}).textContent === '能力' })
        return {
          found: true,
          labels: labels,
          hasCapsLabel: labels.indexOf('能力') !== -1,
          capsRowIsTipRow: capsRow !== undefined && capsRow.querySelector('.pv_tipCaps') !== null,
        }
      }
    }
    return { found: false }
  })()`)
  console.log('  悬浮卡能力标签:', JSON.stringify(tipProbe))
  if (tipProbe.found !== true || tipProbe.hasCapsLabel !== true || tipProbe.capsRowIsTipRow !== true) {
    throw new Error('悬浮详情卡能力行没有「能力」标签：' + JSON.stringify(tipProbe))
  }
  shots.push(await cdp.shot('02d1-model-tip-caps-label'))
  await cdp.eval(`
    var card = window.__cardByName('Z.ai Coding (CN)')
    if (card === null) throw new Error('找不到 Z.ai Coding (CN) 卡片')
    var b = Array.from(card.querySelectorAll('button')).find(function (x) { return x.textContent === '编辑模型' })
    b.click()
  `)
  await cdp.waitFor('.pv_meRow')
  await sleep(300)
  const followPick = await cdp.eval(`(function () {
    var rows = Array.from(document.querySelectorAll('.pv_meRow'))
    var long = null
    for (var i = 0; i < rows.length; i += 1) {
      if ((rows[i].querySelector('.pv_mId') || {}).textContent === 'deepseek/deepseek-v4-flash-0731:patch') long = rows[i]
    }
    var geom = null
    if (long !== null) {
      var idEl = long.querySelector('.pv_mId')
      var capsEl = long.querySelector('.pv_mCaps')
      var r1 = idEl.getBoundingClientRect()
      var r2 = capsEl.getBoundingClientRect()
      geom = {
        singleLine: r1.height <= 20,
        clipped: idEl.scrollWidth > idEl.clientWidth,
        noOverlap: r1.right <= r2.left + 0.5,
      }
    }
    return {
      rows: rows.length,
      checked: rows.filter(function (el) { return el.querySelector('.pv_meCheck').checked })
        .map(function (el) { return (el.querySelector('.pv_mId') || {}).textContent }),
      hint: (document.querySelector('.pv_hint') || {}).textContent || '',
      geom: geom,
    }
  })()`)
  console.log('  跟随目录预勾探针:', JSON.stringify(followPick))
  // 断言的是「目录里的模型全被勾上」，不是候选总行数：夹具的 /provider/models 给
  // zai-coding-cn 还带了 glm-5.3 / glm-4.7 两个候选（不在当前清单，理应不勾），
  // 写死 rows === 2 会随夹具目录增删而漂（历史漂移就是这么来的）。
  const followChecked = JSON.stringify(followPick.checked.slice().sort())
  const expectedFollowChecked = JSON.stringify(['glm-5.3-flash', 'deepseek/deepseek-v4-flash-0731:patch'].sort())
  if (followPick.rows < 2 || followChecked !== expectedFollowChecked || followPick.hint.indexOf('已添加') === -1) {
    throw new Error('跟随目录的 provider 编辑器没有把目录模型全部预勾：' + JSON.stringify(followPick))
  }
  if (followPick.geom === null || followPick.geom.singleLine !== true || followPick.geom.clipped !== true || followPick.geom.noOverlap !== true) {
    throw new Error('长 ID 没有按「单行省略号截断、不与能力徽标重叠」处理：' + JSON.stringify(followPick.geom))
  }
  shots.push(await cdp.shot('02d-follow-catalog-prechecked'))
  // 收起 zai 的模型框，别影响后面的删除弹层步骤（同样按名字找卡——最后一张是 zai-coding-cn-ykw，
  // 它的模型框从没展开过，`.pv_mHead` 为 null）
  await cdp.eval(`
    var card = window.__cardByName('Z.ai Coding (CN)')
    if (card !== null) {
      var mh = card.querySelector('.pv_mHead')
      if (mh !== null) mh.click()
    }
  `)
  await sleep(200)

  // 3) 删除确认弹层（issue #3）
  await cdp.waitFor('[title^="删除这个 provider"]')
  await cdp.eval(`document.querySelector('[title^="删除这个 provider"]').click()`)
  await cdp.waitFor('.pv_modal')
  await sleep(300)
  const modalText = await cdp.eval(`document.querySelector('.pv_modal').textContent`)
  console.log('  弹层文案:', modalText.slice(0, 120))
  // 取消按钮要与弹层内容左缘对齐（弹层内边距 20px）——pv_action 自带 margin-left:auto 会把它顶离左边
  const cancelAlign = await cdp.eval(`(function () {
    var modal = document.querySelector('.pv_modal')
    var cancel = Array.from(document.querySelectorAll('.pv_modalActs button')).find(function (x) { return x.textContent === '取消' })
    if (modal === null || cancel === null) return null
    var m = modal.getBoundingClientRect()
    var c = cancel.getBoundingClientRect()
    return { offset: Math.round(c.left - (m.left + 20)) }
  })()`)
  console.log('  取消按钮左对齐探针:', JSON.stringify(cancelAlign))
  if (cancelAlign === null || Math.abs(cancelAlign.offset) > 2) {
    throw new Error('取消按钮没有与弹层内容左缘对齐：' + JSON.stringify(cancelAlign))
  }
  shots.push(await cdp.shot('04-delete-confirm-modal'))
  await cdp.eval(`var b = Array.from(document.querySelectorAll('.pv_modalActs button')).find(function (x) { return x.textContent === '取消' }); if (b) b.click();`)
  await sleep(300)

  // 4) pi-ai 桥接标签页（本地版：自动下载已停用）
  await cdp.eval(`var t = Array.from(document.querySelectorAll('.pv_tab')).find(function (x) { return x.textContent.indexOf('pi-ai 桥接') !== -1 }); if (t) t.click();`)
  await cdp.waitFor('.pv_line')
  await sleep(400)
  const bridgeText = await cdp.eval(`document.querySelector('.pv_stack').textContent`)
  // 切标签要清掉上一页的提示行——此前服务商页的报错会原样漏到桥接页冒出一句没来由的话
  const bridgeNote = await cdp.eval(`({
    pageNoteGone: document.querySelector('.pv_pageNote') === null,
    strayText: document.body.textContent.indexOf('端点必须以') !== -1,
    strayNoteInCard: document.querySelector('.pv_pcBody .plan_note') !== null,
  })`)
  console.log('  桥接页无跨标签残留:', JSON.stringify(bridgeNote))
  if (bridgeNote.pageNoteGone !== true || bridgeNote.strayText !== false || bridgeNote.strayNoteInCard !== false) {
    throw new Error('桥接页还有跨标签漏过来的提示：' + JSON.stringify(bridgeNote))
  }
  shots.push(await cdp.shot('05-bridge-tab-updates-disabled'))

  // 5) 座位模型面板：modlens 合成 provider 的视觉徽标（2026-09-17 用户报「还是没有」）
  const seatUrl = 'file:///' + join(here, 'seat.html').replace(/\\/g, '/')
  await cdp.send('Page.navigate', { url: seatUrl })
  await sleep(600)
  const seatReady = await cdp.eval('window.__ready === true')
  if (seatReady !== true) {
    const fatal = await cdp.eval('window.__fatal ?? document.getElementById("err").textContent')
    throw new Error(`座位 harness 没跑起来：${fatal}`)
  }
  await cdp.waitFor('.ms_trigger')
  await cdp.eval(`document.querySelector('.ms_trigger').click()`)
  await cdp.waitFor('.ms_menu')
  await sleep(300)
  // 根面板是「模型 / 推理等级」两行，模型清单在「模型」那一层
  await cdp.eval(`var c = document.querySelectorAll('.ms_cell'); if (c.length > 0) c[0].click()`)
  await cdp.waitFor('.ms_group')
  await sleep(500)
  const seatRows = await cdp.eval(`Array.from(document.querySelectorAll('.ms_group')).map(function (g) { return g.textContent.trim() })`)
  console.log('  座位面板分组:', JSON.stringify(seatRows))
  if (seatRows.length === 0) {
    console.log('  诊断:', await cdp.eval(`JSON.stringify({
      trigger: document.querySelectorAll('.ms_trigger').length,
      menu: document.querySelectorAll('.ms_menu').length,
      groups: document.querySelectorAll('.ms_group').length,
      options: document.querySelectorAll('.ms_option').length,
      aria: document.querySelector('.ms_trigger') === null ? null : document.querySelector('.ms_trigger').getAttribute('aria-expanded'),
      text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 220)
    })`))
  }
  shots.push(await cdp.shot('06-seat-model-panel-modlens-vision'))

  // 5b) 声明模型的推理等级（用户 P0）：官方目录条目没有 reasoning 档位表
  //    （seat.html 夹具 opencode-go/deepseek-flash 就是这样），选择器要回落到
  //    本插件详情（declared + thinkingLevels）合成阶梯，档位格不再锁死。
  await cdp.send('Page.navigate', { url: seatUrl })
  await sleep(600)
  await cdp.waitFor('.ms_trigger')
  await cdp.eval(`document.querySelector('.ms_trigger').click()`)
  await cdp.waitFor('.ms_menu')
  await sleep(300)
  const effortProbe = await cdp.eval(`(function(){
    var cells = document.querySelectorAll('.ms_cell')
    if (cells.length < 2) return JSON.stringify({ error: '根面板没有两行' })
    var cell = cells[1]
    var disabled = cell.disabled === true
    var value = (cell.querySelector('.ms_cellValue') || {}).textContent
    if (!disabled) cell.click()
    return JSON.stringify({ disabled: disabled, value: value })
  })()`)
  await sleep(300)
  const effortOptions = await cdp.eval(`Array.from(document.querySelectorAll('.ms_option')).map(function (o) { return o.textContent.trim() })`)
  console.log('  声明模型档位探针:', effortProbe, '选项:', JSON.stringify(effortOptions))
  const ep = JSON.parse(effortProbe)
  if (ep.disabled === true || ep.value === '选择模型后可用') {
    throw new Error('声明模型的推理等级仍锁死：' + effortProbe)
  }
  if (effortOptions.indexOf('Low') === -1 || effortOptions.indexOf('Max') === -1) {
    throw new Error('档位面板没有列出声明详情的 thinkingLevels：' + JSON.stringify(effortOptions))
  }
  shots.push(await cdp.shot('06b-seat-declared-effort-pane'))

  // 7) 添加供应商：选「Custom Gateway」后，路由 ID 是「建议值」——输入框留空、
  //    custom-gateway 只出现在占位符里，一旦输入即覆盖；清空则凭据名回落到预设建议值。
  //    （更早的问题：readOnly 与「routeId 反查预设」绑定，改一个字符就锁死输入框。）
  //    上一步导航去了 seat.html，这里先回 harness 页等重新挂载。
  await cdp.send('Page.navigate', { url: 'file:///' + join(here, 'harness.html').replace(/\\/g, '/') })
  await cdp.waitFor('.pv_addBtn')
  await sleep(400)
  // 7a) 展开互斥（用户批注）：展开一张卡 → 再展开另一张，前一张自动收起；
  //     打开添加面板 → 所有卡片收起
  await cdp.eval(`
    var cols = document.querySelectorAll('.pv_pcCaretCol')
    if (cols.length > 0) cols[0].click()
  `)
  await sleep(300)
  await cdp.eval(`
    var cols = document.querySelectorAll('.pv_pcCaretCol')
    if (cols.length > 1) cols[1].click()
  `)
  await sleep(300)
  const exclusive = await cdp.eval(`({
    openCount: document.querySelectorAll('.pv_pc.pv_pcOpen').length,
  })`)
  console.log('  展开互斥探针（两张卡都点开后）:', JSON.stringify(exclusive))
  if (exclusive.openCount !== 1) throw new Error('展开没有互斥：' + JSON.stringify(exclusive))
  await cdp.eval(`
    var t = document.querySelector('.ms_trigger')
    if (t !== null) t.click()
  `)
  await sleep(300)
  await cdp.eval(`
    var b = document.querySelector('.pv_addBtn')
    b.click()
  `)
  await cdp.waitFor('.pv_pick')
  await sleep(200)
  const addCollapsed = await cdp.eval(`({ openCount: document.querySelectorAll('.pv_pc.pv_pcOpen').length })`)
  console.log('  打开添加面板后卡片收起探针:', JSON.stringify(addCollapsed))
  if (addCollapsed.openCount !== 0) throw new Error('打开添加面板没有收起已展开的卡片：' + JSON.stringify(addCollapsed))
  // 反向互斥（用户批注）：添加面板开着时展开一张卡 → 添加面板自动收起
  await cdp.eval(`
    var cols = document.querySelectorAll('.pv_pcCaretCol')
    if (cols.length > 0) cols[0].click()
  `)
  await sleep(300)
  const addClosedByCard = await cdp.eval(`({
    addBtnBack: document.querySelector('.pv_addBtn') !== null,
    // pv_pick 类名在密钥行也被复用，加面板专属的标志是 pv_pickBtn（供应商下拉按钮）
    pickGone: document.querySelector('.pv_pickBtn') === null,
    openCount: document.querySelectorAll('.pv_pc.pv_pcOpen').length,
  })`)
  console.log('  展开卡收起添加面板探针:', JSON.stringify(addClosedByCard))
  if (addClosedByCard.addBtnBack !== true || addClosedByCard.pickGone !== true || addClosedByCard.openCount !== 1) {
    throw new Error('展开卡片没有收起添加面板：' + JSON.stringify(addClosedByCard))
  }
  // 重新打开添加面板，继续原有发现流程
  await cdp.eval(`document.querySelector('.pv_addBtn').click()`)
  await cdp.waitFor('.pv_pick')
  await sleep(200)
  await cdp.eval(`
    var t = document.querySelector('.pv_pick button')
    t.click()
  `)
  await sleep(300)
  await cdp.eval(`
    var b = Array.from(document.querySelectorAll('.pv_pickList button')).find(function (x) { return x.textContent === 'Custom Gateway' })
    b.click()
  `)
  await sleep(300)
  // 选中后：路由 ID 留空（建议值在占位符里），凭据名直接显示预设建议值
  const suggestProbe = await cdp.eval(`(function () {
    var route = Array.from(document.querySelectorAll('.pv_line input')).find(function (el) { return el.placeholder === 'custom-gateway' })
    var hint = (document.querySelector('.pv_hint') || {}).textContent || ''
    return {
      suggested: route !== undefined,
      empty: route !== undefined && route.value === '',
      editable: route !== undefined && route.readOnly === false,
      hint: hint,
    }
  })()`)
  console.log('  建议值探针:', JSON.stringify(suggestProbe))
  // 只断言「路由 ID 留空、建议值在 placeholder、可编辑」：凭据名提示行早已按用户要求删掉
  // （密钥写入目标固定是这条路由的 apiKeyEnv，界面上不再显示凭据名），hint 那条断言是旧接口残留。
  if (suggestProbe.suggested !== true || suggestProbe.empty !== true || suggestProbe.editable !== true) {
    throw new Error('自定义网关的建议值形态不对：' + JSON.stringify(suggestProbe))
  }
  await cdp.eval(`
    var input = Array.from(document.querySelectorAll('.pv_line input')).find(function (el) { return el.placeholder === 'custom-gateway' })
    input.focus()
    input.value = 'my-gateway'
    input.dispatchEvent(new Event('change', { bubbles: true }))
  `)
  await sleep(300)
  const customProbe = await cdp.eval(`(function () {
    var hint = (document.querySelector('.pv_hint') || {}).textContent || ''
    var inputs = Array.from(document.querySelectorAll('.pv_line input'))
    var routeInput = inputs.find(function (el) { return el.value === 'my-gateway' })
    return {
      routeEditable: routeInput !== undefined && routeInput.readOnly === false,
      hint: hint,
    }
  })()`)
  console.log('  自定义供应商探针:', JSON.stringify(customProbe))
  // 凭据名跟随（MY_GATEWAY_API_KEY）没了 UI 映射：提示行删除后，apiKeyEnv 只在保存载荷里可见，
  // 这里只断言路由 ID 改得动；凭据名派生由 test/client-smoke.mjs 的 providerSaveOps 用例守着。
  if (customProbe.routeEditable !== true) {
    throw new Error('自定义 provider 路由 ID 改不动或凭据名没跟随：' + JSON.stringify(customProbe))
  }
  // 清空路由 ID：「供应商」必须仍显示 Custom Gateway（选中预设不随 routeId 清空而丢，
  // 用户报的就是它——旧版会变回「选择供应商…」），密钥名回落到预设建议值 CUSTOM_GATEWAY_API_KEY
  await cdp.eval(`
    var input = Array.from(document.querySelectorAll('.pv_line input')).find(function (el) { return el.value === 'my-gateway' })
    input.value = ''
    input.dispatchEvent(new Event('change', { bubbles: true }))
  `)
  await sleep(300)
  const clearProbe = await cdp.eval(`(function () {
    var trigger = document.querySelector('.pv_pick button')
    var hint = (document.querySelector('.pv_hint') || {}).textContent || ''
    return { vendor: trigger === null ? null : trigger.textContent.trim(), hint: hint }
  })()`)
  console.log('  清空路由 ID 探针:', JSON.stringify(clearProbe))
  // 只断言「供应商仍是 Custom Gateway」：凭据名提示行删除后，回落值 CUSTOM_GATEWAY_API_KEY
  // 在界面上无处显示（它随 patchForm 进 apiKeyEnv，保存时才可见）。
  if (clearProbe.vendor === null || clearProbe.vendor.indexOf('Custom Gateway') === -1) {
    throw new Error('清空路由 ID 后供应商跟着丢了：' + JSON.stringify(clearProbe))
  }
  shots.push(await cdp.shot('07-custom-gateway-editable'))
  await cdp.eval(`
    var b = Array.from(document.querySelectorAll('.pv_actRow button, .pv_line button')).find(function (x) { return x.textContent === '取消' })
    if (b !== undefined) b.click()
  `)
  await sleep(200)

  // 8) 自定义网关完整添加链：填端点/密钥 → 测试（发现 3 个模型）→ 添加到列表 →
  //    mutate 必须携带 models 清单（目录外路由没有 models 会被官方校验整体拒绝，
  //    用户在 StepFun 上报的就是它）。放在收尾：这段会真实写入，放在所有断言之后。
  await cdp.eval(`
    var b = document.querySelector('.pv_addBtn')
    b.click()
  `)
  await cdp.waitFor('.pv_pick')
  await sleep(200)
  await cdp.eval(`
    var t = document.querySelector('.pv_pick button')
    t.click()
  `)
  await sleep(300)
  await cdp.eval(`
    var b = Array.from(document.querySelectorAll('.pv_pickList button')).find(function (x) { return x.textContent === 'Custom Gateway' })
    b.click()
  `)
  await sleep(300)
  await cdp.eval(`
    var inputs = Array.from(document.querySelectorAll('.pv_line input'))
    var set = function (el, v) { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })) }
    var route = inputs.find(function (el) { return el.placeholder === 'custom-gateway' })
    set(route, 'StepFun')
    var key = inputs.find(function (el) { return el.type === 'password' })
    set(key, 'sk-test-stepfun')
    var base = inputs.find(function (el) { return el !== route && el.type === 'text' && el.value === '' })
    set(base, 'https://api.stepfun.com/step_plan/v1')
  `)
  await sleep(300)
  await cdp.eval(`
    // 「发现模型」自 09-23 起挪到 API 密钥行旁（不再在 .pv_actRow 底部），按文案全局找
    var b = Array.from(document.querySelectorAll('button')).find(function (x) { return x.textContent === '发现模型' })
    if (b === undefined) throw new Error('找不到「发现模型」按钮')
    b.click()
  `)
  await sleep(500)
  const addTest = await cdp.eval(`(function () {
    var notes = Array.from(document.querySelectorAll('.pv_pcBody .plan_note'))
    var msg = ''
    for (var i = notes.length - 1; i >= 0; i -= 1) {
      if (notes[i].textContent.indexOf('连通') !== -1) { msg = notes[i].textContent; break }
    }
    var rows = Array.from(document.querySelectorAll('.pv_modelPick .pv_meRow'))
    var head = document.querySelector('.pv_modelPick .pv_meHeadRow')
    function rowInfo(el) {
      return {
        id: (el.querySelector('.pv_mId') || {}).textContent,
        caps: Array.from(el.querySelectorAll('.pv_capMini')).map(function (x) { return x.textContent }),
        ctx: (el.querySelector('.pv_mCtx') || {}).textContent,
        max: (el.querySelector('.pv_mMax') || {}).textContent,
        on: el.querySelector('.pv_meCheck').checked,
      }
    }
    return {
      msg: msg,
      pickItems: rows.length,
      headOk: head !== null && head.textContent.indexOf('模型 ID') !== -1 && head.textContent.indexOf('上下文') !== -1,
      master: head !== null ? head.querySelector('.pv_meCheck').checked : null,
      rows: rows.map(rowInfo),
      picked: rows.filter(function (el) { return el.querySelector('.pv_meCheck').checked }).length,
    }
  })()`)
  console.log('  添加供应商测试探针:', JSON.stringify(addTest))
  const expectRows = [
    { id: 'step-3.7-flash', caps: ['视觉'], ctx: '32K', max: '—' },
    { id: 'step-router-v1', caps: [], ctx: '—', max: '—' },
    { id: 'glm-5.3-flash', caps: ['视觉', '推理'], ctx: '1M', max: '128K' },
  ]
  const rowsOk = addTest.pickItems === 3 && addTest.headOk === true && addTest.master === true && addTest.picked === 3
    && addTest.rows.every(function (row, i) {
      return row.id === expectRows[i].id && JSON.stringify(row.caps) === JSON.stringify(expectRows[i].caps)
        && row.ctx === expectRows[i].ctx && row.max === expectRows[i].max && row.on === true
    })
  if (addTest.msg.indexOf('连通') === -1 || addTest.msg.indexOf('3 个模型') === -1 || rowsOk !== true) {
    throw new Error('添加面板发现模型失败：' + JSON.stringify(addTest))
  }
  // 用户要求：表头主勾选框 = 一键全选 / 全不选
  await cdp.eval(`document.querySelector('.pv_modelPick .pv_meHeadRow .pv_meCheck').click()`)
  await sleep(250)
  const allOff = await cdp.eval(`(function () {
    var boxes = Array.from(document.querySelectorAll('.pv_modelPick .pv_meRow .pv_meCheck'))
    return { master: document.querySelector('.pv_modelPick .pv_meHeadRow .pv_meCheck').checked, on: boxes.filter(function (b) { return b.checked }).length }
  })()`)
  console.log('  一键全不选:', JSON.stringify(allOff))
  if (allOff.master !== false || allOff.on !== 0) throw new Error('一键全不选没生效：' + JSON.stringify(allOff))
  await cdp.eval(`document.querySelector('.pv_modelPick .pv_meHeadRow .pv_meCheck').click()`)
  await sleep(250)
  const allOn = await cdp.eval(`(function () {
    var boxes = Array.from(document.querySelectorAll('.pv_modelPick .pv_meRow .pv_meCheck'))
    return { master: document.querySelector('.pv_modelPick .pv_meHeadRow .pv_meCheck').checked, on: boxes.filter(function (b) { return b.checked }).length }
  })()`)
  console.log('  一键全选:', JSON.stringify(allOn))
  if (allOn.master !== true || allOn.on !== 3) throw new Error('一键全选没生效：' + JSON.stringify(allOn))
  // 用户要求：发现后弹出清单供选择（默认全勾），不自动全加
  await cdp.eval(`
    var rows = Array.from(document.querySelectorAll('.pv_modelPick .pv_meRow'))
    var drop = rows.find(function (el) { return el.textContent.indexOf('step-router-v1') !== -1 })
    drop.querySelector('input').click()
  `)
  await sleep(300)
  const afterUnpick = await cdp.eval(`(function () {
    var rows = Array.from(document.querySelectorAll('.pv_modelPick .pv_meRow'))
    return rows.map(function (el) { return { id: (el.querySelector('.pv_mId') || {}).textContent, on: el.querySelector('.pv_meCheck').checked } })
  })()`)
  console.log('  取消勾选探针:', JSON.stringify(afterUnpick))
  shots.push(await cdp.shot('07c-model-pick-list'))
  const unpickedOk = afterUnpick.length === 3 && afterUnpick.filter(function (x) { return x.on }).length === 2
    && afterUnpick.find(function (x) { return x.id.indexOf('step-router-v1') !== -1 }).on === false
  if (unpickedOk !== true) throw new Error('取消勾选没生效：' + JSON.stringify(afterUnpick))
  await cdp.eval(`
    var b = Array.from(document.querySelectorAll('.pv_actRow button')).find(function (x) { return x.textContent === '添加到列表' })
    b.click()
  `)
  await sleep(500)
  const added = await cdp.eval('window.__lastMutate ?? null')
  console.log('  添加供应商 mutate:', JSON.stringify(added))
  const addedOk = added !== null && added.ns === 'llm-pi-ai' && (function () {
    var modelsOp = null
    for (var i = 0; i < added.ops.length; i += 1) {
      var op = added.ops[i]
      if (op.path && op.path[2] === 'models') modelsOp = op
    }
    if (modelsOp === null) return false
    // 发现到的元数据必须一并落盘（用户批注：发现报 1024K、落盘变 256K）：
    // step-3.7-flash 桩带 contextWindow 32768 + inputModalities；glm 条目是跨 provider 补显示，落 {id}
    return JSON.stringify(modelsOp.value) === JSON.stringify([
      { id: 'step-3.7-flash', contextWindow: 32768, input: ['text', 'image'] }, { id: 'glm-5.3-flash' },
    ])
  })()
  if (addedOk !== true) throw new Error('添加供应商没有按勾选写入 models（取消的 step-router-v1 不应出现）：' + JSON.stringify(added))
  // 添加成功的端到端信号（用户批注：成功后面板立即收起）：toast 报「已添加 StepFun」，
  // 面板收起（pv_addBtn 回归、下拉/清单消失）
  await sleep(300)
  const addedSignal = await cdp.eval(`(function () {
    var toast = document.querySelector('.pv_toast')
    return {
      toast: toast === null ? '' : toast.textContent,
      panelClosed: document.querySelector('.pv_addBtn') !== null,
      pickGone: document.querySelector('.pv_pickBtn') === null,
    }
  })()`)
  console.log('  添加成功信号:', JSON.stringify(addedSignal))
  if (addedSignal.toast.indexOf('已添加 StepFun') === -1 || addedSignal.panelClosed !== true || addedSignal.pickGone !== true) {
    throw new Error('添加成功后面板没收起或缺成功提示：' + JSON.stringify(addedSignal))
  }
  shots.push(await cdp.shot('07b-custom-provider-added'))

  // 相邻截图不允许完全相同——两张一样说明某个步骤没有真正切过去（01/02 曾这样，md5 都相同）
  const dup = []
  for (let i = 1; i < shots.length; i += 1) {
    const a = createHash('md5').update(readFileSync(shots[i - 1])).digest('hex')
    const b = createHash('md5').update(readFileSync(shots[i])).digest('hex')
    if (a === b) dup.push(shots[i - 1].split(/[\\/]/).pop() + ' == ' + shots[i].split(/[\\/]/).pop())
  }
  if (dup.length > 0) throw new Error('相邻截图完全相同（步骤没真正切视图）：' + dup.join('; '))
  console.log('  相邻截图去重自检: ' + shots.length + ' 张两两相邻皆不同')

  console.log(`\n请求记录: ${JSON.stringify(await cdp.eval('window.__calls'), null, 0)}`)
  console.log(`渲染错误: ${JSON.stringify(await cdp.eval('window.__errors ?? []'))}`)
  console.log(`截图 ${shots.length} 张 → ${outDir}`)
  cdp.socket.close()
  process.exitCode = 0
} catch (error) {
  console.error('驱动失败：', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  chrome.kill()
  await sleep(300)
  rmSync(profileDir, { recursive: true, force: true })
}
