// 卡片级 provider 编辑的纯函数测试（对应 src/client/provider-edit.ts）。
//
// 这块逻辑替代的是官方 `ui-settings-models` 被禁用后丢失的「供应商级编辑」能力。
// 断言盯着三件容易出错、后果又不小的事：
//   1. **只写改过的字段**——多写一个字段就可能覆盖用户手写的配置；
//   2. **清空 = unset**——写成 set '' 会在配置里留一个空串项，下游得再判一次；
//   3. **路径必须带字段名**——路径到对象本身会被宿主整段替换（issue #1 的数据丢失坑）。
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

const { providerEditForm, providerEditSaveOps, validateProviderEdit, isProviderEditDirty, PROVIDER_API_OPTIONS, providerApiLabel } = lib
for (const [name, fn] of Object.entries({ providerEditForm, providerEditSaveOps, validateProviderEdit, isProviderEditDirty, providerApiLabel })) {
  if (typeof fn !== 'function') {
    console.error(`lib/client.js 没有导出 ${name}（先 npm run build，并确认 src/client/index.ts 的导出名单）`)
    process.exit(2)
  }
}
if (!Array.isArray(PROVIDER_API_OPTIONS)) {
  console.error('lib/client.js 没有导出 PROVIDER_API_OPTIONS（先 npm run build，并确认 src/client/index.ts 的导出名单）')
  process.exit(2)
}

// ---- 0. 协议表与文案 ----
// 路由级 api 是覆盖语义（宿主 catalog.ts:918），写错一种就把该路由下其它协议的模型
// 一起重指，所以这里只列宿主**真的能路由**的协议——宿主 provider.ts:48-53 的 PROTOCOLS
// 就这 4 项（bedrock/vertex/azure/codex/mistral 的认证配置形状表达不了，显式覆盖会被
// config.ts:358 的 z.union(supportedProtocols()) 拒绝）。
{
  check('协议表是宿主支持的 4 种', PROVIDER_API_OPTIONS.length === 4, JSON.stringify(PROVIDER_API_OPTIONS))
  check('含 openai-completions', PROVIDER_API_OPTIONS.indexOf('openai-completions') !== -1)
  check('含 openai-responses', PROVIDER_API_OPTIONS.indexOf('openai-responses') !== -1)
  check('含 anthropic-messages', PROVIDER_API_OPTIONS.indexOf('anthropic-messages') !== -1)
  check('含 google-generative-ai', PROVIDER_API_OPTIONS.indexOf('google-generative-ai') !== -1)
  check('不含 bedrock（宿主路由不了）', PROVIDER_API_OPTIONS.indexOf('bedrock-converse-stream') === -1)
  check('不含图像 api', PROVIDER_API_OPTIONS.indexOf('openrouter-images') === -1)

  check('文案 openai-responses', providerApiLabel('openai-responses') === 'OpenAI Responses')
  check('文案 google-generative-ai', providerApiLabel('google-generative-ai') === 'Google Generative AI')
  check('文案 anthropic-messages', providerApiLabel('anthropic-messages') === 'Anthropic Messages')
  check('文案 openai-completions', providerApiLabel('openai-completions') === 'OpenAI Completions')
  check('认不出的协议原样返回', providerApiLabel('my-gateway-api') === 'my-gateway-api')
}

// ---- 0b. 协议选择的形态（只读 / 下拉）----
// 路由级 api 写了就覆盖该家所有模型，所以：
//   - 目录内单协议 → 只读「默认」，不给下拉（写唯一协议只会丢掉目录 provider 复用）；
//   - 目录内多协议 → 下拉：默认 + 这家的协议（交集宿主 supportedProtocols）；
//   - 目录外 → 下拉：宿主那 4 种，不给默认（不写 api 宿主会报 route must name one）。
{
  const { apiChoiceOf } = lib
  check('导出了 apiChoiceOf', typeof apiChoiceOf === 'function')

  const multi = apiChoiceOf({
    id: 'opencode-go',
    apiGroups: [
      { api: 'anthropic-messages', baseURL: 'https://a.example', models: 6 },
      { api: 'openai-completions', baseURL: 'https://b.example', models: 21 },
      { api: 'openai-responses', baseURL: 'https://b.example', models: 5 },
      { api: 'google-generative-ai', baseURL: 'https://c.example', models: 1 },
    ],
  })
  check('多协议 → 下拉', multi.mode === 'select')
  check('多协议 → 允许「默认（跟随目录）」', multi.allowDefault === true)
  check('多协议 → 列出 4 种协议', multi.apis.length === 4, JSON.stringify(multi.apis))
  check('多协议 → 保序（目录顺序）', multi.apis[0] === 'anthropic-messages')

  const single = apiChoiceOf({ id: 'deepseek', apiGroups: [{ api: 'anthropic-messages', baseURL: 'https://x.example', models: 3 }] })
  check('单协议 → 只读', single.mode === 'readonly')
  check('单协议 → 仍算「默认」可用', single.allowDefault === true)

  const custom = apiChoiceOf({ id: 'custom-gateway', custom: true, api: 'openai-completions', apiGroups: [] })
  check('目录外（custom 入口）→ 下拉', custom.mode === 'select')
  check('目录外 → 不给「默认」', custom.allowDefault === false)
  check('目录外 → 全是宿主允许的协议', custom.apis.length === PROVIDER_API_OPTIONS.length)
  check('目录外 → 不标 pending', custom.pending === false)

  // 目录协议不在宿主允许集（bedrock 的认证配置形状表达不了）→ 只剩「默认」
  const bedrock = apiChoiceOf({ id: 'amazon-bedrock', apiGroups: [{ api: 'bedrock-converse-stream', baseURL: '', models: 208 }] })
  check('宿主路由不了的协议不进选项', bedrock.mode === 'readonly' && bedrock.apis.length === 0)

  // 旧宿主（未重载）/ 接口没带 apiGroups：绝不能退化成「4 种都行」——
  // 那会让每家看起来都支持 google（用户 11-25 报的就是这个现象）。
  const legacyHost = apiChoiceOf({ id: 'deepseek', label: 'DeepSeek', configured: true })
  check('apiGroups 缺失 → 只读默认（不猜 4 种）', legacyHost.mode === 'readonly' && legacyHost.apis.length === 0)
  check('apiGroups 缺失 → 标 pending', legacyHost.pending === true)
  const emptyGroups = apiChoiceOf({ id: 'x', apiGroups: [] })
  check('目录内但分组为空 → 同样只读默认', emptyGroups.mode === 'readonly' && emptyGroups.apis.length === 0 && emptyGroups.pending === true)

  // 非对象：没有 custom 标记、也没有分组 → 同样按「数据缺失」处理，绝不猜
  const broken = apiChoiceOf(undefined)
  check('缺数据 → 只读默认且 pending', broken.mode === 'readonly' && broken.allowDefault === true && broken.pending === true)
}

// ---- 0c. 选协议时端点联动 ----
// 「协议和地址对应变化」：选具体协议就把该协议在目录里的端点填进去；
// 选默认则清空（空 = 不写 baseURL = 跟随目录）。
{
  const { baseURLForApi } = lib
  check('导出了 baseURLForApi', typeof baseURLForApi === 'function')
  const preset = {
    apiGroups: [
      { api: 'anthropic-messages', baseURL: 'https://opencode.ai/inference/go/anthropic', models: 6 },
      { api: 'openai-responses', baseURL: 'https://opencode.ai/inference/go/openai/v1', models: 5 },
    ],
  }
  check('选协议 → 该协议的端点', baseURLForApi(preset, 'openai-responses') === 'https://opencode.ai/inference/go/openai/v1')
  check('选默认 → 空串（跟随目录）', baseURLForApi(preset, '') === '')
  check('选目录里没有的协议 → 空串', baseURLForApi(preset, 'openai-completions') === '')
  check('缺 apiGroups 不抛', baseURLForApi(undefined, 'openai-responses') === '')
  check('分组没有端点时给空串', baseURLForApi({ apiGroups: [{ api: 'openai-responses', baseURL: '', models: 1 }] }, 'openai-responses') === '')
}

// ---- 0d. 目录外模型必须显式选协议 ----
// 不写 api 时宿主的 routeApi 只在「目录内协议唯一」时有值；路由下声明了目录外模型，
// 解析不到协议 → 保存失败。所以选「默认」之前先把这种组合拦下来（用户 11-25 决定）。
{
  const { needsExplicitApi } = lib
  check('导出了 needsExplicitApi', typeof needsExplicitApi === 'function')
  const known = new Set(['deepseek-v4.1-flash', 'glm-5.3'])
  check('全是目录内模型 + 跟随目录 → 不拦', needsExplicitApi([{ id: 'deepseek-v4.1-flash' }], '', known) === false)
  check('含目录外模型 + 跟随目录 → 拦', needsExplicitApi([{ id: 'my-own-model' }], '', known) === true)
  check('含目录外模型但选了协议 → 不拦', needsExplicitApi([{ id: 'my-own-model' }], 'openai-completions', known) === false)
  check('没有模型 → 不拦', needsExplicitApi([], '', known) === false)
  check('models 不是数组 → 不拦', needsExplicitApi(undefined, '', known) === false)
  check('字符串形态的模型也认', needsExplicitApi(['my-own-model'], '', known) === true)
}

// ---- 1. 从 route 快照取初值（宿主下发的字段名可能是 camelCase）----
{
  const form = providerEditForm({ displayName: 'DeepSeek', api: 'openai-completions', baseURL: 'https://api.deepseek.com', apiKeyEnv: 'DEEPSEEK_API_KEY' })
  check('取到 displayName', form.displayName === 'DeepSeek')
  check('取到 api', form.api === 'openai-completions')
  check('取到 baseURL', form.baseURL === 'https://api.deepseek.com')
  check('取到 apiKeyEnv', form.apiKeyEnv === 'DEEPSEEK_API_KEY')

  // baseUrl（小写 u）是展示层的写法，也得认
  const alt = providerEditForm({ baseUrl: 'https://x.example' })
  check('兼容 baseUrl 写法', alt.baseURL === 'https://x.example')

  // 缺字段 / 非对象：一律给空串，绝不抛（表单初值不该让整张卡渲染失败）
  const empty = providerEditForm(undefined)
  check('缺数据时四项都是空串',
    empty.displayName === '' && empty.api === '' && empty.baseURL === '' && empty.apiKeyEnv === '',
    JSON.stringify(empty))
  const weird = providerEditForm({ displayName: 42, api: null })
  check('非字符串字段收敛成空串', weird.displayName === '' && weird.api === '')
}

// ---- 2. 只写改过的字段 ----
{
  const original = { displayName: 'DeepSeek', api: 'openai-completions', baseURL: 'https://api.deepseek.com', apiKeyEnv: 'DEEPSEEK_API_KEY' }
  const same = providerEditSaveOps('deepseek', { ...original }, original)
  check('完全没改 → 零 ops', same.length === 0, JSON.stringify(same))

  const renamed = providerEditSaveOps('deepseek', { ...original, displayName: 'DS' }, original)
  check('只改显示名 → 只发一条 op', renamed.length === 1, JSON.stringify(renamed))
  check('那条 op 写的是 displayName', renamed[0]?.path?.[2] === 'displayName')
  check('值是改后的值', renamed[0]?.value === 'DS')

  const twoChanged = providerEditSaveOps('deepseek', { ...original, baseURL: 'https://proxy.example', api: 'anthropic-messages' }, original)
  check('改两项 → 两条 op', twoChanged.length === 2, JSON.stringify(twoChanged))
  check('两条 op 覆盖 baseURL 与 api',
    twoChanged.some((op) => op.path[2] === 'baseURL') && twoChanged.some((op) => op.path[2] === 'api'))
}

// ---- 3. 清空 = unset（不是 set 空串）----
{
  const original = { displayName: 'X', api: 'openai-completions', baseURL: 'https://x.example', apiKeyEnv: 'X_API_KEY' }
  const cleared = providerEditSaveOps('x', { ...original, baseURL: '' }, original)
  check('清空 baseURL → 一条 op', cleared.length === 1, JSON.stringify(cleared))
  check('用的是 unset 而不是 set', cleared[0]?.op === 'unset', JSON.stringify(cleared[0]))
  check('unset 不带 value 字段', cleared[0]?.value === undefined)
  check('unset 路径带字段名', cleared[0]?.path?.[2] === 'baseURL')

  const clearAll = providerEditSaveOps('x', { displayName: '', api: '', baseURL: '', apiKeyEnv: '' }, original)
  check('清空四项 → 四条 unset', clearAll.length === 4 && clearAll.every((op) => op.op === 'unset'), JSON.stringify(clearAll))
}

// ---- 4. 路径必须带字段名（防整段替换的数据丢失坑）----
{
  const original = { displayName: '', api: 'openai-completions', baseURL: '', apiKeyEnv: '' }
  const ops = providerEditSaveOps('my-route', { ...original, baseURL: 'https://y.example' }, original)
  check('路径长度恒为 3（providers / id / field）', ops.every((op) => op.path.length === 3), JSON.stringify(ops))
  check('路径前缀是 providers', ops.every((op) => op.path[0] === 'providers'))
  check('路径第二段是 route id', ops.every((op) => op.path[1] === 'my-route'))
  check('没有任何 op 指向 route 对象本身', ops.every((op) => op.path.length > 2))
}

// ---- 5. 校验 ----
{
  const good = { displayName: '', api: 'openai-completions', baseURL: 'https://a.example', apiKeyEnv: 'A_API_KEY' }
  check('合法表单无错误', validateProviderEdit(good) === undefined)
  check('协议留空算合法（用默认）', validateProviderEdit({ ...good, api: '' }) === undefined)
  check('协议写错被拦下', validateProviderEdit({ ...good, api: 'openai' }) === 'edit.badApi')
  check('端点不是 http(s) 被拦下', validateProviderEdit({ ...good, baseURL: 'api.example.com' }) === 'edit.badBaseUrl')
  check('端点 http:// 也接受', validateProviderEdit({ ...good, baseURL: 'http://a.example' }) === undefined)
  check('端点留空算合法（回到默认）', validateProviderEdit({ ...good, baseURL: '' }) === undefined)
  check('凭据名带小写被拦下', validateProviderEdit({ ...good, apiKeyEnv: 'a_key' }) === 'edit.badKeyEnv')
  check('凭据名带连字符被拦下', validateProviderEdit({ ...good, apiKeyEnv: 'A-KEY' }) === 'edit.badKeyEnv')
  check('凭据名留空算合法', validateProviderEdit({ ...good, apiKeyEnv: '' }) === undefined)
  // 就地编辑的草稿按字段惰性创建：缺省（undefined）字段一律按「没填」处理——
  // 曾经因 form.api === undefined 被误判 badApi，只改一个字段的保存被静默拦截（就地编辑回归）
  check('partial 草稿（缺省字段）算合法', validateProviderEdit({ displayName: '我的网关' }) === undefined)
  check('partial 草稿 + 非法端点仍拦截', validateProviderEdit({ baseURL: 'ftp://bad' }) === 'edit.badBaseUrl')
  check('partial 草稿 + 非法凭据名仍拦截', validateProviderEdit({ apiKeyEnv: 'bad' }) === 'edit.badKeyEnv')
  // 传了 original 快照（就地编辑）时：端点/协议/凭据名清空不允许（用户要求：每一项都要有值，
  // 显示名除外——留空沿用路由 ID）。原值本来就为空的字段不受影响（官方默认端点场景）。
  const seededOriginal = { displayName: 'OpenCode Go', api: 'openai-completions', baseURL: 'https://opencode.ai/zen/go/v1', apiKeyEnv: 'OPENCODE_GO_API_KEY' }
  // 「默认（跟随目录）」= 清空 api/baseURL（保存时写 unset）。09-23 定的「每一项都要有值」
  // 是给旧编辑面的（那时没有默认项，清空只会写出坏配置）；现在清空是显式意图，不能拦
  // （用户 11-26 报：opencode-go 切到默认后点保存没反应）。
  check('清空已配置端点 = 跟随目录（合法）', validateProviderEdit({ ...seededOriginal, baseURL: '' }, seededOriginal) === undefined)
  check('清空已配置协议 = 跟随目录（合法）', validateProviderEdit({ ...seededOriginal, api: '' }, seededOriginal) === undefined)
  check('清空凭据名仍被拦下', validateProviderEdit({ ...seededOriginal, apiKeyEnv: '' }, seededOriginal) === 'edit.emptyBlocked')
  check('清空显示名合法（留空沿用路由 ID）', validateProviderEdit({ ...seededOriginal, displayName: '' }, seededOriginal) === undefined)
  check('原值为空的字段保持为空仍合法', validateProviderEdit({ ...good }, { ...good, displayName: 'X' }) === undefined)
}

// ---- 6. dirty 判定 ----
{
  const original = { displayName: 'X', api: 'openai-completions', baseURL: 'https://x.example', apiKeyEnv: 'X_API_KEY' }
  check('没改 → 不 dirty', isProviderEditDirty({ ...original }, original) === false)
  check('改了 → dirty', isProviderEditDirty({ ...original, displayName: 'Y' }, original) === true)
  check('只加空格 → 不算改（会 trim）', isProviderEditDirty({ ...original, displayName: ' X ' }, original) === false)
  check('清空 → dirty（要写 unset）', isProviderEditDirty({ ...original, baseURL: '' }, original) === true)
}

console.log(failures === 0 ? '\nprovider 编辑测试全部通过' : `\n${failures} 个失败`)
process.exit(failures === 0 ? 0 : 1)
