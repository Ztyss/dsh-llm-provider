/**
 * Provider 编辑模式的表单模型（纯函数）。
 *
 * ## 为什么需要它
 *
 * 官方 `ui-settings-models` 被本插件禁用后，「供应商级信息」失去了编辑入口。
 * 之前的唯一写入路径是「＋ 添加供应商」面板被复用为"更新已有路由"，代价很大：
 * 必须重选同一个预设、重打一遍 API key、还要测试通过才放行保存
 * （`settings.ts` 的 `test.phase === 'ok'` 门槛）。而**目录预设**的 baseURL 因为
 * `pickPreset` 预填被锁成只读、api 也只在自定义预设时可改——也就是说
 * **非自定义供应商的端点在界面上根本改不了**。
 *
 * 这个模块提供"卡片级编辑"所需的表单模型，和 `model-editor.ts` 一样保持纯函数：
 * 输入是宿主 `/provider/status` 给的 route 数据，输出是可直接写进 `settings/mutate`
 * 的 ops。视图（渲染）留在 `settings.ts`，这里只负责"值怎么来、怎么校验、怎么写"。
 *
 * ## 设计要点
 *
 * - **只写改动过的字段**：表单带 `original` 快照，值没变就不发 op。编辑时最常见的
 *   操作是"只改一项"，没必要把四项全写一遍（也减少误伤用户手写配置的机会）。
 * - **清空 = unset**：删掉 baseURL 的语义是"回到默认端点"，不是"baseURL 等于空串"。
 * - **路径带字段名**：宿主的 `applyPathOp` 对"路径正好到对象本身"的 set 是整段替换，
 *   会静默吃掉手写的 `models` / `compat`（issue #1 的数据丢失坑），所以一律
 *   `['providers', id, field]`。
 * - **apiKey 不进这里**：凭据值走 `credentials/set`（另一条通道），本模块只管配置字段。
 */

/** 一张编辑表单的值（都是字符串；空串表示"清掉这个键"）。 */
export interface ProviderEditForm {
  displayName: string
  api: string
  baseURL: string
  apiKeyEnv: string
}

/**
 * 可显式指定的协议（宿主 `@deepseek-ai/dsh-llm-pi-ai` 的 `PROTOCOLS` 表镜像）。
 *
 * 宿主 `provider.ts:48-53` 只认这 4 种；`config.ts:358` 的 `api: z.union(supportedProtocols())`
 * 会拒绝其它值。bedrock / vertex / azure / codex / mistral 不在表里不是因为没人用，而是
 * 它们的认证（SigV4 / project+location / api-version / OAuth）这套配置形状表达不了——
 * 显式覆盖只会拿到一个认证不了的 provider。宿主扩表时这里同步。
 *
 * 顺序即界面顺序：手写网关最常说的协议排前面（宿主注释明确把 openai-completions 排首位）。
 */
export const PROVIDER_API_OPTIONS: readonly string[] = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
]

/**
 * 协议的人类可读文案：界面上不裸露 api 串（用户 09-23 批注）。
 * 认不出的值原样返回——自定义/中转路由可能写了别的 adapter 名。
 */
export function providerApiLabel(api: string): string {
  if (api === 'anthropic-messages') return 'Anthropic Messages'
  if (api === 'openai-completions') return 'OpenAI Completions'
  if (api === 'openai-responses') return 'OpenAI Responses'
  if (api === 'google-generative-ai') return 'Google Generative AI'
  return api
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 从宿主返回的 route 数据里取出可编辑字段的初始值。
 * @param route - `/provider/status` 的 `routes[]` 里的一条。
 */
export function providerEditForm(route: unknown): ProviderEditForm {
  const record = (route !== null && typeof route === 'object' ? route : {}) as Record<string, unknown>
  return {
    displayName: str(record['displayName'] ?? record['name']),
    api: str(record['api']),
    baseURL: str(record['baseURL'] ?? record['baseUrl']),
    apiKeyEnv: str(record['apiKeyEnv']),
  }
}

/**
 * 表单 → 写入 ops。只发真的改过的字段；空值发 `unset` 而不是 `set ''`。
 *
 * 与「添加供应商」那条路径（`providerSaveOps`）的区别就在这两点上：添加时"空值不发 op"
 * 是对的（没选协议不该把已有 api 抹成空串），而编辑时用户清空一个字段表达的正是
 * "移除这个键"；`set ''` 会在配置里留下一个值为空串的项，下游还得再判一次空。
 *
 * @param routeId - 目标 route id。
 * @param form - 表单当前值。
 * @param original - 打开编辑时的原值快照。
 * @returns 可直接交给 `settings/mutate` 的 ops（空数组 = 什么都没改）。
 */
export function providerEditSaveOps(routeId: string, form: ProviderEditForm, original: ProviderEditForm): unknown[] {
  const ops: unknown[] = []
  const fields: (keyof ProviderEditForm)[] = ['displayName', 'api', 'baseURL', 'apiKeyEnv']
  for (const field of fields) {
    const next = String(form[field] ?? '').trim()
    const prev = String(original[field] ?? '').trim()
    if (next === prev) continue
    if (next === '') {
      ops.push({ op: 'unset', path: ['providers', routeId, field] })
      continue
    }
    ops.push({ op: 'set', path: ['providers', routeId, field], value: next })
  }
  return ops
}

/**
 * 表单校验：返回错误文案的词典键（全部合法时是 undefined）。
 *
 * 只拦真正会出问题的输入，不做多余的格式审查：
 *   - `api` 必须是 pi-ai 认得的那两种之一——写错了适配器装不起来，而且报错很远；
 *   - `baseURL` 给了就必须是 http(s) 开头，否则请求会在很后面才失败；
 *   - `apiKeyEnv` 是环境变量名，限制成大写字母/数字/下划线（与新增面板的派生规则一致）；
 *   - 传了 `original` 时：api/baseURL/apiKeyEnv 改成空串不允许（用户要求：每一项都要有值，
 *     清空无法保存；显示名除外——留空 = 沿用路由 ID）。不传 original（离线测试/无快照）
 *     时退回只查格式。
 * @param form - 表单当前值。
 * @param original - 打开编辑时的原值快照（可选）。
 */
export function validateProviderEdit(form: ProviderEditForm, original?: ProviderEditForm): string | undefined {
  // 字段可能缺省（草稿按字段惰性创建）：undefined 一律按「没填」处理，不能误判成非法值
  const api = String(form.api ?? '')
  const baseURL = String(form.baseURL ?? '')
  const apiKeyEnv = String(form.apiKeyEnv ?? '')
  if (api !== '' && PROVIDER_API_OPTIONS.indexOf(api) === -1) return 'edit.badApi'
  if (baseURL !== '' && !/^https?:\/\//i.test(baseURL)) return 'edit.badBaseUrl'
  if (apiKeyEnv !== '' && !/^[A-Z0-9_]+$/.test(apiKeyEnv)) return 'edit.badKeyEnv'
  if (original !== undefined && original !== null) {
    // 只有凭据名必须留着：api / baseURL 留空是「默认（跟随目录）」的合法表达，
    // 保存时写成 unset（09-23 那条「每一项都要有值」在默认项出现后已不成立——
    // 用户 11-26 报：opencode-go 切默认后点保存没反应，就是它拦的）。
    if (String(form.apiKeyEnv ?? '').trim() === '' && String(original.apiKeyEnv ?? '').trim() !== '') return 'edit.emptyBlocked'
  }
  return undefined
}

/**
 * 表单里有没有实质改动（用于决定"保存"按钮是否可点）。
 * @param form - 表单当前值。
 * @param original - 打开编辑时的原值快照。
 */
export function isProviderEditDirty(form: ProviderEditForm, original: ProviderEditForm): boolean {
  return providerEditSaveOps('_', form, original).length > 0
}

/** 协议选择的形态：只读（等同默认）还是下拉。 */
export interface ApiChoice {
  /** readonly = 这家的目录协议至多一种，界面上不给下拉。 */
  mode: 'readonly' | 'select'
  /** 可选的具体协议（已按宿主 supportedProtocols 过滤，顺序即目录顺序）。 */
  apis: string[]
  /** 是否给「默认（跟随目录）」这一项（值为空串 = 不写 api）。 */
  allowDefault: boolean
  /**
   * 目录数据缺失（宿主没带 `apiGroups`，或这家在目录里一个模型都没有）。
   *
   * 这时只能按「跟随目录」处理，**绝不能退化成「宿主的 4 种都行」**——那会让每家
   * 看起来都支持 google 之类的协议（用户 11-25 报的就是这个现象，根因是宿主未重载）。
   */
  pending?: boolean
}

/**
 * 一条预设的协议选择形态。
 *
 * 判据是预设自带的 `apiGroups`（宿主 `/provider/presets` 按 (provider, api) 聚合出来）：
 *   - 目录内多协议 → 下拉：默认 + 这些协议（与宿主 `supportedProtocols()` 求交，
 *     宿主路由不了的协议（bedrock 这类）不给选，选了配置校验也过不去）；
 *   - 目录内单协议 → 只读「默认」：写死唯一协议会绕过目录 provider 复用，丢掉
 *     适配器包装（azure 的 baseUrl 归一化、openrouter 的 byApi 映射）；
 *   - 目录内但**拿不到分组** → 只读「默认」并标 `pending`（不猜）；
 *   - 目录外（`custom: true`）→ 下拉：宿主全部协议，**不给默认**——不写 api 时
 *     宿主没有目录可回退，会直接报 "route must name one"。
 * @param preset - `/provider/presets` 里的一条（缺字段/非对象按数据缺失处理）。
 */
export function apiChoiceOf(preset: unknown): ApiChoice {
  const record = (preset !== null && typeof preset === 'object' ? preset : {}) as Record<string, unknown>
  // 目录外：端点/协议全由用户填，宿主那 4 种都能路由；但没目录可回退，不给「默认」
  if (record['custom'] === true) {
    return { mode: 'select', apis: [...PROVIDER_API_OPTIONS], allowDefault: false, pending: false }
  }
  const rawGroups = Array.isArray(record['apiGroups']) ? record['apiGroups'] : []
  if (rawGroups.length === 0) {
    // 目录内但拿不到分组：老宿主（未重载，接口没带 apiGroups）或目录里没有模型。
    // 只给「默认」，不给具体协议——猜一组等于把用户骗进坏配置。
    return { mode: 'readonly', apis: [], allowDefault: true, pending: true }
  }
  const apis: string[] = []
  for (const group of rawGroups) {
    const api = group !== null && typeof group === 'object'
      ? String((group as Record<string, unknown>)['api'] ?? '')
      : ''
    if (api === '' || PROVIDER_API_OPTIONS.indexOf(api) === -1) continue
    if (apis.indexOf(api) === -1) apis.push(api)
  }
  return { mode: apis.length > 1 ? 'select' : 'readonly', apis, allowDefault: true, pending: false }
}

/**
 * 选某个协议时 API 地址应该变成什么。
 *
 * 「协议和地址对应变化」（用户 11-25 决定）：选具体协议就把该协议在目录里的端点
 * 填入地址框；选默认（空串）则清空——空 = 不写 baseURL = 跟随目录。
 * 找不到对应分组时给空串，让用户自己填，不猜一个可能错的端点。
 * @param preset - `/provider/presets` 里的一条。
 * @param api - 选中的协议（空串代表「默认（跟随目录）」）。
 * @returns 该协议的目录端点；没有就是空串。
 */
export function baseURLForApi(preset: unknown, api: string): string {
  if (api === '') return ''
  const record = (preset !== null && typeof preset === 'object' ? preset : {}) as Record<string, unknown>
  const rawGroups = Array.isArray(record['apiGroups']) ? record['apiGroups'] : []
  for (const group of rawGroups) {
    if (group === null || typeof group !== 'object') continue
    const entry = group as Record<string, unknown>
    if (String(entry['api'] ?? '') !== api) continue
    return typeof entry['baseURL'] === 'string' ? entry['baseURL'] : ''
  }
  return ''
}

/**
 * 选「默认（跟随目录）」时，这条路由会不会因为含目录外模型而保存失败。
 *
 * 宿主解析协议的顺序是 `request.api ?? base?.api ?? routeApi`，其中 `routeApi` 只在
 * 目录里该 provider 的协议**唯一**时有值；路由下声明了目录里没有的模型时，没有目录
 * 条目可回退，宿主会直接拒绝。这里前置拦下，别等用户点保存才报错（用户 11-25 决定）。
 * @param models - 路由声明/发现的模型清单（`{id}` 对象或裸字符串都认）。
 * @param api - 表单里选的协议（空串 = 跟随目录）。
 * @param knownIds - 目录里存在的模型 id 集合。
 */
export function needsExplicitApi(models: unknown, api: string, knownIds: ReadonlySet<string>): boolean {
  if (String(api ?? '') !== '') return false
  if (!Array.isArray(models)) return false
  for (const model of models) {
    let id = ''
    if (typeof model === 'string') id = model
    else if (model !== null && typeof model === 'object') id = String((model as Record<string, unknown>)['id'] ?? '')
    if (id === '') continue
    if (!knownIds.has(id)) return true
  }
  return false
}

/** followCatalogPlan 的结论。resolvedApi 非 undefined 时调用方应把它写进路由（连同 resolvedBaseURL 端点证据）。 */
export interface FollowCatalogPlan {
  ok: boolean
  resolvedApi: string | undefined
  resolvedBaseURL: string | undefined
  /** 校验目录里查不到的模型 id（顺序同入参）。 */
  unresolved: string[]
  /** ok=false 时点名的模型 id（协议冲突 / 证据不足），供文案展示。 */
  conflict: string[]
}

/**
 * 「跟随模型」（不写 api）在这条路由上宿主能不能落地；落不了地时给一个可写的具体协议。
 *
 * 与宿主 resolveEntry 同构（api = request.api ?? base?.api ?? routeApi，strict 校验）：
 *   - 模型 id 在校验目录这家名下 → base?.api 兜住；
 *   - 不在目录 → 校验目录里这家恰好只有一种协议时 routeApi 兜底（单协议家放行，不写
 *     api 才能保住目录 provider 复用与适配器包装）；
 *   - 多协议（或目录里没有这家）→ 宿主必拒，需要显式协议。
 * 显式协议从证据阶梯解析，并对**这次要保存的全集**求交（显式协议会覆盖每个模型的
 * 目录协议，写下去必须个个都说得了）：
 *   1. 目录详情里这家名下的条目（桥接目录通常比宿主校验目录新——这正是「跟随模型」
 *      的本意：取同家目录里这个模型的 api）；
 *   2. 目录详情里同 id 的其他家条目（同 id 同协议的合理推断）；
 *   3. 谁都给不出证据 → openai-completions（OpenAI 兼容最通用；与宿主 discoverModels
 *      的缺省一致，用户称「全局档位」）。
 * 目录内却查不到详情的模型按「证据不足」处理：显式协议覆盖它没有依据，宁可拦下让
 * 用户自己选，不静默猜（猜错是请求期才炸的错）。
 * @param providerId - 路由 id。
 * @param modelIds - 这次要保存的模型 id（只算勾选的；未勾选的不写入这条路由）。
 * @param api - 表单里选的协议（空串 = 跟随模型）。
 * @param catalog - 校验目录（provider → id[]）；undefined = 没拿到，跳过校验不误伤。
 * @param protocols - 校验目录里每家的协议列表（provider → api[]）；undefined 按单协议处理。
 * @param details - 目录详情索引（`provider/id` 与裸 `id` 双键，条目带 api/baseUrl）。
 */
export function followCatalogPlan(
  providerId: string,
  modelIds: unknown,
  api: string,
  catalog: Record<string, string[]> | undefined,
  protocols: Record<string, string[]> | undefined,
  details: unknown,
): FollowCatalogPlan {
  const clean = (): FollowCatalogPlan => ({ ok: true, resolvedApi: undefined, resolvedBaseURL: undefined, unresolved: [], conflict: [] })
  if (String(api ?? '') !== '') return clean()
  if (catalog === undefined || catalog === null) return clean()
  const ids: string[] = []
  if (Array.isArray(modelIds)) {
    for (const entry of modelIds) {
      if (typeof entry === 'string' && entry !== '') ids.push(entry)
    }
  }
  const known: ReadonlySet<string> | null = Array.isArray(catalog[providerId]) ? new Set(catalog[providerId]) : null
  const providerProtocols: string[] | undefined = protocols !== undefined && protocols !== null && Array.isArray(protocols[providerId])
    ? protocols[providerId].filter((entry) => typeof entry === 'string' && entry !== '')
    : undefined
  const unresolved: string[] = []
  if (known !== null) {
    for (const id of ids) {
      if (!known.has(id)) unresolved.push(id)
    }
  }
  if (unresolved.length === 0) return clean()
  // 单协议家：宿主用唯一协议兜底（routeApi）。不写 api 才能保住目录 provider 复用
  // 与适配器包装（azure 的 baseUrl 归一化、openrouter 的 byApi 映射）。
  if (providerProtocols !== undefined && providerProtocols.length === 1) {
    return { ok: true, resolvedApi: undefined, resolvedBaseURL: undefined, unresolved, conflict: [] }
  }
  const detailRecord = details !== undefined && details !== null && typeof details === 'object' ? (details as Record<string, unknown>) : undefined
  const detailEntry = (key: string): Record<string, unknown> | undefined => {
    const entry = detailRecord?.[key]
    return entry !== null && typeof entry === 'object' ? (entry as Record<string, unknown>) : undefined
  }
  const constrained: { id: string; apis: string[] }[] = []
  const opaque: string[] = []
  let evidenceBase: string | undefined
  for (const id of ids) {
    // 证据 1：目录详情里这家名下的条目（桥接目录通常比宿主校验目录新）
    const own = detailEntry(providerId + '/' + id)
    if (own !== undefined && typeof own['api'] === 'string' && PROVIDER_API_OPTIONS.indexOf(own['api'] as string) !== -1) {
      constrained.push({ id, apis: [own['api'] as string] })
      if (evidenceBase === undefined && typeof own['baseUrl'] === 'string' && own['baseUrl'] !== '') {
        evidenceBase = own['baseUrl']
      }
      continue
    }
    if (known !== null && known.has(id)) {
      // 目录内却查不到详情：写显式协议覆盖它没有依据，拦下让用户自己选
      opaque.push(id)
      continue
    }
    // 证据 2：目录详情里同 id 的其他家条目
    const others: string[] = []
    if (detailRecord !== undefined) {
      for (const key in detailRecord) {
        const entry = detailEntry(key)
        if (entry === undefined) continue
        if (entry['id'] !== id || entry['provider'] === providerId) continue
        const other = entry['api']
        if (typeof other === 'string' && PROVIDER_API_OPTIONS.indexOf(other) !== -1 && others.indexOf(other) === -1) {
          others.push(other)
        }
      }
    }
    if (others.length > 0) constrained.push({ id, apis: others })
  }
  if (opaque.length > 0) {
    return { ok: false, resolvedApi: undefined, resolvedBaseURL: undefined, unresolved, conflict: opaque }
  }
  let apis: string[]
  if (constrained.length === 0) {
    // 全员无证据：openai-completions 全局兜底（OpenAI 兼容最通用）
    apis = ['openai-completions']
  } else {
    apis = constrained[0].apis.slice()
    for (let ci = 1; ci < constrained.length; ci += 1) {
      apis = apis.filter((candidate) => constrained[ci].apis.indexOf(candidate) !== -1)
    }
    apis.sort((left, right) => PROVIDER_API_OPTIONS.indexOf(left) - PROVIDER_API_OPTIONS.indexOf(right))
    if (apis.length === 0) {
      return { ok: false, resolvedApi: undefined, resolvedBaseURL: undefined, unresolved, conflict: constrained.map((entry) => entry.id) }
    }
  }
  return { ok: true, resolvedApi: apis[0], resolvedBaseURL: evidenceBase, unresolved, conflict: [] }
}
