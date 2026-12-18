/**
 * pi-ai 注册表元信息读取：provider id → pi-ai 自己的 name / 官方默认端点 baseUrl / 缺省协议。
 *
 * 原则是「元信息一律用 pi-ai 的，我们不另起」：调 pi-ai 包导出的 *Provider() 工厂
 * 拿数据，和 pi-ai 自己展示/内部用的是同一个数据源。同步实现（createRequire，
 * dsh 跑在 Node 22+，require(esm) 可用），带按根目录缓存——updater 换版本后根目录
 * 变化，缓存自然失效。显式传 root（测试用）时同样按根隔离。
 */
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { activePiAiRoot } from './bridge.js'

/** 目录里单个模型自带的继承端点（getModels() 的静态表：模型条目可自带 api/baseUrl）。 */
export interface ProviderModelEndpoint {
  id: string
  api: string | undefined
  baseUrl: string | undefined
}

/** 单个 provider 的注册表元信息；字段读不到就是 undefined（在册 ≠ 有默认端点）。 */
export interface ProviderMeta {
  name: string | undefined
  baseUrl: string | undefined
  /** 缺省 wire 协议（取自工厂首个 chat 模型的 api 字段，如 'openai-completions'）。 */
  api: string | undefined
  /** 逐模型条目：opencode-go / opencode 这类多协议家不设 provider 级 baseUrl，端点挂在模型上。 */
  models: ProviderModelEndpoint[]
}

/** 按根目录缓存：name / baseUrl / api 一趟工厂调用全拿，names 视图就地派生。 */
let cache: { root: string; metas: Map<string, ProviderMeta> } | undefined

function readMetas(root: string | undefined): Map<string, ProviderMeta> {
  if (root === undefined) return new Map()
  if (cache !== undefined && cache.root === root) return cache.metas
  const metas = new Map<string, ProviderMeta>()
  const dir = join(root, 'dist', 'providers')
  let files: string[]
  try {
    files = readdirSync(dir)
  } catch {
    return new Map()
  }
  const require = createRequire(join(root, 'package.json'))
  for (const file of files) {
    if (!file.endsWith('.js') || file.endsWith('.models.js') || file === 'all.js') continue
    const id = file.slice(0, -'.js'.length)
    try {
      const mod = require(join(dir, file)) as Record<string, unknown>
      // pi-ai 每个 provider 文件导出一个 *Provider() 工厂；按函数名认它
      const factory = Object.values(mod).find(
        (value): value is () => Record<string, unknown> => typeof value === 'function' && /Provider$/.test(value.name),
      )
      if (factory === undefined) continue
      const provider = factory()
      const name = typeof provider['name'] === 'string' && provider['name'] !== '' ? provider['name'] : undefined
      const baseUrl =
        typeof provider['baseUrl'] === 'string' && provider['baseUrl'] !== '' ? provider['baseUrl'] : undefined
      // 缺省协议取首个 chat 模型的 api 字段：provider 对象不直接暴露 api（封在 dispatch 闭包里），
      // 但 getModels() 是静态表，第一个模型的 api 就是这条路由没写 api 字段时实际生效的协议。
      // 同时收下每个模型自己的 api/baseUrl：opencode-go / opencode 这类多协议家不设
      // provider 级 baseUrl，路由「默认（跟随模型）」时端点是从模型条目继承的。
      let api: string | undefined
      const models: ProviderModelEndpoint[] = []
      try {
        const listed = typeof provider['getModels'] === 'function' ? (provider['getModels'] as () => unknown)() : undefined
        if (Array.isArray(listed)) {
          for (const rawModel of listed) {
            if (rawModel === null || typeof rawModel !== 'object') continue
            const entry = rawModel as Record<string, unknown>
            const modelId = typeof entry['id'] === 'string' && entry['id'] !== '' ? entry['id'] : undefined
            const modelApi = typeof entry['api'] === 'string' && entry['api'] !== '' ? entry['api'] : undefined
            const modelBaseUrl = typeof entry['baseUrl'] === 'string' && entry['baseUrl'] !== '' ? entry['baseUrl'] : undefined
            if (modelId !== undefined) models.push({ id: modelId, api: modelApi, baseUrl: modelBaseUrl })
            if (api === undefined && modelApi !== undefined) api = modelApi
          }
        }
      } catch {
        /* 模型表读不出就当没有缺省协议 */
      }
      metas.set(id, { name, baseUrl, api, models })
    } catch {
      /* 单个 provider 读失败就跳过，不拖垮整表 */
    }
  }
  cache = { root, metas }
  return metas
}

/** pi-ai 注册表全量 id → 元信息。读不到时返回空 Map（调用方自行兜底）。 */
export function piAiMetas(root?: string): Map<string, ProviderMeta> {
  return readMetas(root ?? activePiAiRoot())
}

/** pi-ai 注册表全量 id → name。读不到时返回空 Map（调用方自行兜底）。 */
export function piAiNames(root?: string): Map<string, string> {
  const names = new Map<string, string>()
  for (const [id, meta] of piAiMetas(root)) {
    if (meta.name !== undefined) names.set(id, meta.name)
  }
  return names
}

/** 单个 provider 的 pi-ai 注册名，读不到返回 undefined。 */
export function piAiName(id: string, root?: string): string | undefined {
  return piAiMetas(root ?? activePiAiRoot()).get(id)?.name
}

/** 单个 provider 的官方默认端点元信息；目录里没有这个 id 返回 undefined（不硬猜）。 */
export function piAiProviderEndpoint(id: string, root?: string): { baseUrl: string | undefined; api: string | undefined } | undefined {
  const meta = piAiMetas(root ?? activePiAiRoot()).get(id)
  return meta === undefined ? undefined : { baseUrl: meta.baseUrl, api: meta.api }
}

/** 解析出来的一条可请求端点（base 已去尾斜杠；api 是这条端点实际要说的协议）。 */
export interface ResolvedEndpoint {
  base: string
  isAnthropic: boolean
  /** wire 协议；可用模型清单用它决定路径与鉴权头（缺省按非 anthropic 的 OpenAI 兼容处理）。 */
  api?: string | undefined
}

/** 路由声明的模型 id（`models: [{ id }]`）；没声明或读不出返回 undefined（= 服务目录全量）。 */
function declaredModelIds(route: { models?: unknown }): string[] | undefined {
  if (!Array.isArray(route.models) || route.models.length === 0) return undefined
  const ids: string[] = []
  for (const raw of route.models) {
    if (raw === null || typeof raw !== 'object') continue
    const id = (raw as Record<string, unknown>)['id']
    if (typeof id === 'string' && id !== '') ids.push(id)
  }
  return ids.length > 0 ? ids : undefined
}

function trimBase(value: string): string {
  return value.replace(/\/+$/, '')
}

/** 协议族：只看清单路径与鉴权形状；openai-completions/responses 共用同一份 GET /models。 */
function endpointFamily(api: string): string {
  if (api === 'anthropic-messages') return 'anthropic'
  if (api === 'google-generative-ai') return 'google'
  if (api === 'openai-completions' || api === 'openai-responses') return 'openai'
  return api
}

/** 路由没写 api 时用哪个协议做单端点解析：声明的模型证据 → 工厂缺省协议。 */
function defaultApiFor(meta: ProviderMeta | undefined, route: { api?: string; models?: unknown }): string | undefined {
  if (typeof route.api === 'string' && route.api !== '') return route.api
  if (meta === undefined) return undefined
  const declared = declaredModelIds(route)
  if (declared !== undefined) {
    for (const id of declared) {
      const api = meta.models.find((model) => model.id === id)?.api
      if (api !== undefined) return api
    }
  }
  return meta.api
}

/**
 * 一条路由**继承到的端点**（没写 baseURL 时实际会请求的地址）。与宿主 `resolveRouteModels`
 * 的解析同构：`api = 路由级 api ?? 模型条目 api ?? 工厂缺省 api`，
 * `baseUrl = 路由级 baseURL ?? 模型条目 baseUrl ?? 工厂默认 baseUrl`。
 *
 * opencode-go / opencode 这类多协议家不设 provider 级 baseUrl，端点挂在目录模型条目上：
 * 路由表单选「默认（跟随模型）」= 不写 api/baseURL，这时必须沿每个模型条目继承端点。
 *   - 显式 baseURL：就是那一个（协议按 api → 声明模型证据 → 工厂缺省，仅供清单选路径）；
 *   - 没写 baseURL：按目录条目录出端点，同一（协议族, base）去重；
 *     路由声明了 models 时只看声明到的模型（没声明 = 服务目录全量）；
 *   - 目录外 id / 目录没带端点：返回空数组，调用方如实回报，不硬猜。
 */
export function resolveRouteEndpoints(
  route: { id: string; baseURL?: string; api?: string; models?: unknown },
  root?: string,
): ResolvedEndpoint[] {
  const meta = piAiMetas(root ?? activePiAiRoot()).get(route.id)
  const explicitBase = typeof route.baseURL === 'string' && route.baseURL !== '' ? trimBase(route.baseURL) : ''
  const explicitApi = typeof route.api === 'string' && route.api !== '' ? route.api : undefined
  if (explicitBase !== '') {
    const api = explicitApi ?? defaultApiFor(meta, route)
    return [{ base: explicitBase, isAnthropic: api === 'anthropic-messages', api }]
  }
  if (meta === undefined) return []
  const declared = declaredModelIds(route)
  const out: ResolvedEndpoint[] = []
  const seen = new Set<string>()
  const add = (api: string | undefined, rawBase: string | undefined): void => {
    if (api === undefined || api === '' || rawBase === undefined || rawBase === '') return
    const base = trimBase(rawBase)
    const key = endpointFamily(api) + ' ' + base
    if (seen.has(key)) return
    seen.add(key)
    out.push({ base, isAnthropic: api === 'anthropic-messages', api })
  }
  for (const model of meta.models) {
    if (declared !== undefined && !declared.includes(model.id)) continue
    add(explicitApi ?? model.api ?? meta.api, model.baseUrl ?? meta.baseUrl)
  }
  if (out.length === 0) {
    // 模型表没带端点 / 声明的全是目录外模型：回退 provider 级默认端点（工厂带了才有）
    add(explicitApi ?? meta.api, meta.baseUrl)
  }
  return out
}

/**
 * 「测试」端点解析（/provider/test-model 用）：
 *   - 路由显式写了 baseURL：照用它（只去尾斜杠），协议按显式 api / 该模型目录协议；
 *   - 没写 baseURL：先按测试的那个模型在目录里的条目继承端点（模型自带 baseUrl/api），
 *     再回退 pi-ai 工厂的官方默认端点；两者都没有才返回 undefined，调用方如实回报；
 *   - 不传 modelId 时取 {@link resolveRouteEndpoints} 继承到的第一条端点。
 */
export function resolveTestEndpoint(
  route: { id: string; baseURL?: string; api?: string; models?: unknown },
  root?: string,
  modelId?: string,
): ResolvedEndpoint | undefined {
  const meta = piAiMetas(root ?? activePiAiRoot()).get(route.id)
  const explicitBase = typeof route.baseURL === 'string' && route.baseURL !== '' ? trimBase(route.baseURL) : ''
  const explicitApi = typeof route.api === 'string' && route.api !== '' ? route.api : undefined
  const model = modelId !== undefined && modelId !== '' && meta !== undefined
    ? meta.models.find((entry) => entry.id === modelId)
    : undefined
  if (explicitBase !== '') {
    const api = explicitApi ?? model?.api ?? defaultApiFor(meta, route)
    return { base: explicitBase, isAnthropic: api === 'anthropic-messages', api }
  }
  if (meta === undefined) return undefined
  if (model !== undefined) {
    const api = explicitApi ?? model.api ?? meta.api
    const base = model.baseUrl ?? meta.baseUrl
    if (api !== undefined && api !== '' && base !== undefined && base !== '') {
      return { base: trimBase(base), isAnthropic: api === 'anthropic-messages', api }
    }
  }
  return resolveRouteEndpoints(route, root)[0]
}
