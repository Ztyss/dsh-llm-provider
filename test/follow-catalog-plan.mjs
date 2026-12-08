// 「跟随模型」落地判定（followCatalogPlan）的纯函数测试（对应 src/client/provider-edit.ts）。
//
// 宿主保存校验的解析顺序是 `request.api ?? base?.api ?? routeApi`：模型在校验目录里、
// 或这家目录恰好只有一种协议（routeApi 兜底）时，不写 api 也能存；多协议家 + 目录外
// 模型才需要显式协议。断言盯着几件容易错、后果又不小的事：
//   1. **判据跟宿主校验同源**——校验目录里有的模型不能被拦「目录外」（用户 12-08：
//      页面开着期间的过期快照 / 桥接目录与宿主目录版本错位都会造成误拦）；
//   2. **只看这次要保存的模型**——未勾选的目录外模型不拦；
//   3. **显式协议必须对勾选全集都成立**——协议是路由级的，写了就覆盖每个模型；
//   4. **证据不足宁可拦下**——目录内却查不到详情的模型不静默猜协议（猜错是请求期才炸）。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// 走 lib/client.js 而不是分模块：浏览器端是**单文件**产物（tsdown 把 src/client/ 全部
// 内联进 lib/client.js，外面套 __ModuleLoader__ 外壳），纯函数要从那个 shell 里取
// （与 test/model-editor.mjs、test/client-smoke.mjs 同一套机制）。
const source = readFileSync(join(root, 'lib', 'client.js'), 'utf8')
let captured
globalThis.window = { __ModuleLoader__: { load(config) { captured = config } } }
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
new Function('window', 'document', 'fetch', 'setInterval', source)(
  globalThis.window,
  {
    querySelector: () => null,
    createElement: () => ({ dataset: {}, style: {} }),
    head: { appendChild() {} },
    addEventListener() {},
    removeEventListener() {},
    documentElement: { lang: 'zh' },
  },
  () => Promise.reject(new Error('本测试不发请求')),
  () => 0,
)
const lib = captured.factory((name) => (name === 'react' ? reactStub : {}))

let failures = 0
function check(name, cond, extra) {
  console.log((cond ? '  ok ' : 'FAIL ') + name + (cond === true || extra === undefined ? '' : `  ← ${extra}`))
  if (!cond) failures += 1
}

const { followCatalogPlan, needsExplicitApi, providerSaveOps, t } = lib
for (const [name, fn] of Object.entries({ followCatalogPlan, needsExplicitApi, providerSaveOps })) {
  if (typeof fn !== 'function') {
    console.error(`lib/client.js 没有导出 ${name}（先 npm run build，并确认 src/client/index.ts 的导出名单）`)
    process.exit(2)
  }
}

// 1) 目录全收录 → 原样放行，不写协议（宿主 base?.api 自己解析）
const p1 = followCatalogPlan('opencode', ['deepseek-v4.1-flash'], '',
  { opencode: ['claude-fable-5', 'deepseek-v4.1-flash'] },
  { opencode: ['anthropic-messages', 'openai-completions'] }, {})
check('校验目录收录 + 跟随模型 → 放行不写协议', p1.ok === true && p1.resolvedApi === undefined)

// 2) 单协议家 + 目录外 → 宿主 routeApi 兜底，放行且不写协议（写死协议会丢适配器包装）
const p2 = followCatalogPlan('zai-coding-cn', ['glm-6-new'], '',
  { 'zai-coding-cn': ['glm-5.3-flash'] },
  { 'zai-coding-cn': ['openai-completions'] }, {})
check('单协议家 + 目录外 → routeApi 兜底放行', p2.ok === true && p2.resolvedApi === undefined)
check('单协议家放行仍列出未收录 id（供徽章）', JSON.stringify(p2.unresolved) === '["glm-6-new"]')

// 3) 多协议家 + 目录外 + 同家目录详情 → 按证据解析协议与端点（桥接目录通常更新，
//    正是「跟随模型」的本意：取同家目录里这个模型的 api）
const p3 = followCatalogPlan('opencode', ['deepseek-v4.1-flash'], '',
  { opencode: ['claude-haiku-4-5'] },
  { opencode: ['anthropic-messages', 'openai-completions', 'openai-responses', 'google-generative-ai'] },
  { 'opencode/deepseek-v4.1-flash': { id: 'deepseek-v4.1-flash', provider: 'opencode', api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/openai' } })
check('同家详情证据 → 解析出协议', p3.ok === true && p3.resolvedApi === 'openai-completions')
check('同家详情证据 → 端点一并解析', p3.resolvedBaseURL === 'https://opencode.ai/inference/openai')

// 4) 多协议家 + 目录外 + 其他家同 id → 用那份协议；端点不跨家抄（别家端点不是这家路由的）
const p4 = followCatalogPlan('opencode', ['deepseek-v4.1-flash'], '',
  { opencode: [] },
  { opencode: ['anthropic-messages', 'openai-completions'] },
  { 'deepseek/deepseek-v4.1-flash': { id: 'deepseek-v4.1-flash', provider: 'deepseek', api: 'openai-completions', baseUrl: 'https://api.deepseek.com' } })
check('其他家同 id → 协议照用', p4.ok === true && p4.resolvedApi === 'openai-completions')
check('其他家的端点不跨家抄', p4.resolvedBaseURL === undefined)

// 5) 多协议家 + 目录外 + 无任何证据 → openai-completions 全局兜底（OpenAI 兼容最通用，
//    与宿主 discoverModels 的缺省一致）
const p5 = followCatalogPlan('opencode', ['brand-new-model'], '',
  { opencode: ['claude-haiku-4-5'] },
  { opencode: ['anthropic-messages', 'openai-completions'] }, {})
check('无证据 → openai-completions 全局兜底', p5.ok === true && p5.resolvedApi === 'openai-completions')

// 6) 勾选集证据冲突（Anthropic 系 + Google 系）→ 拦下并点名——没有一种协议同时说得了
const p6 = followCatalogPlan('opencode', ['claude-a', 'gemini-b'], '',
  { opencode: [] },
  { opencode: ['anthropic-messages', 'openai-completions', 'google-generative-ai'] },
  { 'opencode/claude-a': { id: 'claude-a', provider: 'opencode', api: 'anthropic-messages' },
    'opencode/gemini-b': { id: 'gemini-b', provider: 'opencode', api: 'google-generative-ai' } })
check('协议证据冲突 → 拦下', p6.ok === false)
check('冲突文案点名冲突模型', p6.conflict.join('、') === 'claude-a、gemini-b')

// 7) 已选具体协议 → 直接放行（显式选择不受影响）
const p7 = followCatalogPlan('opencode', ['anything'], 'anthropic-messages', {}, {}, {})
check('已选具体协议 → 放行', p7.ok === true && p7.resolvedApi === undefined)

// 8) 校验目录未下发 → 跳过校验不误伤（没拿到数据不能替宿主做主）
const p8 = followCatalogPlan('opencode', ['anything'], '', undefined, undefined, {})
check('校验目录未下发 → 跳过校验', p8.ok === true)

// 9) 混合勾选（有证据的目录内 + 无证据的目录外）→ 用有证据那侧的协议
const p9 = followCatalogPlan('opencode', ['claude-a', 'brand-new'], '',
  { opencode: ['claude-a'] },
  { opencode: ['anthropic-messages', 'openai-completions'] },
  { 'opencode/claude-a': { id: 'claude-a', provider: 'opencode', api: 'anthropic-messages' } })
check('混合勾选 → 用有证据一侧的协议', p9.ok === true && p9.resolvedApi === 'anthropic-messages')

// 10) 目录内却查不到详情 → 证据不足，拦下不静默猜（猜错是请求期才炸的错）
const p10 = followCatalogPlan('opencode', ['claude-x', 'brand-new'], '',
  { opencode: ['claude-x'] },
  { opencode: ['anthropic-messages', 'openai-completions'] }, {})
check('目录内缺详情 → 证据不足拦下', p10.ok === false && p10.conflict.join('、') === 'claude-x')

// 11) needsExplicitApi 老语义不动（老测试与调用方兼容）
check('needsExplicitApi：目录外 + 跟随目录 → 拦', needsExplicitApi(['new-model'], '', new Set(['known'])) === true)
check('needsExplicitApi：选了协议 → 不拦', needsExplicitApi(['new-model'], 'openai-completions', new Set()) === false)
check('needsExplicitApi：全目录内 → 不拦', needsExplicitApi(['known'], '', new Set(['known'])) === false)

// 12) providerSaveOps：跟随模型（api 空）不发 api op，显式协议才写
check('跟随模型 → 不发 api op', providerSaveOps('opencode', { api: '', baseURL: '', apiKeyEnv: 'OPENCODE_API_KEY' }).some((op) => op.path[2] === 'api') === false)
check('显式协议 → 写 api op', providerSaveOps('opencode', { api: 'openai-completions', baseURL: 'https://x', apiKeyEnv: 'K' }).some((op) => op.path[2] === 'api') === true)

// 13) 双语文案键就位且带占位符（en 缺键 = 英文环境露中文）
check('apiRequiredForUnlisted 保留 {ids} 占位', t('prov.apiRequiredForUnlisted').indexOf('{ids}') !== -1)
check('followResolved 保留 {api} 占位', t('prov.followResolved').indexOf('{api}') !== -1)
check('followResolvedBase 非空', typeof t('prov.followResolvedBase') === 'string' && t('prov.followResolvedBase') !== '')

if (failures > 0) {
  console.error(`followCatalogPlan 测试失败 ${failures} 项`)
  process.exit(1)
}
console.log('followCatalogPlan 测试全部通过')
