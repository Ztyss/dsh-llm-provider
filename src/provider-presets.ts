/**
 * 可添加的供应商预设：Provider 标签页「＋ 添加供应商」的候选清单。
 *
 * 清单主体**动态来自生效 pi-ai 包的 providers 数据文件**（上游发新版自动跟进），按名字排序；
 * pi-ai 目录没有的只有 EXTRA_PRESETS 里那一个自定义网关入口，固定排最后。名字一律取 pi-ai
 * 注册表（见 pi-ai-names.ts），官网链接见 routes.ts 的 KNOWN_WEBSITES。每家标记 billing =
 * 有没有余额查询适配器（没有也能加，只是卡片不显示余量）。
 *
 * 契约与官方 Models 页完全一致（写进 settings 的 llm-pi-ai.providers 段）：
 *   - id：路由键，kebab-case（官方正则 ^[a-z][a-z0-9]*(-[a-z0-9]+)*$）
 *   - apiKeyEnv：官方 deriveKeyRef 惯例（路由大写、非字母数字转 _、加 _API_KEY 后缀）
 *   - api：pi-ai wire 协议；baseURL：各家默认端点
 */
import { loadModelDetails } from './model-details.js'
import { activePiAiRoot } from './bridge.js'
import { piAiName } from './pi-ai-names.js'
import { NATIVE_EQUIVALENTS, labelOf, websiteOf } from './routes.js'
import { findAdapter } from './adapters/registry.js'

/** 一家供应商在目录里的一种 wire 协议。 */
export interface ProviderApiGroup {
  /** pi-ai 的协议名（openai-completions 这种）。 */
  api: string
  /** 目录里这个协议用的端点（模型条目自带的 baseUrl，取第一个非空）。 */
  baseURL: string
  /** 这个协议下有多少个模型。 */
  models: number
}

/** 预设里一条供应商。 */
export interface ProviderPreset {
  id: string
  label: string
  baseURL: string
  api: string | undefined
  /**
   * 这家在目录里实际支持的协议分组。
   *
   * 路由级 `api` 是**覆盖**语义（宿主 `catalog.ts:918`：`request.api ?? base?.api`）——
   * 写了就把该路由下所有模型重指成同一个协议，所以界面只能按目录事实列出选项，
   * 不能给一个全局协议表（那样选任何一个都会静默重指其它协议的模型）。
   */
  apiGroups: ProviderApiGroup[]
  apiKeyEnv: string
  websiteUrl: string | undefined
  models: number
  billing: boolean
  /** 该预设的 baseURL 是否需要额外查询配置（step_plan 类）。 */
  queryConfigNeeded: boolean
  custom: boolean
}

/** 带"已配置"标记的预设（/provider/presets 的响应体）。 */
export interface ProviderPresetWithMeta extends ProviderPreset {
  configured: boolean
  /** 路由在、凭据没值：仍算已配置，但不能当成"没得可做"把补密钥的入口堵死。 */
  missingKey: boolean
}

/** buildPresets 内部累积的每 provider 信息；目录来源和 EXTRA_PRESETS 都归到这个形状。 */
interface PresetSource {
  api?: string | undefined
  baseURL?: string
  models?: number
  label?: string
  custom?: boolean
  apiGroups?: ProviderApiGroup[]
}

/** pi-ai 目录外只保留一个任意网关入口：端点、协议、名字全由用户自定义。 */
const EXTRA_PRESETS: (PresetSource & { id: string })[] = [
  { id: 'custom-gateway', label: 'Custom Gateway', baseURL: '', api: 'openai-completions', custom: true },
]

/** 官方 deriveKeyRef 同款：路由键 → 凭据名（KIMI_CODING_API_KEY 这种）。 */
export function keyEnvOf(routeId: string): string {
  return String(routeId).toUpperCase().replace(/[^A-Z0-9]/g, '_') + '_API_KEY'
}

function makePreset(id: string, info: PresetSource): ProviderPreset {
  const baseURL = typeof info.baseURL === 'string' ? info.baseURL : ''
  const apiGroups = Array.isArray(info.apiGroups) ? info.apiGroups : []
  // 适配器判定用的端点：预设自己没给时回落到目录里的第一个非空端点。
  // stepfun 这类适配器只认 baseURL（provider id 不作判据），预设不预填之后
  // 这里若还传空串，它就会从「有余额能力」掉成「没有」。
  const adapterBaseUrl = baseURL !== ''
    ? baseURL
    : apiGroups.find((group) => group.baseURL !== '')?.baseURL
  return {
    id,
    // 名字优先级：pi-ai 注册表原名 > 预设自带（EXTRA_PRESETS）> labelOf 按 id 拼
    label: piAiName(id) ?? info.label ?? labelOf(id),
    baseURL,
    api: info.api,
    apiGroups,
    apiKeyEnv: keyEnvOf(id),
    websiteUrl: websiteOf(id),
    models: typeof info.models === 'number' ? info.models : apiGroups.reduce((total, group) => total + group.models, 0),
    billing: findAdapter(id, adapterBaseUrl) !== undefined,
    queryConfigNeeded: (findAdapter(id, adapterBaseUrl)?.queryConfigNeeded?.(adapterBaseUrl)) === true,
    custom: info.custom === true,
  }
}

/** 全量预设：pi-ai 目录（动态）+ 补充预设，自定义入口排最后、其余按名字。 */
export function buildPresets(): ProviderPreset[] {
  // 按 (provider, api) 两段聚合：同一家在目录里可能横跨多种协议
  // （opencode-go 33 个模型分属 4 种），聚合到一家一条 api 会丢信息。
  const groupsByProvider = new Map<string, ProviderApiGroup[]>()
  for (const detail of loadModelDetails(activePiAiRoot())) {
    const api = typeof detail.api === 'string' ? detail.api : ''
    let groups = groupsByProvider.get(detail.provider)
    if (groups === undefined) {
      groups = []
      groupsByProvider.set(detail.provider, groups)
    }
    let group = groups.find((entry) => entry.api === api)
    if (group === undefined) {
      group = { api, baseURL: '', models: 0 }
      groups.push(group)
    }
    group.models += 1
    if (group.baseURL === '' && typeof detail.baseUrl === 'string') group.baseURL = detail.baseUrl
  }
  const presets: ProviderPreset[] = []
  const seen = new Set<string>()
  for (const [id, groups] of groupsByProvider) {
    seen.add(id)
    // 不预填 api/baseURL：路由级这两项是覆盖语义，预填会把该家的多协议模型
    // 静默重指成同一种。留空 = 跟随目录，多协议才能共存。
    presets.push(makePreset(id, { apiGroups: groups }))
  }
  for (const extra of EXTRA_PRESETS) {
    if (!seen.has(extra.id)) presets.push(makePreset(extra.id, extra))
  }
  // 按名字排（下拉里已经有过滤：名字 + id 模糊匹配，不需要人工优先级表）。
  // Custom Gateway 固定最后：它是"其它，自己填"，不是一家供应商，混在字母序中间反而碍事。
  presets.sort((a, b) => {
    if (a.custom !== b.custom) return a.custom ? 1 : -1
    return a.label.localeCompare(b.label, 'en')
  })
  return presets
}

/** 这条预设对应到的已配置路由 id（同厂商被原生适配器覆盖也算）；没有就是 undefined。 */
function matchedRoute(presetId: string, configuredIds: ReadonlySet<string>): string | undefined {
  if (configuredIds.has(presetId)) return presetId
  for (const equivalent of NATIVE_EQUIVALENTS[presetId] ?? []) {
    if (configuredIds.has(equivalent)) return equivalent
  }
  return undefined
}

/**
 * 预设 + 已配置标记（供 /provider/presets 路由）。同厂商被原生适配器覆盖也算已配置。
 * @param configuredIds - 已有路由的 id（providerRoutes 的键）。
 * @param keylessIds - 其中凭据没值的那些：单列 missingKey，界面照旧让用户选中它去补密钥。
 */
export function presetsWithMeta(
  configuredIds: ReadonlySet<string> | undefined,
  keylessIds?: ReadonlySet<string>,
): ProviderPresetWithMeta[] {
  const ids = configuredIds instanceof Set ? configuredIds : new Set<string>()
  const keyless = keylessIds instanceof Set ? keylessIds : new Set<string>()
  return buildPresets().map((preset) => {
    const route = matchedRoute(preset.id, ids)
    return {
      ...preset,
      configured: route !== undefined,
      missingKey: route !== undefined && keyless.has(route),
    }
  })
}
