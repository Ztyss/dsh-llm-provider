/**
 * 浏览器端数据层：同源 HTTP/RPC、额度快照缓存、目录/投影的读与归一化。
 * 组件不直接 fetch——全走这里。
 */
import react from 'react'
import type { AnyRecord } from '../types.js'
import { t } from './i18n.js'
import type {
  CatalogGroup,
  CatalogModel,
  ModelDetail,
  ModelSelection,
  PlanAccount,
  ProjectionCell,
  SessionsFace,
  SnapshotStore,
} from './types.js'

/** 同源 GET → JSON：宿主自建读路由（/plan/status、/provider/status|presets|models）的唯一入口。 */
export function getJson(url: string): Promise<any> {
  return fetch(url).then(function (response) {
    return response.json()
  })
}

/** 同源 POST JSON → JSON：宿主自建写路由（refresh / remove / test / update）的唯一入口。 */
export function postJson(url: string, body?: unknown): Promise<any> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body === undefined ? {} : body),
  }).then(function (response) {
    return response.json()
  })
}

/** 额度快照：60 秒内复用，force 绕过（和宿主端缓存同拍）。 */
var planCache: { at: number; value: unknown } = { at: 0, value: null }

/** 快照订阅者：设置页刷新/删除某一家之后，座位指示器与 /model 命令要立刻跟上。 */
type PlanListener = (payload: unknown) => void
var planListeners: PlanListener[] = []

/**
 * 订阅共享额度快照。每次快照被写入（重拉、单卡刷新、删除某家）都会收到新值。
 * @param listener - 收到新快照的回调。
 * @returns 退订函数（组件卸载时调）。
 */
export function onPlanChange(listener: PlanListener): () => void {
  planListeners.push(listener)
  return function () {
    planListeners = planListeners.filter(function (entry) { return entry !== listener })
  }
}

/**
 * 写入共享快照并广播。所有写入都走这里，快照只有一个源头——设置页卡片、座位指示器与
 * `/model` 命令读的都是它，不会各自停在旧值上。
 * @param value - 新的快照值。
 * @returns 同一个值，便于调用方直接拿来 setState。
 */
function writePlanCache(value: unknown): unknown {
  planCache = { at: Date.now(), value: value }
  var listeners = planListeners.slice()
  for (var i = 0; i < listeners.length; i += 1) {
    try {
      listeners[i](value)
    } catch (cause) { /* 某个订阅者出错不该拖累其他读者 */ }
  }
  return value
}

export function loadPlanStatus(force: boolean): Promise<any> {
  if (!force && planCache.value !== null && Date.now() - planCache.at < 60000) {
    return Promise.resolve(planCache.value)
  }
  return getJson('/plan/status' + (force === true ? '?refresh=1' : '')).then(function (payload) {
    return writePlanCache(payload)
  })
}

/** 宿主桥接状态（pi-ai 版本、路由表、测试环境标记）。 */
export function loadProviderStatus() {
  return getJson('/provider/status')
}

/**
 * 桥接状态拿不到时的占位：设置页据此渲染错误行，界面不至于空着。
 *
 * 现取而不是做成模块常量：这是**给用户看的一句文案**，做成常量就把语言钉在模块求值那一刻，
 * 切语言之后它还是老语言（`t` 是 live binding，但常量不再求值）。
 */
export function statusUnavailable(): { bridge: { active: boolean; error: string } } {
  return { bridge: { active: false, error: t('data.hostUnavailable') } }
}

/**
 * 详情索引的键：`provider/id`。
 *
 * 不能用模型 id 单键：pi-ai 目录里跨 provider 重名是常态（实测 claude-opus-5 同时属于
 * anthropic / cloudflare-ai-gateway / openrouter 等 7 家），单键索引会被后读到的那份盖掉，
 * 于是另一家的行挂上这家的能力。provider id 是 kebab-case 短标识，不会含 `/`。
 */
export function detailKeyOf(provider: string, id: string): string {
  return String(provider) + '/' + String(id)
}

/**
 * 宿主内置 pi-ai 目录的模型 id 集（`/provider/models` 附带）：provider → id[]。
 *
 * 官方 `llm-pi-ai` 保存校验用的是宿主那份 pi-ai，可能与插件的桥接副本差几个版本；
 * 界面上的候选来自桥接目录，宿主不认识的 id 存不进去。undefined = 没拿到（跳过校验）。
 */
var hostCatalogCache: Record<string, string[]> | undefined
/** 宿主目录里每家出现过哪些协议：只有一个协议时，目录外模型也能被兜底，不该标「未收录」。 */
var hostProtocolsCache: Record<string, string[]> | undefined

/** 最近一次 `/provider/models` 带回的宿主目录。 */
export function hostCatalogOf(): Record<string, string[]> | undefined {
  return hostCatalogCache
}

/** 最近一次带回的「宿主目录里每家的协议列表」。 */
export function hostProtocolsOf(): Record<string, string[]> | undefined {
  return hostProtocolsCache
}

/**
 * 模型详情（生效 pi-ai 包的全量元数据 + 路由声明补齐），建两套索引：
 *   - `provider/id`：首选——同一个 id 在不同 provider 下能力可能不同（issue #5 的索引口径）；
 *   - 裸 `id`：兜底——老版本宿主不下发 provider 字段时还能查到，先到先得。
 */
export function loadModelDetailMap(): Promise<Record<string, ModelDetail>> {
  return getJson('/provider/models').then(function (payload) {
    var map: Record<string, ModelDetail> = {}
    if (payload === null || payload === undefined || !Array.isArray(payload.models)) return map
    // 宿主内置 pi-ai 的目录（provider → id[]）与每家的协议列表：保存前校验用（老宿主不带）
    hostCatalogCache = payload.hostCatalog !== null && payload.hostCatalog !== undefined && typeof payload.hostCatalog === 'object'
      ? payload.hostCatalog
      : undefined
    hostProtocolsCache = payload.hostProtocols !== null && payload.hostProtocols !== undefined && typeof payload.hostProtocols === 'object'
      ? payload.hostProtocols
      : undefined
    for (var i = 0; i < payload.models.length; i += 1) {
      var detail = payload.models[i]
      if (detail === null || typeof detail !== 'object') continue
      if (typeof detail.provider === 'string' && detail.provider !== '') {
        map[detailKeyOf(detail.provider, detail.id)] = detail
      }
      var bare = String(detail.id)
      if (map[bare] === undefined) map[bare] = detail
    }
    return map
  })
}

/** 查一条模型详情：先按 provider+id，查不到再退回裸 id。 */
export function lookupDetail(
  map: Record<string, ModelDetail> | undefined | null,
  providerId: string,
  modelId: string,
): ModelDetail | undefined {
  if (map === undefined || map === null) return undefined
  var qualified = map[detailKeyOf(providerId, modelId)]
  if (qualified !== undefined) return qualified
  return map[modelId]
}

/**
 * 跨 provider 查同 id 的模型详情（发现清单展示用）：优先 pi-ai 目录（source==='pi-ai'，
 * 官方参数），没有再退回任何来源的第一条。查不到返回 undefined——调用方显示「—」。
 */
export function lookupDetailAnySource(
  map: Record<string, ModelDetail> | undefined | null,
  modelId: string,
): ModelDetail | undefined {
  if (map === undefined || map === null || modelId === '') return undefined
  var fallback: ModelDetail | undefined = undefined
  for (var key in map) {
    var detail = map[key]
    if (detail === undefined || detail === null || detail.id !== modelId) continue
    if (detail.source === 'pi-ai') return detail
    if (fallback === undefined) fallback = detail
  }
  return fallback
}

/** 生效目录里属于某个 provider 的全部模型（逐模型编辑器的候选来源）。 */
export function detailsOfProvider(
  map: Record<string, ModelDetail> | undefined | null,
  providerId: string,
): ModelDetail[] {
  if (map === undefined || map === null) return []
  var own: ModelDetail[] = []
  var prefix = providerId + '/'
  for (var key in map) {
    if (key.indexOf('/') === -1 || key.slice(0, prefix.length) !== prefix) continue
    var detail = map[key]
    if (typeof detail.id !== 'string') continue
    own.push(detail)
  }
  return own
}

/**
 * 保存清单后的详情索引剪除（用户 10-10 报的幽灵行）。
 *
 * detailsById 只在挂载时拉一次（effect 依赖 []），onSaved 的本地覆盖只合并不删除——
 * 被删条目的 `路由id/模型id` 键留在索引里，重开编辑器被 detailsOfProvider
 * （own-details 分支）重新加回行；重进 provider 卡片（重挂载重拉）幽灵才消失。
 * 保存时就地剪掉，语义：
 *   - 只剪该路由名下、新清单里没有的 declared 系键（source='declared'/undefined）；
 *     provider 字段一并对上（undefined 时按老宿主形状信任键前缀）；
 *   - adapter（发现的）与 pi-ai（目录的）详情不动——重挂载重拉后它们还会回来，
 *     本地剪了反而与重挂载态不一致；
 *   - 裸 id 兜底键只在指向被删详情**本体**时一并清（先到先得的裸键可能属于别家）。
 * 纯函数：返回新对象，不改入参。
 */
export function pruneDeclaredDetails(
  map: Record<string, ModelDetail>,
  routeId: string,
  keptIds: readonly string[],
): Record<string, ModelDetail> {
  var keep: Record<string, boolean> = {}
  for (var i = 0; i < keptIds.length; i += 1) keep[keptIds[i]] = true
  var prefix = routeId + '/'
  // 第一遍：剪限定键，收集被删详情本体（第二遍判裸键引用，顺序无关）
  var doomed = new Set<unknown>()
  var survivors: Record<string, ModelDetail> = {}
  for (var key of Object.keys(map)) {
    var detail = map[key]
    var provider = detail !== null && typeof detail === 'object' ? detail.provider : undefined
    var source = detail !== null && typeof detail === 'object' ? detail.source : undefined
    if (key.slice(0, prefix.length) === prefix) {
      var id = key.slice(prefix.length)
      var owned = provider === routeId || provider === undefined
      if (keep[id] !== true && owned && (source === undefined || source === 'declared')) {
        if (detail !== null && typeof detail === 'object') doomed.add(detail)
        continue
      }
    }
    survivors[key] = detail
  }
  // 第二遍：指向被删详情本体的裸键一并清；指向别家对象的不动
  var next: Record<string, ModelDetail> = {}
  for (var key2 of Object.keys(survivors)) {
    if (doomed.has(survivors[key2]) === true) continue
    next[key2] = survivors[key2]
  }
  return next
}

/**
 * baseURL 归一化（比一比两条 API 地址是不是同一个端点）：host 大小写归一、去尾斜杠，
 * 路径保留大小写（路径不同就是不同端点，不能误配）。
 * 不是合法绝对 URL 返回 undefined——调用方按「没有可匹配的地址」处理。
 */
export function normalizeBaseUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  var trimmed = value.trim()
  if (trimmed === '') return undefined
  try {
    var parsed = new URL(trimmed)
    return parsed.protocol + '//' + parsed.host.toLowerCase() + parsed.pathname.replace(/\/+$/, '')
  } catch {
    return undefined
  }
}

/**
 * custom 路由的 pi-ai 目录候选（用户 09-28 需求）：路由 id 不在目录里时，按 baseURL
 * 与目录里每条模型详情的 baseUrl **精确相等**映射到目录 provider，编辑模型清单时就能
 * 看到它的全量模型（custom zai 看到 pi-ai zai 的清单）。目录路由自身（provider 等于
 * 路由 id）不收录——那部分由 {@link detailsOfProvider} 负责，两路无交集。
 * 详情索引是双键（provider/id + 裸 id 兜底），按 detailKeyOf 去重防同一条进两次。
 */
export function catalogCandidatesOf(
  map: Record<string, ModelDetail> | undefined | null,
  account: { id?: unknown; baseUrl?: unknown },
): ModelDetail[] {
  if (map === undefined || map === null) return []
  var baseUrl = normalizeBaseUrl(account?.baseUrl)
  var routeId = typeof account?.id === 'string' ? account.id : ''
  if (baseUrl === undefined) return []
  var out: ModelDetail[] = []
  var seen: Record<string, boolean> = {}
  for (var key in map) {
    var detail = map[key]
    if (detail === undefined || detail === null || typeof detail.id !== 'string' || detail.id === '') continue
    if (typeof detail.provider !== 'string' || detail.provider === '' || detail.provider === routeId) continue
    if (normalizeBaseUrl(detail.baseUrl) !== baseUrl) continue
    var dedupe = detailKeyOf(detail.provider, detail.id)
    if (seen[dedupe] === true) continue
    seen[dedupe] = true
    out.push(detail)
  }
  return out
}

/**
 * 目录外路由按 baseURL **一对一**映射到的目录 provider。
 *
 * 判据与 {@link catalogCandidatesOf} 相同（归一后端点精确相等），只回答「映射到了哪一家」：
 * 协议形态要跟着那家走，界面上才和目录家一致（用户 11-30：继承配置的 custom 路由，
 * 协议显示应与被继承的那家相同）。映射到**多家**时返回 undefined——判不出该跟谁，
 * 退回「自定义 provider」让用户显式选协议。
 * @param details - 模型详情索引（含 provider + baseUrl）。
 * @param routeId - 路由 id（目录家自己不算映射）。
 * @param baseUrl - 路由端点。
 */
export function mappedCatalogProvider(
  details: Record<string, ModelDetail> | undefined | null,
  routeId: string,
  baseUrl: unknown,
): string | undefined {
  if (details === undefined || details === null) return undefined
  var target = normalizeBaseUrl(baseUrl)
  if (target === undefined) return undefined
  var found: string | undefined
  for (var key in details) {
    var detail = details[key]
    if (detail === undefined || detail === null) continue
    if (typeof detail.provider !== 'string' || detail.provider === '' || detail.provider === routeId) continue
    if (normalizeBaseUrl(detail.baseUrl) !== target) continue
    if (found === undefined) { found = detail.provider; continue }
    if (found !== detail.provider) return undefined
  }
  return found
}

/** 不可变地合并一组 key（几个 setState 都这么写，集中一处）。 */
export function withKeys(prev: AnyRecord, patch: AnyRecord): AnyRecord {
  var next: AnyRecord = {}
  for (var k in prev) next[k] = prev[k]
  for (var k2 in patch) next[k2] = patch[k2]
  return next
}

/** 不可变地改 map 里的一个 key。 */
export function withKey(prev: AnyRecord, key: string, value: unknown): AnyRecord {
  var patch: AnyRecord = {}
  patch[key] = value
  return withKeys(prev, patch)
}

/** 快照里剔掉一家（删除 provider 后用：不打上游、不让卡片复活）。 */
export function withoutAccount(payload: unknown, id: string): unknown {
  if (payload === null || payload === undefined || typeof payload !== 'object') return payload
  var record = payload as AnyRecord
  if (!Array.isArray(record.accounts)) return payload
  return {
    ...record,
    accounts: record.accounts.filter(function (account) {
      return account.id !== id
    }),
  }
}

/**
 * 把宿主实查回来的一个账户并进共享快照并广播（单卡刷新用）。
 * 列表里已经有这一家就盖掉，没有就补上——补上这条是必要的：刷新可能发生在
 * 首次拉取失败、或这一家刚被加进来（还没进快照）的时候。
 * @param fresh - `/provider/refresh` 回传的 account。
 */
export function mergePlanAccount(fresh: AnyRecord): unknown {
  var current = planCache.value
  var base: AnyRecord = current === null || current === undefined || typeof current !== 'object'
    ? {}
    : current as AnyRecord
  var accounts = Array.isArray(base.accounts) ? base.accounts : []
  var known = false
  for (var i = 0; i < accounts.length; i += 1) {
    var entry = accounts[i]
    if (entry !== null && typeof entry === 'object' && (entry as AnyRecord).id === fresh.id) known = true
  }
  return writePlanCache({
    ...base,
    accounts: known
      ? accounts.map(function (account) {
          return (account as AnyRecord).id === fresh.id ? fresh : account
        })
      : accounts.concat([fresh]),
    fetchedAt: new Date().toISOString(),
  })
}

/** 从客户端缓存里剔除一家并广播（删除 provider 后用：不打上游、不让卡片复活）。 */
export function dropPlanAccount(id: string) {
  writePlanCache(withoutAccount(planCache.value, id))
}

/**
 * 官方远程 RPC 同源调用（/api/<ns>/<method>，client-request 信封，cookie 自动认证）。
 * @param failMessage 信封里没有 error 对象时的兜底文案（默认走 data.callFailed）。
 */
export function apiCall(method: string, args: unknown, failMessage?: string): Promise<any> {
  return postJson('/api/' + method, {
    type: 'client-request',
    rpcId: 'dsh-llm-provider-' + String(Date.now()) + '-' + String(Math.random()).slice(2, 8),
    method: method,
    payload: { args: args },
  }).then(function (envelope) {
    var result = envelope && envelope.result
    if (result && result.ok === true) return result.value
    throw new Error(result && result.error
      ? String(result.error.code) + ': ' + String(result.error.message)
      : (failMessage === undefined ? t('data.callFailed') : failMessage))
  })
}

/**
 * 目录 RPC 的 method 名（首次成功后记下来，后续不再试探）。
 *
 * 0.3.0 起官方把目录查询从 `sessionController` 的 `session/modelCatalog` 挪到
 * `modelController` 的 `models/catalog`（无参，result 多了 `failures`）；旧内核只有旧名。
 * 两边下发的 value 同形：`{ groups, default }`——group 是 `{ id, name, models }`，
 * model 是 `{ id, name, reasoning: { efforts: [{ id }], defaultEffort } }`。
 */
var catalogMethod = 'models/catalog'

/**
 * 模型目录：官方目录 RPC 的同源调用（官方选择器走的是同一条路）。
 *
 * 先试新 method，解不出（旧内核只有 `session/modelCatalog`，网关回 404 "not found"）再退回旧名。
 * 名称只在第一次失败时换一次，之后固定——避免每次开面板都白打一个错请求。
 * @returns `{ groups, default }`；default 是宿主默认选择，官方用它兜底
 *   （`current = projected.next ?? catalog.default`）——会话还没选过模型时显示的就是它。
 */
export function loadModelCatalog(): Promise<{ groups: ReturnType<typeof normalizeGroups>; default: ReturnType<typeof normalizeSelection> }> {
  return apiCall(catalogMethod, {}, t('data.catalogFailed'))
    .catch(function (error: unknown) {
      if (catalogMethod !== 'models/catalog') throw error
      catalogMethod = 'session/modelCatalog'
      return apiCall(catalogMethod, {}, t('data.catalogFailed'))
    })
    .then(function (value) {
      var catalog = value === null || typeof value !== 'object' ? {} : value
      return { groups: normalizeGroups(catalog.groups), default: normalizeSelection(catalog.default) }
    })
}

/** 一个 provider/model/reasoningEffort 选择；形状不对就当作没有。 */
export function normalizeSelection(value: unknown): ModelSelection | undefined {
  if (value === null || typeof value !== 'object') return undefined
  var record = value as AnyRecord
  if (typeof record.provider !== 'string' || typeof record.model !== 'string') return undefined
  return typeof record.reasoningEffort === 'string'
    ? { provider: record.provider, model: record.model, reasoningEffort: record.reasoningEffort }
    : { provider: record.provider, model: record.model }
}

/** 切换模型：GUI 自己的同源 RPC，和官方选择器同一条路。 */
export function submitSelection(sessionId: string, provider: string, model: string, reasoningEffort: unknown): Promise<boolean> {
  var request: { sessionId: string; provider: string; model: string; reasoningEffort?: string } = { sessionId: sessionId, provider: provider, model: model }
  if (typeof reasoningEffort === 'string') request.reasoningEffort = reasoningEffort
  return apiCall('session/selectModel', { request: request }, t('data.switchFailed')).then(function () {
    return true
  })
}

/** provider id → 额度账户（两边用同一套 route id，直接对上）。 */
export function accountsById(payload: unknown): Record<string, PlanAccount> {
  var map: Record<string, PlanAccount> = {}
  var source: AnyRecord | undefined = payload === null || payload === undefined ? undefined : (payload as AnyRecord)
  var accounts = source !== undefined && Array.isArray(source.accounts)
    ? source.accounts
    : []
  for (var i = 0; i < accounts.length; i += 1) map[accounts[i].id] = accounts[i]
  return map
}

var EMPTY_CELL = {
  getSnapshot: function () {
    return undefined
  },
  subscribe: function () {
    return function () {}
  },
}

/** 模型选择投影的 cell；读不到时给一个永远 undefined 的假 cell，组件照样能渲染。 */
export function selectionCell(sessions: SessionsFace | undefined, sessionId: string): ProjectionCell {
  if (sessions === undefined || typeof sessions.binding !== 'function') return EMPTY_CELL
  var binding
  try {
    binding = sessions.binding(sessionId)
  } catch (error) {
    return EMPTY_CELL
  }
  var face = binding && binding.session && binding.session.projections
  if (face === undefined || typeof face.faceOf !== 'function') return EMPTY_CELL
  try {
    var cell = face.faceOf('modelSelection')
    if (cell !== undefined && typeof cell.getSnapshot === 'function' && typeof cell.subscribe === 'function') return cell
  } catch (error) {
    return EMPTY_CELL
  }
  return EMPTY_CELL
}

/** 投影值 → 当前 provider/model；投影可能是原值或 {next} 形状。 */
export function unwrap(value: unknown): ModelSelection | undefined {
  var record = value as AnyRecord
  if (value !== null && typeof value === 'object' && typeof record.provider === 'string') return record as unknown as ModelSelection
  if (value !== null && typeof value === 'object' && record.next !== null && typeof record.next === 'object') {
    var next = record.next as AnyRecord
    if (typeof next.provider === 'string') return next as unknown as ModelSelection
  }
  return undefined
}

/** 读一次 snapshot store，失败当作没有。 */
export function snapshotOf(store: SnapshotStore | undefined | null): AnyRecord | undefined {
  if (store === undefined || store === null || typeof store.getSnapshot !== 'function') return undefined
  try {
    return store.getSnapshot() as AnyRecord | undefined
  } catch (error) {
    return undefined
  }
}

/**
 * 轮询一个 snapshot store（官方目录服务给的 store）。
 * 不用 useSyncExternalStore：不同 dsh 版本上 store 的 subscribe 契约不保证一致，
 * 订阅失败会把整块 UI 拖崩；轮询只影响「当前」标记的实时性。
 */
export function usePolledSnapshot(store: SnapshotStore | undefined, intervalMs: number): AnyRecord | undefined {
  var state = react.useState(function () {
    return snapshotOf(store)
  })
  react.useEffect(
    function () {
      if (store === undefined || store === null) return undefined
      function read() {
        state[1](snapshotOf(store))
      }
      read()
      var timer = setInterval(read, intervalMs)
      return function () {
        clearInterval(timer)
      }
    },
    [store],
  )
  return state[0]
}

/** 官方目录分组 → 我们内部统一的 [{ id, name, models: [{id, name, contextWindow?}] }]。 */
export function normalizeGroups(rawGroups: unknown): CatalogGroup[] {
  var groups = Array.isArray(rawGroups) ? rawGroups : []
  var normalized: CatalogGroup[] = []
  for (var i = 0; i < groups.length; i += 1) {
    var group = groups[i]
    if (group === null || typeof group !== 'object') continue
    var groupRecord = group as AnyRecord
    var providerId = typeof groupRecord.provider === 'string' ? groupRecord.provider : groupRecord.id
    if (typeof providerId !== 'string') continue
    var models: CatalogModel[] = []
    var raw = Array.isArray(groupRecord.models) ? groupRecord.models : []
    for (var j = 0; j < raw.length; j += 1) {
      var model = raw[j]
      if (typeof model === 'string') models.push({ id: model, name: model })
      else if (model !== null && typeof model === 'object') {
        var modelRecord = model as AnyRecord
        if (typeof modelRecord.id !== 'string') continue
        var entry: CatalogModel = {
          id: modelRecord.id,
          name: typeof modelRecord.name === 'string' ? modelRecord.name : modelRecord.id,
        }
        var cw = modelRecord.contextWindow ?? modelRecord.context_window ?? modelRecord.maxContextWindow
        if (typeof cw === 'number' && Number.isFinite(cw) && cw > 0) entry.contextWindow = cw
        // 思考强度档位：官方目录的 reasoning.efforts（id/name 列表 + 默认值）
        if (modelRecord.reasoning !== null && typeof modelRecord.reasoning === 'object') {
          var reasoningRecord = modelRecord.reasoning as AnyRecord
          var efforts = Array.isArray(reasoningRecord.efforts) ? reasoningRecord.efforts : []
          var effortIds: string[] = []
          for (var r = 0; r < efforts.length; r += 1) {
            var effort = efforts[r]
            var effortId = typeof effort === 'string' ? effort : (effort && (effort as AnyRecord).id)
            if (typeof effortId === 'string' && effortId !== '') effortIds.push(effortId)
          }
          if (effortIds.length > 0) {
            entry.reasoning = {
              efforts: effortIds,
              default: typeof reasoningRecord.defaultEffort === 'string' ? reasoningRecord.defaultEffort : undefined,
            }
          }
        }
        models.push(entry)
      }
    }
    normalized.push({
      id: providerId,
      name: typeof groupRecord.name === 'string' ? groupRecord.name : providerId,
      models: models,
    })
  }
  return normalized
}

/** 目录里按 provider id 找分组（预设清单这类 id 列表也复用）。 */
export function findById<T extends { id: string }>(list: T[], id: string): T | undefined {
  for (var i = 0; i < list.length; i += 1) {
    if (list[i].id === id) return list[i]
  }
  return undefined
}

/** 目录里按 provider id + 模型 id 找模型（当前选择回显、点选提交都用它）。 */
export function findModel(groups: CatalogGroup[], providerId: string, modelId: string): CatalogModel | undefined {
  var group = findById(groups, providerId)
  if (group === undefined) return undefined
  for (var j = 0; j < group.models.length; j += 1) {
    if (group.models[j].id === modelId) return group.models[j]
  }
  return undefined
}
