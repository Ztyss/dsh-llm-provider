/**
 * 浏览器端的离线冒烟测试：用假 __ModuleLoader__ + 桩 react + 桩 ctx，
 * 验证 apply() 的接线段（注册了哪些槽位、id、组件是不是函数）。
 * 真正的 UI 行为要在浏览器里看。
 *
 *   node test/client-smoke.mjs
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = readFileSync(join(root, 'lib', 'client.js'), 'utf8')

let captured
globalThis.window = {
  __ModuleLoader__: {
    load(config) {
      captured = config
    },
  },
}

// 桩 react：组件定义阶段只会引用这些名字，不真的渲染
const reactStub = new Proxy({}, {
  get(_target, prop) {
    if (prop === 'createElement') return (type, props, ...children) => ({ type, props, children })
    if (prop === 'useState') return (initial) => [initial, () => {}]
    if (prop === 'useRef') return () => ({ current: null })
    if (prop === 'useMemo') return (fn) => fn()
    if (prop === 'useCallback') return (fn) => fn
    return () => {}
  },
})

// document 桩提到全局：包内模块（i18n 判 <html lang>、styles 挂样式）读的是全局 document，
// 只塞进 new Function 的形参它们看不到。lang 一开始就是 'zh-CN'——本文件既有断言写的是中文原文。
const documentStub = {
  documentElement: { lang: 'zh-CN' },
  querySelector: () => null,
  createElement: () => ({ dataset: {}, style: {} }),
  head: { appendChild() {} },
  addEventListener() {},
  removeEventListener() {},
}
globalThis.document = documentStub

// 执行脚本本体（它自己调 window.__ModuleLoader__.load）
new Function('window', 'document', 'fetch', 'setInterval', source)(
  globalThis.window,
  documentStub,
  () => Promise.reject(new Error('smoke test 不发请求')),
  () => 0,
)

const moduleExports = captured.factory((name) => (name === 'react' ? reactStub : {}))

// 语言先钉在中文：本文件既有断言写的是中文原文（localT 从 <html lang> 判语言，
// 而冒烟环境的 document 是桩、lang 缺席时默认英文）。下面的 i18n 段落会显式切到 en 再切回来。
function useLang(lang) {
  document.documentElement.lang = lang
}
useLang('zh-CN')

/** 跑一次 apply，可用 commandDuplicate 模拟「官方 /model 命令还在」的场景。 */
function runApply(commandDuplicate) {
  const registrations = []
  const slotInjects = []
  const injectedServices = []
  let commandRegistered = false
  let registeredContribution

  const effect = (fn) => {
    const disposer = fn()
    return typeof disposer === 'function' ? disposer : () => {}
  }
  // 桩：sessions 服务。真机上它是插件 inject 列表的第一条，所以 ctx.inject 的每个 scope 上
  // 都直接有它（cordis 按依赖表解析）。/model 的 available 就靠它判「被寻址成子代理的会话
  // 不能用模型选择」——所以桩必须给，否则那条分支永远测不到（会落进「服务缺席→放行」的兜底）。
  const sessions = {
    subagentAddress(sessionId) {
      return sessionId === 'child-1' ? { parent: 'root' } : undefined
    },
    binding: () => ({ session: { projections: { faceOf: () => undefined } } }),
  }
  const scope = {
    effect,
    sessions,
    slots: {
      inject(name, callback) {
        slotInjects.push(name)
        callback()
      },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
    inject(names, callback) {
      injectedServices.push(names.join(','))
      if (names.includes('commandUi')) {
        callback({
          commandUi: {
            register(contribution) {
              if (commandDuplicate) throw new Error('ui-commands: duplicate contribution for /model')
              commandRegistered = true
              registeredContribution = contribution
              return () => {}
            },
          },
          sessions,
          effect,
        })
      }
      if (names.includes('modelDirectories')) {
        // 桩：官方目录服务。组件不在这里渲染，只要求注册期拿得到 directoryFor 形状。
        callback({
          modelDirectories: {
            directoryFor: () => ({
              store: { getSnapshot: () => ({ current: null, groups: [], status: 'idle' }) },
              load: () => Promise.resolve(),
              select: () => Promise.resolve(),
            }),
          },
          slots: scope.slots,
          effect,
        })
      }
    },
  }
  // 真机上的 ctx 是 cordis 代理：取没 inject 的服务属性直接抛
  // （"cannot get property \"styles\" without inject"）。桩必须照这个行为来，否则
  // 「把 ctx.styles 的读取挪到 try 外面」这种改动测不出来——那一抛会让整个插件加载失败。
  const ctx = { effect, slots: scope.slots, inject: scope.inject }
  Object.defineProperty(ctx, 'styles', {
    get() {
      throw new Error('cannot get property "styles" without inject')
    },
  })
  moduleExports.apply(ctx)
  return { registrations, slotInjects, injectedServices, commandRegistered, registeredContribution }
}

// 场景 1：官方 /model 还在（同名注册会抛）——插件必须静默让位，其余座位照常
const duplicated = runApply(true)
// 场景 2：官方行被禁用（名字空出来）——我们的 /model 应该注册成功
const free = runApply(false)

const registrations = duplicated.registrations
const slotInjects = duplicated.slotInjects
const injectedServices = duplicated.injectedServices

console.log('loader id:', captured.id)
console.log('exports:', Object.keys(moduleExports).join(', '))
console.log('inject:', JSON.stringify(moduleExports.inject))
console.log('slots.inject 调用:', slotInjects.join(' | '))
console.log('ctx.inject 调用:', injectedServices.join(' | '))
console.log('注册的座位:')
for (const registration of registrations) {
  const { name, id, order, priority, label } = registration.options
  console.log(`  - ${name} (id=${String(id)}, order=${String(order)}, priority=${String(priority)}, label=${typeof label === 'function' ? label() : String(label)}) component=${typeof registration.component}`)
  if (typeof registration.component !== 'function') throw new Error(`${name} 的组件不是函数`)
}

const expected = ['conversation.input.model', 'settings.section']
for (const name of expected) {
  if (!registrations.some((r) => r.options.name === name)) {
    throw new Error(`没有注册预期的座位：${name}`)
  }
}

// 模型座位遮蔽的是官方 single 座位：官方声明过的三个 child slot 要一起声明并渲染，
// 否则别家 slots.inject 等不到声明（0.3 的「智能体团队」开关就是这样消失的）。
const modelSeat = registrations.find((r) => r.options.name === 'conversation.input.model')
const children = (modelSeat && modelSeat.options.children) || {}
for (const [name, kind] of [
  ['conversation.input.model.label', 'single'],
  ['conversation.input.model.options', 'list'],
  ['conversation.input.model.pane', 'keyed'],
]) {
  if (children[name] === undefined) throw new Error(`模型座位没有声明 child slot：${name}`)
  if (children[name].kind !== kind) throw new Error(`child slot ${name} 的 kind 应为 ${kind}，实际 ${String(children[name].kind)}`)
}
for (const name of ['conversation.input.model.options', 'conversation.input.model.pane']) {
  if (!source.includes(name)) throw new Error(`座位组件没有渲染 child slot：${name}`)
}
console.log('模型座位 child slot 声明:', Object.keys(children).join(' | '))
const seat = registrations.find((r) => r.options.name === 'conversation.input.model')
if (typeof seat.component !== 'function') throw new Error('模型座位组件不可用')
// 座位靠 priority 遮蔽官方占用者（官方用默认 0），必须是负值
if (!(typeof seat.options.priority === 'number' && seat.options.priority < 0)) {
  throw new Error(`模型座位没有设置遮蔽用的负 priority：${String(seat.options.priority)}`)
}

// 命令注册的两条路径
if (duplicated.commandRegistered) throw new Error('官方 /model 还在时不该抢注册')
if (!free.commandRegistered) throw new Error('官方行禁用后我们的 /model 应该注册成功')

// ---- F-#7（issue #7）：/model 贡献必须带官方契约必填的 available ----
// 官方 CommandUiRuntime.candidates() 对注册表里每一条贡献都直接调 `contribution.available(session)`
// （dsh-client-ui-commands/lib/client.js），没有防御。漏了它，那一抛会打挂整个 `/` 候选列表
// （不是只挂 /model）：source 失败 → 一组候选不剩 → 菜单自动关闭 → composer 左下那枚「＋」
// 点了没反应、打 `/` 也不弹。
let contractFailures = 0
function contractCheck(name, cond) {
  console.log((cond ? '  ok ' : '  FAIL ') + name)
  if (!cond) contractFailures += 1
}
const contrib = free.registeredContribution
contractCheck('/model 贡献对象已捕获', contrib !== undefined)
if (contrib !== undefined) {
  contractCheck('贡献带 available', typeof contrib.available === 'function')
  contractCheck('贡献 name 是 model', contrib.name === 'model')
  contractCheck('贡献 ui 是 popupSelect', contrib.ui !== undefined && contrib.ui.kind === 'popupSelect')
  if (typeof contrib.available === 'function') {
    // 真机的调用形状是**只传一个 session**（官方 candidates() 就这么调），所以这里也这么调：
    // sessions 面从闭包里的 scope 取，不是从第二个参数取。
    contractCheck('普通会话可用', contrib.available({ sessionId: 's1' }) === true)
    contractCheck('子代理会话不可用', contrib.available({ sessionId: 'child-1' }) === false)
    contractCheck('会话缺 sessionId 时放行', contrib.available({}) === true)
  }
}

// ---- F-#8（issue #8）：额度卡片头部按窗口档位分组，组与组之间都要有分割线 ----
// 旧实现只分「5 小时」与「其余」两桶、只插一条分割线，于是 7d 与 30d 挤在一起像同一组的两个值。
const { headlineChips } = moduleExports
function win(name, percent, resetAt) {
  return { window: name, percentLeft: percent, resetAt }
}
const sepCount = (chips) => chips.filter((c) => c.sep === true).length
const textsOf = (chips) => chips.filter((c) => c.sep !== true).map((c) => c.label + ':' + c.text)

const three = headlineChips({
  id: 'opencode-go',
  windows: [win('5 小时窗口', 100, '2030-01-01T00:00:00Z'), win('每周窗口', 65, '2030-01-01T00:00:00Z'), win('每月窗口', 8, '2030-01-01T00:00:00Z')],
})
contractCheck('三档窗口画两条分割线（7d 与 30d 之间也要有）', sepCount(three) === 2)
contractCheck('三档窗口顺序 5h → 7d → 30d', textsOf(three).join(',') === '5h:100%,7d:65%,30d:8%')
contractCheck('分割线夹在组之间（不在末尾）', three[three.length - 1].sep !== true)

const two = headlineChips({
  id: 'opencode-go',
  windows: [win('5 小时窗口', 100, '2030-01-01T00:00:00Z'), win('每周窗口', 65, '2030-01-01T00:00:00Z')],
})
contractCheck('只有两档时仍是一条分割线（空组不画线）', sepCount(two) === 1)

const shuffled = headlineChips({
  id: 'opencode-go',
  windows: [win('每月窗口', 8, '2030-01-01T00:00:00Z'), win('5 小时窗口', 100, '2030-01-01T00:00:00Z'), win('每周窗口', 65, '2030-01-01T00:00:00Z')],
})
contractCheck('上游乱序也规整成 5h → 7d → 30d', textsOf(shuffled).join(',') === '5h:100%,7d:65%,30d:8%')
contractCheck('乱序时分割线数量不变', sepCount(shuffled) === 2)

const unknownWindow = headlineChips({
  id: 'x',
  windows: [win('订阅周期', 50, '2030-01-01T00:00:00Z'), win('随便什么窗口', 40, '2030-01-01T00:00:00Z'), win('每月窗口', 8, '2030-01-01T00:00:00Z')],
})
contractCheck('认不出的窗口名不丢，仍按出现顺序出现', unknownWindow.filter((c) => c.sep !== true).length === 3)
contractCheck('认不出的窗口与已知档之间也有分割线', sepCount(unknownWindow) === 2)
// 兜底档标签统一 Remain：曾经是截原名四个字（'随便'/'Step'/'Openc'），既非档位也非来源
contractCheck('认不出的窗口统一标 Remain', textsOf(unknownWindow).indexOf('Remaining:40%') !== -1)

const monthlyOnly = headlineChips({ id: 'x', windows: [win('每月窗口', 8, '2030-01-01T00:00:00Z')] })
contractCheck('只有一档时不画分割线', sepCount(monthlyOnly) === 0)
contractCheck('每月窗口不再被显示成 7d', textsOf(monthlyOnly).join(',') === '30d:8%')

// ---- 查询失败的报错 hover 化（用户批注）：详细 log 挂 chip.tip，展开卡底部不再平铺 ----
// 报错原文复刻 adapters/opencode-go.ts 403 分支的真实输出。
const failed = headlineChips({
  id: 'opencode-err',
  error: 'API key 有效，但该 workspace 没有订阅 OpenCode Go（HTTP 403）',
})
contractCheck('查询失败出且仅出一个短句 chip', failed.length === 1 && failed[0].text === '查询失败')
contractCheck('详细报错挂在 chip.tip（hover 数据源）', failed[0].tip === 'API key 有效，但该 workspace 没有订阅 OpenCode Go（HTTP 403）')
contractCheck('失败 chip 沿用坏色调（percent 0）', failed[0].percent === 0)
contractCheck('窗口/余额 chips 不带 tip（不误挂 hover）', headlineChips({ id: 'x', windows: [win('5 小时窗口', 90, '2030-01-01T00:00:00Z')] })[0].tip === undefined)

// ---- 状态 chip 的 hover 说明（用户批注：与报错 hover 同一套惯例）----
const notConfigured = headlineChips({ id: 'nokey-demo', authConfigured: false })
contractCheck('未配置 key 的 chip 带 hover 说明（说清去哪填）',
  notConfigured[0].text === '未配置 key' && typeof notConfigured[0].tip === 'string' && notConfigured[0].tip.indexOf('API 密钥') !== -1,
  JSON.stringify(notConfigured[0].tip))
const noAdapter = headlineChips({ id: 'mystery', kind: 'unknown-provider' })
contractCheck('无适配器的 chip 带 hover 说明（说清为何查不了）',
  noAdapter[0].text === '无适配器' && typeof noAdapter[0].tip === 'string' && noAdapter[0].tip.indexOf('适配') !== -1,
  JSON.stringify(noAdapter[0].tip))

// ---- 告警全部 chip 化（用户批注「统一处理」）：err/warn/note 三类同一套短标签 + hover ----
const combined = headlineChips({
  id: 'glm-cn',
  error: 'API key 有效，但该 workspace 没有订阅 OpenCode Go（HTTP 403）',
  credentialWarning: 'GLM_API_KEY 与 ZAI_API_KEY 配了同一把 key',
  note: '账户不可用（余额不足或已欠费）',
})
contractCheck('三类告警齐出三颗 chip：查询失败/凭据告警/账户不可用',
  combined.length === 3
  && combined[0].text === '查询失败' && combined[1].text === '凭据告警' && combined[2].text === '账户不可用',
  JSON.stringify(combined.map((c) => c.text)))
contractCheck('warn/note chip 的 tip 各挂自己的原文',
  combined[1].tip === 'GLM_API_KEY 与 ZAI_API_KEY 配了同一把 key'
  && combined[2].tip === '账户不可用（余额不足或已欠费）')
contractCheck('色调：err/warn 红（0）、note 橙（20）',
  combined[0].percent === 0 && combined[1].percent === 0 && combined[2].percent === 20)
contractCheck('查询失败卡不再重复出 err chip（providerAlerts 与旧分支合一）',
  headlineChips({ id: 'opencode-err', error: 'HTTP 403' }).filter((c) => c.text === '查询失败').length === 1)
contractCheck('unknown-provider 的开发者向 note 不出「账户不可用」chip',
  headlineChips({ id: 'mystery', kind: 'unknown-provider', note: '在 src/adapters/ 加适配器' }).length === 1)
contractCheck('余量 chips 与告警 chips 共存（余量在前、告警在后）',
  headlineChips({ id: 'x', note: '账户欠费', windows: [win('5 小时窗口', 90, '2030-01-01T00:00:00Z')] })
    .map((c) => c.text).join(',') === '90%,账户不可用')

if (contractFailures > 0) throw new Error(`契约/分割线断言有 ${contractFailures} 条没过`)

// ---- 「pi-ai 桥接」标签页的明细行（纯函数，不渲染）----
const { piAiBridgeRows, piAiUpstreamText, reasoningTextOf, defaultEffortOf, normalizeSelection } = moduleExports
let failures = 0
function rowsCheck(name, cond) {
  console.log((cond ? '  ok ' : '  FAIL ') + name)
  if (!cond) failures += 1
}

const healthy = piAiBridgeRows(
  { active: true, piAiVersion: '0.85.1', source: 'dependency', rejected: [] },
  { preference: 'dsh' },
)
rowsCheck('健康的桥接只出一行版本', healthy.length === 1)
rowsCheck('版本行带来源档位（dependency 归入 vendor 桶）', healthy[0].value === '0.85.1（vendor）')
rowsCheck('版本行带来源说明', typeof healthy[0].title === 'string' && healthy[0].title.length > 0)
rowsCheck('官方档（dsh）标「官方」', piAiBridgeRows({ active: true, piAiVersion: '0.85.1', source: 'dsh' }, undefined)[0].value === '0.85.1（官方）')
rowsCheck('官方档（dsh-app）也标「官方」（曾被误标成「已下载」）', piAiBridgeRows({ active: true, piAiVersion: '0.85.1', source: 'dsh-app' }, undefined)[0].value === '0.85.1（官方）')
rowsCheck('安全区档（safe-0.86.0）在版本行标「上游最新」', piAiBridgeRows({ active: true, piAiVersion: '0.86.0', source: 'safe-0.86.0' }, undefined)[0].value === '0.86.0（上游最新）')

const fellBack = piAiBridgeRows(
  { active: true, piAiVersion: '0.85.1', source: 'dependency', rejected: [{ version: '0.86.0', error: '不提供导出 createModels' }] },
  undefined,
)
const skipRow = fellBack.find((r) => r.key === 'skip-0')
rowsCheck('被跳过的版本单列一行', skipRow !== undefined)
rowsCheck('跳过行带警告色', skipRow.warn === true)
rowsCheck('跳过行把原因挂在 title 上', skipRow.title === '不提供导出 createModels')

// 原地启用 ON（拨了 ON、安全区就位、进程没在跑它）：明细行只剩版本行。
// 曾经的 bug：这一态 UI 说「本地已就位 0.87.0（上游 0.87.0），无需下载」——同一句在
// lastCheck 明细行与开关行右侧各出现一次，唯独不说「要重启」（needsRestart 只在真下载
// 时才置位，跳过分支永远不置）。现在待重启由 /provider/status 现场推导喂进来。
const inPlaceOn = piAiBridgeRows(
  { active: true, piAiVersion: '0.85.1', source: 'dsh-app' },
  {
    preference: 'latest',
    safeVersions: ['0.87.0'],
    needsRestart: true,
    lastCheck: { at: new Date().toISOString(), latest: '0.87.0', reason: '本地已就位 0.87.0（上游 0.87.0），无需下载' },
  },
)
rowsCheck('原地启用 ON：明细行只剩版本行（待重启/检查结论不进来重复）', inPlaceOn.length === 1 && inPlaceOn[0].key === 'pi')
rowsCheck('原地启用 ON：版本行照实显示当前跑的官方那份', inPlaceOn[0].value === '0.85.1（官方）')
rowsCheck('原地启用 ON：开关行右侧说「重启生效」，不念「无需下载」',
  piAiUpstreamText(
    {
      preference: 'latest',
      safeVersions: ['0.87.0'],
      needsRestart: true,
      lastCheck: { at: 'x', reason: '本地已就位 0.87.0（上游 0.87.0），无需下载' },
    },
    { active: true, piAiVersion: '0.85.1', source: 'dsh-app' },
  ) === '已下载 0.87.0（重启生效）')

const rejectedByUpdater = piAiBridgeRows(
  { active: true, piAiVersion: '0.85.1', source: 'dsh' },
  { preference: 'latest', latestRejected: { version: '0.87.0', error: '子路径没了' } },
)
rowsCheck('体检没过的那版也列出来', rejectedByUpdater.some((r) => r.key === 'rejected' && r.title === '子路径没了'))

const broken = piAiBridgeRows({ active: false, error: '没有能用的 pi-ai：…' }, undefined)
rowsCheck('桥接挂掉时只报错误行', broken.length === 1 && broken[0].bad === true)
rowsCheck('没有 bridge 时不出行', piAiBridgeRows(undefined, undefined).length === 0)

rowsCheck('OFF 且未下载时不给右侧文案（默认态不复读）', piAiUpstreamText({ preference: 'dsh' }) === undefined)
rowsCheck('拨 OFF 但有已下载文件时说明「未启用」',
  piAiUpstreamText({ preference: 'dsh', safeVersions: ['0.86.0'] }) === '已下载 0.86.0（未启用）')
rowsCheck('拨 OFF 且进程还在跑安全区版：说重启后回退（那一态标「未启用」是假的——版本行显示的就是它）',
  piAiUpstreamText({ preference: 'dsh', safeVersions: ['0.87.0'], needsRestart: true }) === '已下载 0.87.0（重启后回退官方）')
rowsCheck('拨 OFF 且已在跑官方：文件留着没在用 → 已下载（未启用）',
  piAiUpstreamText({ preference: 'dsh', safeVersions: ['0.87.0'], needsRestart: false }) === '已下载 0.87.0（未启用）')
rowsCheck('下载中态有进行中文案', piAiUpstreamText({ preference: 'latest', download: { at: 'x', version: '0.86.0', lines: [] } }) === '正在下载上游pi-ai...')
rowsCheck('待重启态带版本与重启提示',
  piAiUpstreamText({ preference: 'latest', safeVersions: ['0.86.0'], needsRestart: true }) === '已下载 0.86.0（重启生效）')
// 本次检查真下载了新版本（lastCheck.installed 正是它）→ 说「已更新」：重启后启动检查
// 自动装上新版时，用户没手动下载过任何东西，「已下载」不是他看到的那件事（用户 09-22 批注）
rowsCheck('重启后启动检查自动更新：说「已更新」',
  piAiUpstreamText({
    preference: 'latest',
    safeVersions: ['0.87.0', '0.87.1'],
    needsRestart: true,
    lastCheck: { at: 'x', latest: '0.87.1', installed: '0.87.1', reason: '已验证 0.87.1（完整性 + 兼容性体检）' },
  }) === '已更新 0.87.1（重启生效）')
rowsCheck('原地启用（文件早有、本次没下载）：仍说「已下载」',
  piAiUpstreamText({
    preference: 'latest',
    safeVersions: ['0.87.0'],
    needsRestart: true,
    lastCheck: { at: 'x', latest: '0.87.0', reason: '本地已就位 0.87.0（上游 0.87.0），无需下载' },
  }) === '已下载 0.87.0（重启生效）')
rowsCheck('装上的不是当前最新那一版（installed 非 newest）：说「已下载」',
  piAiUpstreamText({
    preference: 'latest',
    safeVersions: ['0.87.0', '0.87.1'],
    needsRestart: true,
    lastCheck: { at: 'x', latest: '0.87.1', installed: '0.87.0' },
  }) === '已下载 0.87.1（重启生效）')
rowsCheck('未过检验态带版本', piAiUpstreamText({ preference: 'latest', latestRejected: { version: '0.87.0', error: 'x' } }) === '已下载 0.87.0（无法启用）')
rowsCheck('已启用态右侧不显示（版本行已标上游最新，用户批注不重复）',
  piAiUpstreamText({ preference: 'latest' }, { active: true, piAiVersion: '0.86.0', source: 'safe-0.86.0' }) === undefined)
rowsCheck('拨过 ON 但本地无就绪副本（下载卡死/失败后重启）时提示未下载，不假报下载中',
  piAiUpstreamText({ preference: 'latest' }) === '未下载（拨 OFF 再拨 ON 重试）')
const { piAiToggleState } = moduleExports
rowsCheck('开关勾态 = preference 是否 latest', piAiToggleState({ preference: 'latest' }).enabled === true && piAiToggleState({ preference: 'dsh' }).enabled === false)
rowsCheck('下载中态开关忙碌', piAiToggleState({ preference: 'latest', download: { at: 'x' } }).downloading === true)
rowsCheck('下载中态：开关保持勾着（拨动的意图还在），但 busy 置灰——退出再进页面也靠 download 字段认出来',
  piAiToggleState({ preference: 'latest', download: { at: 'x', version: '0.87.0', lines: [] } }).enabled === true
  && piAiToggleState({ preference: 'latest', download: { at: 'x', version: '0.87.0', lines: [] } }).downloading === true)

// ---- 推理等级文案（纯函数，不渲染）----
// 目录收录的是 listProviders 报上来的路由，会话里存着的 provider 可能不在其中（原生路由缺席、
// 模型下线的历史会话）：这时档位表拿不到，但会话已经定下的档位必须照显示，否则整段强度会是空的。
const efforts = { efforts: ['low', 'high', 'max'], default: 'high' }
rowsCheck('会话定了档位就显示该档位', reasoningTextOf('max', efforts, 'high') === 'Max')
rowsCheck('会话没定档位时落目录默认档', reasoningTextOf(undefined, efforts, 'high') === 'High')
rowsCheck('目录没默认档也没档位表时给「Default」', reasoningTextOf(undefined, { efforts: [] }, undefined) === 'Default')
rowsCheck('目录里没有这个模型时照会话档位显示', reasoningTextOf('max', undefined, undefined) === 'Max')
rowsCheck('档位表是 null 也照会话档位显示', reasoningTextOf('low', null, undefined) === 'Low')
rowsCheck('目录里没有这个模型、会话也没定档位时不显示', reasoningTextOf(undefined, undefined, undefined) === undefined)

// ---- 默认档位与目录默认选择（纯函数，不渲染）----
// 官方口径：`current.reasoningEffort ?? reasoning.defaultEffort`——目录没声明默认档就显示
// 「Default」（官方 zh/en 字典里都是这个字面值），不能拿档位表首档顶替（那等于替用户选了一个他没选过的档位）。
rowsCheck('目录声明了默认档就用它', defaultEffortOf({ reasoning: { efforts: ['low', 'high'], default: 'high' } }) === 'high')
rowsCheck('目录没声明默认档时不用首档兜底', defaultEffortOf({ reasoning: { efforts: ['low', 'high'] } }) === undefined)
rowsCheck('没有档位表就没有默认档', defaultEffortOf({ reasoning: undefined }) === undefined)
rowsCheck('模型不存在时没有默认档', defaultEffortOf(undefined) === undefined)

// 目录 RPC 里的宿主默认选择：没有目录服务的实例靠它兜底（官方 current 的另一半）
rowsCheck('目录默认选择原样读出', normalizeSelection({ provider: 'deepseek', model: 'v4', reasoningEffort: 'max' }).reasoningEffort === 'max')
rowsCheck('默认选择没档位时就是没有档位', normalizeSelection({ provider: 'deepseek', model: 'v4' }).reasoningEffort === undefined)
rowsCheck('默认选择形状不对当作没有', normalizeSelection({ provider: 'deepseek' }) === undefined)
rowsCheck('默认选择为空当作没有', normalizeSelection(null) === undefined)

// ---- 共享额度快照的广播（设置页刷新/删除后，座位指示器与 /model 命令要立刻跟上）----
const { onPlanChange, mergePlanAccount, dropPlanAccount } = moduleExports
const broadcasts = []
const stopListening = onPlanChange((payload) => { broadcasts.push(payload) })

mergePlanAccount({ id: 'kimi-coding', balances: [{ label: '余额', value: '¥1.00' }], windows: [], fetchedAt: 'a' })
rowsCheck('单卡刷新会广播新快照', broadcasts.length === 1)
rowsCheck('快照里没有这一家时补上（不是丢掉）', Array.isArray(broadcasts[0].accounts) && broadcasts[0].accounts.some((a) => a.id === 'kimi-coding'))

mergePlanAccount({ id: 'kimi-coding', balances: [{ label: '余额', value: '¥2.00' }], windows: [], fetchedAt: 'b' })
const same = broadcasts[1].accounts.filter((a) => a.id === 'kimi-coding')
rowsCheck('同一家再刷是原地覆盖', broadcasts.length === 2 && same.length === 1 && same[0].balances[0].value === '¥2.00')

dropPlanAccount('kimi-coding')
rowsCheck('删除某家也会广播且把它剔掉', broadcasts.length === 3 && broadcasts[2].accounts.every((a) => a.id !== 'kimi-coding'))

stopListening()
mergePlanAccount({ id: 'deepseek', balances: [], windows: [], fetchedAt: 'c' })
rowsCheck('退订之后不再收到', broadcasts.length === 3)

// ---- 「添加供应商」下拉的选中状态 / 刷新结果判定（纯函数，不渲染）----
// 路由配好了但没密钥（deepseek 由插件 config 声明，天生就是这个样子）时不能禁选：
// 禁选之后用户既加不了新的，卡片上也没地方补 key。
const { presetPickState, refreshFailure } = moduleExports
const fresh = presetPickState({ id: 'kimi-coding', label: 'Kimi' })
rowsCheck('没配过的预设可选、无标记', fresh.disabled === false && fresh.tag === null)
const donePick = presetPickState({ id: 'kimi-coding', label: 'Kimi', configured: true })
rowsCheck('配好且密钥在 → 禁选并标已配置', donePick.disabled === true && donePick.tag === '已配置')
const keylessPick = presetPickState({ id: 'deepseek', label: 'DeepSeek', configured: true, missingKey: true })
rowsCheck('配了但缺密钥 → 可选并标缺密钥', keylessPick.disabled === false && keylessPick.tag === '缺密钥')

// 宿主 refresh/test 一律回 200，成败看 body 的 ok：没配 key 时 ok=false、原因在 account.error。
// 只判 account 在不在，就会在"未配置 key"的卡片上弹一句"✓ 余量已刷新"。
rowsCheck('ok:true 算成功', refreshFailure({ ok: true, account: { id: 'deepseek' } }) === undefined)
rowsCheck('没密钥时把原因带出来',
  refreshFailure({ ok: false, account: { error: 'DEEPSEEK_API_KEY 没有值' } }) === 'DEEPSEEK_API_KEY 没有值')
rowsCheck('缺 ok 但有 account.error 也算失败', refreshFailure({ account: { error: '解析失败' } }) === '解析失败')
rowsCheck('既没 ok 也没原因时给兜底文案', refreshFailure(undefined) === '未知错误')

// ---- 「刷新全部」的完成提示（用户 11-25 批注：全成功不带家数；有失败以「个」计）----
// 统计口径：payload.accounts 里每一行算一家；error 非空 = 失败（原因仍看卡片告警 chip）。
const { refreshAllSummary } = moduleExports
const hasSummary = typeof refreshAllSummary === 'function'
const okSummary = hasSummary ? refreshAllSummary({ accounts: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }) : ''
rowsCheck('刷新全部：全成功 → 不带家数（已刷新全部 provider 的余量）',
  hasSummary && okSummary === '已刷新全部 provider 的余量', okSummary)
const badSummary = hasSummary ? refreshAllSummary({ accounts: [{ id: 'a' }, { id: 'b', error: 'HTTP 403' }, { id: 'c', error: '解析失败' }] }) : ''
rowsCheck('刷新全部：有失败 → 家数与失败数以「个」计',
  hasSummary && badSummary.indexOf('3') !== -1 && badSummary.indexOf('2 个失败') !== -1, badSummary)
rowsCheck('刷新全部：空/脏 payload 不炸、回落全成功文案',
  hasSummary && refreshAllSummary(undefined) === '已刷新全部 provider 的余量'
    && refreshAllSummary({ accounts: null }) === '已刷新全部 provider 的余量'
    && refreshAllSummary({ accounts: [null, 42, { id: 'x' }] }) === '已刷新全部 provider 的余量')

// ---- 官方账号余额拆分后的取数口径（用户 11-25 批注：hover 显示「CNY 充值余额｜CNY 赠金」，
//      chip / 短文案仍要充值+赠金合计）----
// balances 拆成两条钱包明细；合计单独走 balanceTotal，五处取数口（headlineChips / quotaShortOf /
// quotaTextOf / summaryOf / 保存密钥 toast）统一走 balanceTotalOf，缺省回落 balances[0]。
const { quotaShortOf, quotaTipOf } = moduleExports
const official = {
  id: 'deepseek-account', kind: 'balance',
  balances: [{ label: 'CNY 充值余额', value: '¥45.20' }, { label: 'CNY 赠金', value: '¥9.90' }],
  balanceTotal: '¥55.10',
}
rowsCheck('余额拆分：hover 明细逐行列出充值余额与赠金',
  quotaTipOf(official) === 'CNY 充值余额 ¥45.20 ｜ CNY 赠金 ¥9.90', quotaTipOf(official))
rowsCheck('余额拆分：chip 短文案用合计（balanceTotal）', quotaShortOf(official) === '¥55.10', quotaShortOf(official))
rowsCheck('余额拆分：headline chip 用合计', (() => {
  const chips = headlineChips(official)
  return chips.length === 1 && chips[0].text === '¥55.10'
})(), JSON.stringify(headlineChips(official)))
rowsCheck('余额拆分：无 balanceTotal 时回落 balances[0]（其它 provider 回归）',
  quotaShortOf({ id: 'x', kind: 'balance', balances: [{ label: '余额', value: '¥1.00' }] }) === '¥1.00')


// ---- 老 provider id 的别名（会话里记着 deepseek-official 的那些）----
// 官方 llm-deepseek 时代的会话记的是 deepseek-official，那条路由已经被本插件接管掉了：
// 不折的话宿主 prompt() 会直接拒（no adapter serves provider …），连消息都发不出去。
const { aliasSelection } = moduleExports
const catalog = [
  { id: 'deepseek', name: 'DeepSeek', models: [{ id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', reasoning: { efforts: ['low', 'high', 'max'], default: 'high' } }] },
]
rowsCheck('老 id + 模型都在目录里 → 折到现在的路由',
  JSON.stringify(aliasSelection({ provider: 'deepseek-official', model: 'deepseek-v4-flash' }, catalog))
    === JSON.stringify({ provider: 'deepseek', model: 'deepseek-v4-flash' }))
rowsCheck('档位在新模型支持时带过去',
  aliasSelection({ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max' }, catalog).reasoningEffort === 'max')
rowsCheck('档位在新模型没有时丢掉（两套适配器档位表不一定一致）',
  aliasSelection({ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'minimal' }, catalog).reasoningEffort === undefined)
rowsCheck('目标 provider 不在目录里 → 原样返回，不乱指',
  aliasSelection({ provider: 'deepseek-official', model: 'deepseek-v4-flash' }, [{ id: 'kimi-coding', name: 'Kimi', models: [] }]).provider === 'deepseek-official')
rowsCheck('模型对不上 → 原样返回',
  aliasSelection({ provider: 'deepseek-official', model: 'deepseek-v2' }, catalog).provider === 'deepseek-official')
rowsCheck('目录还没加载时不折', aliasSelection({ provider: 'deepseek-official', model: 'deepseek-v4-flash' }, undefined).provider === 'deepseek-official')
rowsCheck('不是别名的原样返回',
  aliasSelection({ provider: 'kimi-coding', model: 'kimi-k2' }, catalog).provider === 'kimi-coding')
rowsCheck('没有选择时还是 undefined', aliasSelection(undefined, catalog) === undefined)

// ---- 声明模型的推理档位（用户 P0）：官方目录条目没有 reasoning 档位表时，
// 从本插件详情合成阶梯，档位选择不再锁死。两个分支都要钉住。
const { withEffortLadder } = moduleExports
const noLadderModel = { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }
rowsCheck('declared 详情没写档位 → 默认阶梯 low/medium/high（编辑器勾「推理」就够）',
  JSON.stringify(withEffortLadder(noLadderModel, { id: 'deepseek-v4.1-flash', provider: 'opencode-go', reasoning: true, thinkingLevels: [] })?.reasoning)
    === JSON.stringify({ efforts: ['low', 'medium', 'high'], default: undefined }))
rowsCheck('声明里手写了 reasoningEfforts → 用声明的档位表',
  JSON.stringify(withEffortLadder(noLadderModel, { id: 'deepseek-v4.1-flash', provider: 'opencode-go', reasoning: true, thinkingLevels: ['low', 'high', 'max'] })?.reasoning)
    === JSON.stringify({ efforts: ['low', 'high', 'max'], default: undefined }))
rowsCheck('目录条目自带档位表 → 原样保留，不覆盖',
  withEffortLadder({ id: 'm', name: 'm', reasoning: { efforts: ['tiny'], default: 'tiny' } }, { id: 'm', provider: 'p', reasoning: true, thinkingLevels: [] })
    ?.reasoning?.efforts?.[0] === 'tiny')
rowsCheck('详情没标推理（目录外也没勾）→ 不合成，档位保持锁死',
  withEffortLadder(noLadderModel, { id: 'deepseek-v4.1-flash', provider: 'opencode-go', thinkingLevels: [] }) === noLadderModel)
rowsCheck('没有详情 → 原样返回', withEffortLadder(noLadderModel, undefined) === noLadderModel)

// ---- issue #3：删除前的配置导出 ----
// 删除一次做两件事（清路由 + 清凭据）且不可撤销，手写配置一起没。导出是界面上唯一
// 成本够低的补救，所以它有两条硬要求：内容要能贴回 settings.yaml，且**绝不能带出密钥值**
// （浏览器端本来就拿不到真值，只能拿到掩码——导出里出现真值就说明哪里的边界破了）。
const { routeYamlOf } = moduleExports
const exported = routeYamlOf({
  id: 'opencode-go',
  displayName: 'OpenCode Go',
  api: 'openai-completions',
  baseUrl: 'https://opencode.ai/zen/go/v1',
  apiKeyEnv: 'OPENCODE_GO_API_KEY',
  keyHint: 'sk-****abcd',
})
rowsCheck('导出以 provider id 开头（能直接贴回 providers 段）', exported.trim().indexOf('opencode-go:') !== -1)
rowsCheck('导出带 api', exported.indexOf('api: openai-completions') !== -1)
rowsCheck('导出带 baseURL', exported.indexOf('baseURL: https://opencode.ai/zen/go/v1') !== -1)
rowsCheck('导出带凭据名', exported.indexOf('apiKeyEnv: OPENCODE_GO_API_KEY') !== -1)
rowsCheck('导出不含掩码密钥值', exported.indexOf('sk-') === -1)
rowsCheck('导出提醒凭据值没带出来', exported.indexOf('凭据值不导出') !== -1)
const minimal = routeYamlOf({ id: 'x' })
rowsCheck('字段缺省时不瞎补空值', minimal.indexOf('api:') === -1 && minimal.indexOf('baseURL:') === -1)
rowsCheck('缺省时仍以 id 开头', minimal.trim().split('\n').pop() === 'x:' || minimal.indexOf('x:') !== -1)

// ---- issue #1（顺带报的写入路径坑）：添加/更新供应商不能整段覆盖已有 route ----
// 宿主 applyPathOp 对「路径正好到对象本身」的 set 是整段替换，对带字段名的 set 是
// `{...child, [field]: value}`。原来发的是前者，于是对一个已有 route 点一次「确认添加」，
// 手写的 models / compat.thinkingFormat / retryPolicy 会跟着一起消失。这里把「路径必须带
// 字段名」钉成断言：它就是那个数据丢失洞的根因，改回整段 set 会立刻变红。
const { providerSaveOps, isRouteConfigured } = moduleExports
const saveOps = providerSaveOps('opencode-go', {
  api: 'openai-completions',
  baseURL: 'https://opencode.ai/zen/go/v1',
  apiKeyEnv: 'OPENCODE_GO_API_KEY',
})
rowsCheck('每个 op 的路径都带字段名（不是整段 set）', saveOps.every((op) => Array.isArray(op.path) && op.path.length === 3))
rowsCheck('没有一个指向 route 对象本身的 op', saveOps.every((op) => op.path.length !== 2))
rowsCheck('op 都落在同一段 providers.<id> 下',
  saveOps.every((op) => op.path[0] === 'providers' && op.path[1] === 'opencode-go'))
rowsCheck('三个字段都写', saveOps.map((op) => op.path[2]).join(',') === 'api,baseURL,apiKeyEnv')
rowsCheck('值来自表单', saveOps.find((op) => op.path[2] === 'baseURL').value === 'https://opencode.ai/zen/go/v1')
const trimmedOps = providerSaveOps('x', { api: 'a', baseURL: '  https://y/z  ', apiKeyEnv: ' K ' })
rowsCheck('baseURL 与凭据名去掉首尾空白',
  trimmedOps.find((op) => op.path[2] === 'baseURL').value === 'https://y/z'
    && trimmedOps.find((op) => op.path[2] === 'apiKeyEnv').value === 'K')
const emptyOps = providerSaveOps('x', { api: '', baseURL: 'https://y', apiKeyEnv: '' })
rowsCheck('空字段不发 op（不把已有的值抹成空串）', emptyOps.length === 1 && emptyOps[0].path[2] === 'baseURL')
rowsCheck('全空时一个 op 都不发', providerSaveOps('x', {}).length === 0)

rowsCheck('预设里标了 configured 才算已配置',
  isRouteConfigured([{ id: 'kimi-coding', configured: true }], 'kimi-coding') === true)
rowsCheck('预设里没有这条就不算已配置',
  isRouteConfigured([{ id: 'kimi-coding', configured: true }], 'other') === false)
rowsCheck('configured 不是 true 不算已配置',
  isRouteConfigured([{ id: 'kimi-coding', configured: false }], 'kimi-coding') === false)
rowsCheck('清单拿不到时不瞎认已配置', isRouteConfigured(undefined, 'kimi-coding') === false)

// ---- 能力徽章：详情按 provider + id 索引，能力未知不打徽章 ----
// 详情索引原来用模型 id 单键，而跨 provider 重名在 pi-ai 目录里是常态（实测 claude-opus-5 同时
// 属于 anthropic / cloudflare-ai-gateway 等 7 家），后读到的那份会盖掉前面那家；能力字段则只有
// pi-ai 目录一条链路，自定义模型 id 查不到就永远没有「视觉」徽章（详情卡也不会出）。
const { lookupDetail, capabilityBadges, capabilityKeysOf, capabilitiesKnown, modelRow, modelTip } = moduleExports

/** 把 react 桩造出来的元素树拍成文本：只为了断言行里 / 卡片上写了什么。 */
function flattenText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flattenText).join('')
  if (typeof node === 'object' && Array.isArray(node.children)) return flattenText(node.children)
  return ''
}

// 合并版数据层：双索引（provider/id 首选 + 裸 id 兜底）由 lookupDetail 消费；
// 索引构建在 loadModelDetailMap（异步，此处按同一键式离线复刻），local-patches.mjs 另有覆盖。
const capsApi = [lookupDetail, capabilityBadges, capabilitiesKnown, modelRow, modelTip]
rowsCheck('provider+id 索引与能力判定的纯函数都导出了（离线可测）', capsApi.every((fn) => typeof fn === 'function'))

const detailPayload = [
  { id: 'claude-opus-5', provider: 'anthropic', name: 'Claude Opus 5', vision: true, video: false, reasoning: true, thinkingLevels: ['high'], contextWindow: 200000 },
  { id: 'claude-opus-5', provider: 'cloudflare-ai-gateway', name: 'Claude Opus 5', vision: false, video: false, reasoning: false, thinkingLevels: [], contextWindow: 100000 },
  { id: 'deepseek-flash', provider: 'opencode-go', name: 'DeepSeek V4.1 Flash', vision: true, video: false, contextWindow: 1000000, maxTokens: 384000 },
]
const indexed = {}
for (const d of detailPayload) {
  indexed[d.provider + '/' + d.id] = d
  if (indexed[d.id] === undefined) indexed[d.id] = d
}
const detailAt = (provider, id) => lookupDetail(indexed, provider, id)

rowsCheck('同名模型两家各是一条，互不覆盖',
  detailAt('anthropic', 'claude-opus-5')?.contextWindow === 200000
    && detailAt('cloudflare-ai-gateway', 'claude-opus-5')?.contextWindow === 100000)
rowsCheck('裸 id 兜底：老宿主不下发 provider 时仍能查到（合并版双索引）',
  lookupDetail({ 'solo-model': { id: 'solo-model', provider: 'p' } }, 'p', 'solo-model')?.id === 'solo-model')

const rowText = (model, account) => (typeof modelRow === 'function' ? flattenText(modelRow(model, account, indexed)) : '')
rowsCheck('自定义模型（route 声明了 image）拿得到「视觉」徽章',
  rowText({ id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash' }, { id: 'opencode-go' }).indexOf('视觉') !== -1)
rowsCheck('同名模型在没视觉的那家不出视觉徽章（不串味）',
  rowText({ id: 'claude-opus-5', name: 'Claude Opus 5' }, { id: 'cloudflare-ai-gateway' }).indexOf('视觉') === -1)
rowsCheck('同名模型在有视觉的那家照旧出徽章',
  rowText({ id: 'claude-opus-5', name: 'Claude Opus 5' }, { id: 'anthropic' }).indexOf('视觉') !== -1)

// 「声明」不再进能力列（用户批注：目录外模型保存后多出一枚不明所以的徽标，看着像能力）；
// 来源说明只留在悬浮详情卡。离线钉住这两个面（tipText 见下方定义）。
const declaredDetail = { id: 'declared-model', provider: 'opencode-go', name: 'Declared Model', reasoning: true, source: 'declared', thinkingLevels: [] }
indexed['opencode-go/declared-model'] = declaredDetail
indexed['declared-model'] = declaredDetail
// 行文本含悬浮详情卡（sourceDeclared 行也带「声明」二字），断言必须只看能力列单元格
const capsCellText = (el) => {
  const kids = Array.isArray(el?.children) ? el.children : []
  const cell = kids.find((k) => k !== null && typeof k === 'object' && String(k?.props?.className ?? '').indexOf('pv_mCaps') !== -1)
  return cell === undefined ? '' : flattenText(cell.children)
}
const declaredCapsText = capsCellText(modelRow({ id: 'declared-model', name: 'Declared Model' }, { id: 'opencode-go' }, indexed))
rowsCheck('declared 来源的行能力列没有「声明」徽标（真徽章照常）',
  declaredCapsText.indexOf('声明') === -1 && declaredCapsText.indexOf('推理') !== -1)

const unknownDetail = { id: 'mystery', provider: 'some-gateway' }
const tipText = (model, account, detail, details) => (typeof modelTip === 'function' ? flattenText(modelTip(model, account, detail, details)) : '')
rowsCheck('能力未知时不打任何徽章（未知不能渲染成「无视觉」）',
  typeof capabilityBadges === 'function' && capabilityBadges(unknownDetail).length === 0
    && typeof capabilitiesKnown === 'function' && capabilitiesKnown(unknownDetail) === false)
rowsCheck('能力未知时详情卡注明「能力未知」',
  tipText({ id: 'mystery', name: 'Mystery', contextWindow: 8000 }, { id: 'some-gateway' }, unknownDetail).indexOf('能力未知') !== -1)
rowsCheck('详情卡没有窗口时兜底到目录里的值',
  tipText({ id: 'mystery', name: 'Mystery', contextWindow: 8000 }, { id: 'some-gateway' }, unknownDetail)
    .indexOf((8000).toLocaleString('en-US')) !== -1)
rowsCheck('declared 来源的悬浮详情卡仍注明能力来自路由声明',
  tipText({ id: 'declared-model', name: 'Declared Model' }, { id: 'opencode-go' }, declaredDetail)
    .indexOf('能力来自这条路由的声明') !== -1)
rowsCheck('明确不支持（reasoning:false）照旧写「关闭」，不写成未知',
  tipText({ id: 'claude-opus-5', name: 'Claude Opus 5' }, { id: 'cloudflare-ai-gateway' }, detailAt('cloudflare-ai-gateway', 'claude-opus-5')).indexOf('关闭') !== -1)
rowsCheck('完全没详情时照旧说明没有本地元数据',
  tipText({ id: 'mystery', name: 'Mystery' }, { id: 'some-gateway' }, undefined).indexOf('该模型没有本地元数据') !== -1)

// ---- 「pi-ai 目录未收录」提示要跟事实走，不能跟链路标记走（用户 11-16 报的真实故障）----
// 现场复刻：deepseek-local 的 DeepSeek-V4-Flash 不在 pi-ai 目录里。编辑保存后客户端乐观更新把
// 详情 source 标成 'declared' → 提示在；重进模型服务页，宿主 /provider/models 的 mergeRouteModels
// 会先为它合成一条详情且**不标 source**（undefined），withDeclaredModels 见 key 已存在就跳过 →
// source 既不是 'declared'，于是提示消失。判据必须是「目录未收录」这个事实。
const outsideCatalogDetail = { id: 'DeepSeek-V4-Flash', provider: 'deepseek-local', name: 'DeepSeek-V4-Flash', reasoning: true, contextWindow: 131072, maxTokens: 8192, thinkingLevels: [] }
rowsCheck('宿主合成详情（source 缺席）也注明 pi-ai 目录未收录：刷新后提示不再消失',
  tipText({ id: 'DeepSeek-V4-Flash', name: 'DeepSeek-V4-Flash' }, { id: 'deepseek-local' }, outsideCatalogDetail)
    .indexOf('pi-ai 目录未收录') !== -1)
rowsCheck('目录收录（source=pi-ai）不写「未收录」提示',
  tipText({ id: 'claude-opus-5', name: 'Claude Opus 5' }, { id: 'anthropic' },
    { id: 'claude-opus-5', provider: 'anthropic', name: 'Claude Opus 5', source: 'pi-ai', vision: true, reasoning: true, contextWindow: 200000, thinkingLevels: [] })
    .indexOf('pi-ai 目录未收录') === -1)
rowsCheck('适配器自报（source=adapter）不写「来自路由声明」提示',
  tipText({ id: 'm1', name: 'M1' }, { id: 'modlens-zai' }, { id: 'm1', provider: 'modlens-zai', source: 'adapter', reasoning: true })
    .indexOf('pi-ai 目录未收录') === -1)
rowsCheck('提示文案用「未收录」措辞（用户 11-16 指定）',
  tipText({ id: 'declared-model', name: 'Declared Model' }, { id: 'opencode-go' }, declaredDetail)
    .indexOf('（pi-ai 目录未收录）') !== -1)
// ---- 判据要按「模型 id 在目录任意家名下」算，不能只看本路由详情的 source（用户 11-16 报）----
// 现场复刻：zai-coding-cn-st 是跟随 zai-coding-cn 的 custom 路由，模型在 pi-ai 目录里
// （挂在 zai-coding-cn 名下）。宿主 mergeRouteModels 先为 (zai-coding-cn-st, glm-5.3-flash)
// 合成**不带 source** 的详情，withDeclaredModels 见键已存在就跳过——只看本条 source 会把
// 目录里的模型误报成「未收录」。目录里任何一家有同 id 的 pi-ai 条目就算已收录
// （与 resolveAddDefaults ①「跨供应商同名就是官方参数」同一先例）。
const zaiFollowDetails = {
  'zai-coding-cn/glm-5.3-flash': { id: 'glm-5.3-flash', provider: 'zai-coding-cn', source: 'pi-ai', name: 'GLM-5.3-Flash', contextWindow: 1000000, maxTokens: 131072, vision: true, reasoning: true, thinkingLevels: ['low', 'high'] },
  'zai-coding-cn-st/glm-5.3-flash': { id: 'glm-5.3-flash', provider: 'zai-coding-cn-st', name: 'GLM-5.3-Flash', contextWindow: 1000000, reasoning: true, thinkingLevels: [] },
}
rowsCheck('跟随目录的 custom 路由（zai-coding-cn-st）：同 id 在目录另一家名下 → 不写「未收录」',
  tipText({ id: 'glm-5.3-flash', name: 'GLM-5.3-Flash' }, { id: 'zai-coding-cn-st' },
    zaiFollowDetails['zai-coding-cn-st/glm-5.3-flash'], zaiFollowDetails)
    .indexOf('pi-ai 目录未收录') === -1)
rowsCheck('真目录外（deepseek-local 的 V4-Flash，全目录无此 id）→ 提示照旧显示',
  tipText({ id: 'DeepSeek-V4-Flash', name: 'DeepSeek-V4-Flash' }, { id: 'deepseek-local' },
    outsideCatalogDetail, zaiFollowDetails)
    .indexOf('pi-ai 目录未收录') !== -1)

// ---- 思考档位（用户批注：编辑器/添加表单要能自定义 reasoningEfforts，不用手写 yaml）----
// 语义照官方 resolver：键 = 7 规范档、值 = 线值（off 可 null = 不发送）、≥1 非 off 档。
const { EFFORT_LEVELS, DEFAULT_EFFORT_LADDER, EFFORT_FAMILY_LADDERS, effortsDraftOf, prefillEffortsOf, effortsToDeclared } = moduleExports
rowsCheck('规范档位表 = 官方 7 档且顺序一致',
  JSON.stringify(EFFORT_LEVELS) === JSON.stringify(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']))
rowsCheck('默认兜底阶梯是 low/medium/high',
  JSON.stringify(DEFAULT_EFFORT_LADDER) === JSON.stringify(['low', 'medium', 'high']))
rowsCheck('内置家族档位表覆盖主流模型系（键是模型系前缀不是规范档）',
  EFFORT_FAMILY_LADDERS.length >= 8
    && EFFORT_FAMILY_LADDERS.every(function (pair) { return EFFORT_LEVELS.indexOf(pair[0]) === -1 && pair[1].length > 0 })
    && EFFORT_FAMILY_LADDERS.some(function (pair) { return pair[0] === 'deepseek' }))
rowsCheck('声明档位解析成草稿：对象进、false/缺失不进',
  JSON.stringify(effortsDraftOf({ id: 'm', reasoningEfforts: { low: 'low', high: 'high', max: 'max' } }))
    === JSON.stringify({ low: 'low', high: 'high', max: 'max' })
    && effortsDraftOf({ id: 'm', reasoningEfforts: false }) === undefined
    && effortsDraftOf({ id: 'm' }) === undefined)
rowsCheck('off:null 解析为空线值（不发送参数），未知键不进草稿',
  JSON.stringify(effortsDraftOf({ id: 'm', reasoningEfforts: { off: null, low: 'low', ultra: 'x' } }))
    === JSON.stringify({ off: '', low: 'low' }))
const smokeSiblings = {
  'p/a': { id: 'a', provider: 'p', source: 'pi-ai', thinkingLevels: ['low', 'high', 'max'] },
  'p/b': { id: 'b', provider: 'p', source: 'pi-ai', thinkingLevels: ['low', 'high', 'max'] },
  'p/c': { id: 'c', provider: 'p', source: 'adapter', thinkingLevels: ['high', 'max'] },
  'p/d': { id: 'd', provider: 'p', source: 'declared', thinkingLevels: ['minimal'] },
}
rowsCheck('兄弟模型预填取众数、按规范序排列、declared 兄弟不参与',
  JSON.stringify(prefillEffortsOf(undefined, smokeSiblings, 'p')) === JSON.stringify({ low: 'low', high: 'high', max: 'max' }))
rowsCheck('声明原文优先于兄弟预填',
  JSON.stringify(prefillEffortsOf({ id: 'e', reasoningEfforts: { high: 'high' } }, smokeSiblings, 'p'))
    === JSON.stringify({ high: 'high' }))
rowsCheck('兄弟缺失时回默认阶梯且恒等线值',
  JSON.stringify(prefillEffortsOf(undefined, undefined, 'p')) === JSON.stringify({ low: 'low', medium: 'medium', high: 'high' }))
rowsCheck('内置家族表按模型 id 前缀命中：deepseek 系 = low/high/max（pi-ai 数据众数）',
  JSON.stringify(prefillEffortsOf(undefined, undefined, 'p', 'deepseek-v4.1-flash')) === JSON.stringify({ low: 'low', high: 'high', max: 'max' }))
rowsCheck('未知模型系回全局档位（用户批注：实在未知继承全局）',
  JSON.stringify(prefillEffortsOf(undefined, undefined, 'p', 'my-custom')) === JSON.stringify({ low: 'low', medium: 'medium', high: 'high' }))
rowsCheck('序列化：off 留空写 null、声明原文未知键原样带回',
  JSON.stringify(effortsToDeclared({ off: '', low: 'low', max: 'ultra' }, { id: 'm', reasoningEfforts: { note: 'keep', low: 'low' } }).value)
    === JSON.stringify({ note: 'keep', off: null, low: 'low', max: 'ultra' }))
rowsCheck('校验：只有 off 拒绝；非 off 空线值拒绝；合法无错',
  effortsToDeclared({ off: '' }, undefined).error !== undefined
    && effortsToDeclared({ low: '' }, undefined).error !== undefined
    && effortsToDeclared({ low: 'low', high: 'high' }, undefined).error === undefined)

if (failures > 0) throw new Error(`桥接明细有 ${failures} 条断言没过`)

// ---- i18n：字典完整性 + 插值辅助 + 纯函数的双语输出 ----
// 这套断言的口径：文案一律由 t() 现取、不在模块顶层缓存——所以切 <html lang> 再调同一个纯函数，
// 输出必须跟着变。官方 locale 服务缺席时 localT 是权威（apply 里 bind 优先），这里测的正是兜底路径。
const { LOCAL_DICT, localT, tf, shortWindowLabel, relativeTime, resetCountdownText } = moduleExports
let i18nFailures = 0
function i18nCheck(name, cond) {
  console.log((cond ? '  ok ' : '  FAIL ') + name)
  if (!cond) i18nFailures += 1
}
/** 有没有汉字：英文文案里混进汉字 = 字典漏译，最典型的漏法。 */
function hasHan(text) {
  return /[\u4e00-\u9fff]/.test(String(text))
}
/** 造一条「体检没过被跳过」的桥接行（zh/en 两边都要看同一条）。 */
function skipRowOf() {
  const rows = piAiBridgeRows(
    { active: true, piAiVersion: '0.85.1', source: 'dependency', rejected: [{ version: '0.86.0', error: 'x' }] },
    undefined,
  )
  return rows.find((r) => r.key === 'skip-0')
}

// 1) 字典完整性：键集合一致 + 两边非空 + 中文侧带汉字 / 英文侧不残留汉字
const zhKeys = Object.keys(LOCAL_DICT.zh).sort()
const enKeys = Object.keys(LOCAL_DICT.en).sort()
const missingInEn = zhKeys.filter((k) => enKeys.indexOf(k) === -1)
const missingInZh = enKeys.filter((k) => zhKeys.indexOf(k) === -1)
i18nCheck('zh/en 键集合一致（英文缺键 = 英文环境露中文）'
  + (missingInEn.length > 0 ? '；en 缺 ' + missingInEn.join(',') : '')
  + (missingInZh.length > 0 ? '；zh 缺 ' + missingInZh.join(',') : ''),
  missingInEn.length === 0 && missingInZh.length === 0)
i18nCheck('键数量非零且 zh/en 相等', zhKeys.length > 0 && zhKeys.length === enKeys.length)
const emptyKeys = zhKeys.filter((k) => String(LOCAL_DICT.zh[k]).trim() === '' || String(LOCAL_DICT.en[k]).trim() === '')
i18nCheck('每个 key 在 zh 与 en 都非空' + (emptyKeys.length > 0 ? '；空值 ' + emptyKeys.join(',') : ''), emptyKeys.length === 0)
const hanInEn = enKeys.filter((k) => hasHan(LOCAL_DICT.en[k]))
i18nCheck('en 值里不残留汉字' + (hanInEn.length > 0 ? '；漏译 ' + hanInEn.join(',') : ''), hanInEn.length === 0)
;['nav', 'tabProviders', 'addProvider'].forEach((key) => {
  i18nCheck('保留原有 key：' + key, LOCAL_DICT.zh[key] !== undefined && LOCAL_DICT.en[key] !== undefined)
})

// 2) 语言判定：localT 以 <html lang> 为准（zh 开头才中文，否则英文）
useLang('zh-Hans-CN')
const zhNav = localT('nav')
useLang('en-US')
const enNav = localT('nav')
i18nCheck('localT 跟随 <html lang> 切换',
  zhNav === LOCAL_DICT.zh.nav && enNav === LOCAL_DICT.en.nav && zhNav !== enNav)

// 3) 插值辅助 tf(key, params)：模板取字典值，{name} 逐处替换（上一段停在 en，切回中文再断）
useLang('zh-CN')
i18nCheck('tf 正常替换', typeof tf === 'function' && tf('toast.refreshed', { name: 'Kimi' }) === 'Kimi 余量已刷新')
i18nCheck('tf 参数值也过 t()（嵌套 key 不露原文）',
  typeof tf === 'function' && tf('quota.remaining', { percent: 30 }) === '余 30%')
i18nCheck('tf 多处占位都替换',
  typeof tf === 'function' && tf('m.noMatch', { query: 'k2' }) === '没有匹配「k2」的模型')
// 缺参是**原样留着占位符**（不是静默删掉，也不是 undefined）：漏传时文案里直接看得见 {name}，
// 比悄悄少一段字好排查。undefined/null 则当空串——那是显式传了个空值，不是漏传。
i18nCheck('tf 缺参原样留占位符、不出 undefined',
  typeof tf === 'function' && tf('toast.refreshed', {}) === '{name} 余量已刷新'
    && tf('toast.refreshed', {}).indexOf('undefined') === -1)
i18nCheck('tf 显式传 undefined/null 当空串',
  typeof tf === 'function' && tf('toast.refreshed', { name: undefined }) === ' 余量已刷新'
    && tf('toast.refreshed', { name: null }) === ' 余量已刷新')
i18nCheck('tf 不传 params 也不炸（无占位模板）', typeof tf === 'function' && tf('nav') === '模型服务')
i18nCheck('tf 传 null 也不炸', typeof tf === 'function' && tf('nav', null) === '模型服务')
// 正则元字符与 $& 这类替换串特殊 token：必须当字面量，不能被 replace 语义吞掉
// 用 toast.refreshed（{name} 占位）验：删掉 prov.credStoredAs 后这里不能再引用它
i18nCheck('tf 参数里的正则元字符按字面处理',
  typeof tf === 'function' && tf('toast.refreshed', { name: 'A$&(B)[C]\D+*?' }) === 'A$&(B)[C]\D+*? 余量已刷新')
i18nCheck('tf 参数里的 $& 不被当成替换模式展开',
  typeof tf === 'function' && tf('toast.refreshed', { name: '$&' }) === '$& 余量已刷新')
i18nCheck('tf 参数里的花括号原样带出',
  typeof tf === 'function' && tf('toast.refreshed', { name: '{x}' }).indexOf('{x}') !== -1)
i18nCheck('tf 未知 key 回退成 key 本身', typeof tf === 'function' && tf('nope.not.a.key') === 'nope.not.a.key')

// 4) 纯函数在两种语言下输出不同且符合预期
useLang('zh-CN')
const zhWin = shortWindowLabel('5 小时窗口')
const zhReset = resetCountdownText(new Date(Date.now() - 60000).toISOString())
const zhRel = relativeTime(new Date(Date.now() - 60000).toISOString())
const zhRelUnder = relativeTime(new Date(Date.now() - 30000).toISOString())
const zhRow = piAiBridgeRows({ active: true, piAiVersion: '0.85.1', source: 'dependency' }, undefined)[0]
const zhUpstream = piAiUpstreamText({ preference: 'dsh' })
const zhUpstreamChecked = piAiUpstreamText({ preference: 'latest', safeVersions: ['0.86.0'], needsRestart: true })
const zhUpdated = piAiUpstreamText({
  preference: 'latest',
  safeVersions: ['0.87.0', '0.87.1'],
  needsRestart: true,
  lastCheck: { at: 'x', latest: '0.87.1', installed: '0.87.1' },
})
const zhOffPending = piAiUpstreamText({ preference: 'dsh', safeVersions: ['0.87.0'], needsRestart: true })
const zhYaml = exported
const zhCaps = capabilityBadges({ id: 'm', vision: true, reasoning: true, video: true })
const zhSkip = skipRowOf()

useLang('en-US')
const enWin = shortWindowLabel('5 小时窗口')
const enReset = resetCountdownText(new Date(Date.now() - 60000).toISOString())
const enRel = relativeTime(new Date(Date.now() - 60000).toISOString())
const enRelUnder = relativeTime(new Date(Date.now() - 30000).toISOString())
const enRow = piAiBridgeRows({ active: true, piAiVersion: '0.85.1', source: 'dependency' }, undefined)[0]
const enUpstream = piAiUpstreamText({ preference: 'dsh' })
const enUpstreamChecked = piAiUpstreamText({ preference: 'latest', safeVersions: ['0.86.0'], needsRestart: true })
const enUpdated = piAiUpstreamText({
  preference: 'latest',
  safeVersions: ['0.87.0', '0.87.1'],
  needsRestart: true,
  lastCheck: { at: 'x', latest: '0.87.1', installed: '0.87.1' },
})
const enOffPending = piAiUpstreamText({ preference: 'dsh', safeVersions: ['0.87.0'], needsRestart: true })
// 现取而不是复用 exported：exported 是模块顶层（默认语言）那次的结果，复用就测不出切语言
const enYaml = routeYamlOf({ id: 'opencode-go', apiKeyEnv: 'OPENCODE_GO_API_KEY' })
const enCaps = capabilityBadges({ id: 'm', vision: true, reasoning: true, video: true })
const enSkip = skipRowOf()

i18nCheck('窗口短名 zh 出 5h', zhWin === '5h')
i18nCheck('窗口短名 en 出 5h（英文源名也要认）', enWin === '5h')
i18nCheck('倒计时 zh = 即将重置', zhReset === '即将重置')
i18nCheck('倒计时 en = Resetting soon', enReset === 'Resetting soon' && !hasHan(enReset))
i18nCheck('相对时间 1 分钟前 = 1m（单位是机器口径，两边都不翻）', zhRel === '1m' && enRel === '1m')
i18nCheck('相对时间 30 秒前 = <1min', zhRelUnder === '<1min' && enRelUnder === '<1min')
i18nCheck('桥接版本行 zh 是中文来源档（dependency 归入 vendor 桶）', zhRow.value === '0.85.1（vendor）')
i18nCheck('桥接版本行 en 是英文来源档', enRow.value === '0.85.1 (vendor)' && !hasHan(enRow.value))
i18nCheck('开关 OFF 且未下载时 zh 不给文案（默认态不复读）', zhUpstream === undefined)
i18nCheck('开关 OFF 且未下载时 en 不给文案', enUpstream === undefined)
i18nCheck('待重启 zh = 已下载 0.86.0（重启生效）', zhUpstreamChecked === '已下载 0.86.0（重启生效）')
i18nCheck('待重启 en = 0.86.0 downloaded (restart to apply)', enUpstreamChecked === '0.86.0 downloaded (restart to apply)')
i18nCheck('拨 OFF 待回退 zh = 已下载 0.87.0（重启后回退官方）', zhOffPending === '已下载 0.87.0（重启后回退官方）')
i18nCheck('拨 OFF 待回退 en = 0.87.0 downloaded (restart to fall back to official)', enOffPending === '0.87.0 downloaded (restart to fall back to official)')
i18nCheck('自动更新 zh = 已更新 0.87.1（重启生效）', zhUpdated === '已更新 0.87.1（重启生效）')
i18nCheck('自动更新 en = 0.87.1 updated (restart to apply)', enUpdated === '0.87.1 updated (restart to apply)')
i18nCheck('跳过行 zh 带版本号与原因短语', zhSkip.text === '跳过 0.86.0：兼容性检查没通过')
i18nCheck('跳过行 en 带版本号与原因短语',
  enSkip.text === 'Skipped 0.86.0: compatibility check failed' && !hasHan(enSkip.text))
i18nCheck('导出 YAML zh 头注释是中文', zhYaml.indexOf('删除前导出的 route 配置') !== -1)
i18nCheck('导出 YAML en 头注释是英文',
  enYaml.indexOf('# dsh-llm-provider route config exported before deletion') !== -1 && !hasHan(enYaml))
i18nCheck('导出 YAML 两边都留 provider id、apiKeyEnv 与「不导出凭据值」提醒',
  zhYaml.indexOf('opencode-go:') !== -1 && enYaml.indexOf('opencode-go:') !== -1
    && zhYaml.indexOf('apiKeyEnv: OPENCODE_GO_API_KEY') !== -1 && enYaml.indexOf('apiKeyEnv: OPENCODE_GO_API_KEY') !== -1
    && zhYaml.indexOf('凭据值不导出') !== -1 && enYaml.indexOf('Credential values are not exported') !== -1)
i18nCheck('能力徽章 zh = 视觉/推理/视频', zhCaps.join(',') === '视觉,推理,视频')
i18nCheck('能力徽章 en = Vision/Reasoning/Video', enCaps.join(',') === 'Vision,Reasoning,Video' && !hasHan(enCaps.join(',')))

// 5) 徽章定位（能力未知不渲染成「无视觉」）在英文下同样成立
i18nCheck('en 下能力未知时不打徽章', capabilityBadges({ id: 'mystery', provider: 'g' }).length === 0)
i18nCheck('en 下 modelRow 出英文徽章',
  rowText({ id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash' }, { id: 'opencode-go' }).indexOf('Vision') !== -1)
i18nCheck('能力 id 是语言无关的稳定标识（徽章样式类靠它，切语言不断类）',
  typeof capabilityKeysOf === 'function'
    && capabilityKeysOf({ id: 'm', vision: true, reasoning: true, video: true }).join('/') === 'vision/reasoning/video')
i18nCheck('能力 id 与显示名是两回事（en 下显示名是英文、id 不变）',
  capabilityBadges({ id: 'm', vision: true }).join(',') === 'Vision'
    && capabilityKeysOf({ id: 'm', vision: true }).join(',') === 'vision')
i18nCheck('en 下详情卡的「能力未知」也走英文',
  tipText({ id: 'mystery', name: 'Mystery' }, { id: 'some-gateway' }, { id: 'mystery', provider: 'some-gateway' }).indexOf('unknown') !== -1)

useLang('zh-CN')

if (i18nFailures > 0) throw new Error(`i18n 断言有 ${i18nFailures} 条没过`)

console.log('\n冒烟通过：模型座位 + 设置页标签两个座位已注册，模型座位用负 priority 遮蔽官方占用者；' +
  '/model 在官方占用时让位、空闲时接管；pi-ai 桥接明细按版本/来源/跳过原因出正确的行；' +
  '推理等级在目录缺该模型时仍按会话已定的档位显示，默认档只认目录声明的那个；' +
  '模型详情按 provider + id 索引、跨 provider 重名不串味；能力未知不打徽章、详情卡注明「能力未知」；' +
  'zh/en 字典键集合一致、插值缺参原样留占位符，同一批纯函数在切 <html lang> 后输出跟着变')
