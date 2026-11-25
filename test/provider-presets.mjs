// 供应商候选清单的顺序与标记。
//
// 清单从 pi-ai 目录动态生成，按名字排、Custom Gateway 固定最后，这个测试盯住它。
import { presetsWithMeta } from '../lib/provider-presets.js'

let failures = 0
function check(name, cond) {
  console.log((cond ? '  ok ' : '  FAIL ') + name)
  if (!cond) failures += 1
}

const presets = presetsWithMeta(new Set())

// 清单主体来自 pi-ai 的目录数据，没装 pi-ai 的机器上会只剩自定义那一项——
// 断言写成对长度不敏感，两种环境都跑得过。
check('至少有自定义网关这一项', presets.length > 0)

const last = presets[presets.length - 1]
check('自定义网关固定排最后', last !== undefined && last.id === 'custom-gateway')
check('自定义网关只出现一次', presets.filter((p) => p.custom === true).length === 1)

const named = presets.slice(0, -1)
let ascending = true
for (let i = 1; i < named.length; i += 1) {
  if (named[i - 1].label.localeCompare(named[i].label, 'en') > 0) ascending = false
}
check('其余按名字升序', ascending)

check('每项都有名字', presets.every((p) => typeof p.label === 'string' && p.label !== ''))
check('每项 id 都是 kebab-case', presets.every((p) => /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(p.id)))

// 每家的「协议分组」：路由级 api 是覆盖语义（宿主 catalog.ts:918 `request.api ?? base?.api`），
// 写了就把该路由下所有模型重指成同一个协议，所以界面只能按目录事实列出这家支持哪些协议。
const catalogPresets = presets.filter((p) => p.custom !== true)
check('目录内供应商都带 apiGroups', catalogPresets.length > 0 && catalogPresets.every((p) => Array.isArray(p.apiGroups)))
check(
  'apiGroups 每项是 { api, baseURL, models }',
  catalogPresets.every((p) => p.apiGroups.every(
    (g) => typeof g.api === 'string' && g.api !== ''
      && typeof g.baseURL === 'string' && typeof g.models === 'number' && g.models > 0,
  )),
)
check('apiGroups 的 api 不重复', catalogPresets.every((p) => new Set(p.apiGroups.map((g) => g.api)).size === p.apiGroups.length))
check('自定义网关没有协议分组', Array.isArray(last.apiGroups) && last.apiGroups.length === 0)

// 目录内的预设不再预填 api/baseURL：路由级写了就覆盖目录值（不是兜底），
// 多协议家（opencode-go 33 个模型分属 4 种）会被静默重指成一种协议。
check('目录内预设不预填 api', catalogPresets.every((p) => p.api === undefined))
check('目录内预设不预填 baseURL', catalogPresets.every((p) => p.baseURL === ''))
// 自定义网关是目录外：不写 api 宿主会报 "route must name one"，必须预填
check('自定义网关仍预填 openai-completions', last.api === 'openai-completions')

const opencodeGo = presets.find((p) => p.id === 'opencode-go')
if (opencodeGo !== undefined) {
  check('opencode-go 是多协议（≥2 组）', opencodeGo.apiGroups.length >= 2)
  check(
    '模型总数等于各协议之和',
    opencodeGo.models === opencodeGo.apiGroups.reduce((total, group) => total + group.models, 0),
  )
  const completions = opencodeGo.apiGroups.find((group) => group.api === 'openai-completions')
  if (completions !== undefined) {
    check('协议分组带该协议自己的端点', completions.baseURL.includes('opencode.ai'))
  }
}

// billing 标记 = 这一家有没有余额查询适配器（没有也能添加，只是卡片不显示余量）
check('自定义网关没有余额适配器', last.billing === false)
if (presets.some((p) => p.id === 'kimi-coding')) {
  check('kimi-coding 有余额适配器', presets.find((p) => p.id === 'kimi-coding').billing === true)
}

// 已配置标记：走 providerRoutes 的 id；原生路由按 NATIVE_EQUIVALENTS 折算
const configured = presetsWithMeta(new Set(['deepseek-official']))
if (configured.some((p) => p.id === 'deepseek')) {
  check('原生 deepseek-official 已配置 → 目录里的 deepseek 也标已配置',
    configured.find((p) => p.id === 'deepseek').configured === true)
}
check('没配过的时候不标已配置', presets.every((p) => p.configured === false))

// 路由在、凭据没值：插件自己的 config 就声明了 deepseek，这种"配了一半"的状态必须报出来，
// 否则界面把它当"已配置"禁选，用户既加不了它、卡片上也没有补密钥的地方。
check('没配过的时候不标缺密钥', presets.every((p) => p.missingKey === false))

const keyless = presetsWithMeta(new Set(['deepseek']), new Set(['deepseek']))
if (keyless.some((p) => p.id === 'deepseek')) {
  const deepseek = keyless.find((p) => p.id === 'deepseek')
  check('缺密钥的那家仍算已配置', deepseek.configured === true)
  check('缺密钥的那家单列 missingKey', deepseek.missingKey === true)
}
const keyed = presetsWithMeta(new Set(['deepseek']), new Set())
if (keyed.some((p) => p.id === 'deepseek')) {
  check('有密钥的不标 missingKey', keyed.find((p) => p.id === 'deepseek').missingKey === false)
}
const nativeKeyless = presetsWithMeta(new Set(['deepseek-official']), new Set(['deepseek-official']))
if (nativeKeyless.some((p) => p.id === 'deepseek')) {
  check('原生路由缺密钥也算在目录同名项上',
    nativeKeyless.find((p) => p.id === 'deepseek').missingKey === true)
}

console.log(failures === 0 ? '\n供应商清单测试全部通过' : `\n${failures} 个失败`)
process.exit(failures === 0 ? 0 : 1)
