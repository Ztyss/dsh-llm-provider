/**
 * 浏览器端类型。
 *
 * 形状都是宿主/自家路由下发的 JSON，按「我们用到的那几样」就地声明，
 * 不引 dsh 的内部类型（理由见 ../types.ts 开头那条原则）。
 */
import type { BalanceRow, QuotaWindow } from '../adapters/shared.js'

/** 一个 provider/model/reasoningEffort 选择：会话投影、目录 current、提交载荷共用。 */
export interface ModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

/** 模型声明的思考强度档位表：档位 id 列表 + 默认档。 */
export interface CatalogReasoning {
  efforts: string[]
  default: string | undefined
}

/** 目录里的一个模型（当前选择回显、模型面板、模型行都用它）。 */
export interface CatalogModel {
  id: string
  name: string
  contextWindow?: number
  reasoning?: CatalogReasoning
}

/** 目录里的一个 provider 分组。 */
export interface CatalogGroup {
  id: string
  name: string
  models: CatalogModel[]
}

/** /provider/models 里的一条模型详情（pi-ai 目录 + route 声明的能力），按 provider + id 建索引。 */
export interface ModelDetail {
  id?: string
  /** 显示名（宿主那份是必填，客户端按可选读）。 */
  name?: string
  /** 这条详情属于哪家路由。跨 provider 重名（claude-opus-5 这种）全靠它区分。 */
  provider?: string
  api?: string
  baseUrl?: string
  contextWindow?: number
  maxTokens?: number
  /**
   * 视觉 / 视频 / 推理能力：`true` 支持，`false` 明确不支持，`undefined` **未知**。
   * 界面只给 `true` 打徽章，全是 undefined 时详情卡写「能力未知」——
   * 「没查过」不能当成「不支持」渲染。
   */
  vision?: boolean
  video?: boolean
  reasoning?: boolean
  thinkingLevels?: string[]
  /** 'pi-ai' = 上游目录；'declared' = 用户在路由里声明的；'adapter' = 适配器自报的（本地版新增，issue #5）。 */
  source?: 'pi-ai' | 'declared' | 'adapter'
}

/** 一条路由里声明的模型（settings 形状，编辑器只动这几个字段）。 */
export interface DeclaredModel {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  input?: string[]
  /** 其余字段（reasoningEfforts / compat / api …）原样保留，不在这里声明。 */
  [key: string]: unknown
}

/** 逐模型编辑器里的一行：候选模型 + 勾选态 + 可编辑字段。 */
export interface ModelEditRow {
  id: string
  name: string
  enabled: boolean
  contextWindow: string
  maxTokens: string
  vision: boolean
  video: boolean
  /** 该 id 在生效 pi-ai 目录里有没有权威元数据（没有就得把上下文/最大输出写全）。 */
  known: boolean
  /**
   * 宿主（DSH 内置 pi-ai，官方保存校验用它）目录里没有这个 id。
   *
   * 与 `known` / `inPiAi` 不是一回事：那两个看的是**插件生效的**目录（桥接副本，可能更新）；
   * 这个看宿主那份——候选里可能有宿主不认识的 id，存进去会被拒。undefined = 没拿到宿主目录。
   */
  hostMissing?: boolean
  /** 详情是不是真来自 pi-ai 目录（source==='pi-ai'）。✕ 只给目录外条目：declared（settings
   * 声明兜底）/ adapter（适配器自报）的详情不算「pi-ai 目录里有」——用户手写进 settings.yaml
   * 的自定义 id（目录没收录）也必须有 ✕（用户要求）。 */
  inPiAi: boolean
  /** 目录里那份的原值：用于（a）输入框的 placeholder（b）判断用户是否改过能力。 */
  knownContextWindow: number | undefined
  knownMaxTokens: number | undefined
  /** 目录元数据里的思维链标记（只读展示，编辑器不改它）。 */
  knownReasoning: boolean
  /** provider 自己在 pi-ai 目录里有这条（source='pi-ai' 且 provider=路由 id）：官方路由
   *  保存才允许裸 {id}（官方 resolver 按 (provider,id) 查得到目录）；custom 路由经 baseURL
   *  映射到的候选行为 false，保存时须物化全套声明（2026-11-18 zai-coding-cn-wc 裸 id 事故）。 */
  catalogOwn?: boolean
  /** 目录条目的思考档位表（thinkingLevelMap 非 null 档）：物化 reasoningEfforts 的第一手
   *  来源（比兄弟众数/家族表准确，与手写声明同构）。 */
  catalogLevels?: string[]
  originVision: boolean
  originVideo: boolean
  /** 本来就在路由声明里的原始条目（保存时以它为底，保住 reasoningEfforts/compat 等字段）。 */
  declared: DeclaredModel | undefined
  /** 本会话经「添加模型」表单新加的行：唯一允许 ✕ 删除的目录外来源（声明过的行也允许 ✕）。 */
  added?: boolean
  /** 经行内编辑面板改过参数（点击模型 ID 进入）：保存时把改过的参数覆盖进声明条目，
   *  其余手写字段（reasoningEfforts / compat）原样保留。 */
  edited?: boolean
  /** 自定义条目的思维链标记：添加表单勾选「推理」时为 true，保存时写进声明条目 reasoning: true。 */
  reasoning?: boolean
  /** 思考档位草稿（规范档 → 线值；off 的 '' = 不发送参数）。undefined = 未动过（保存时保留声明原文）。 */
  effortsDraft?: Record<string, string> | undefined
}

/** /plan/status 的 accounts 项：额度快照里的一家 provider（宿主在通用字段外还会带几个）。 */
export interface PlanAccount {
  id: string
  displayName?: string
  kind?: string
  authConfigured?: boolean
  baseUrl?: string
  websiteUrl?: string
  consoleCookieRef?: string
  consoleCookieConfigured?: boolean
  queryConfigNeeded?: boolean
  keyHint?: string
  deletable?: boolean
  /** 只喂模型选择器 chip；「模型服务」页按它过滤、不出卡片（官方账号 deepseek-account）。 */
  pickerOnly?: boolean
  credentialWarning?: string
  api?: string
  apiKeyEnv?: string
  error?: unknown
  fetchedAt?: string
  balances?: BalanceRow[]
  /** 余额合计（chip / 短文案口径）：balances 拆成钱包明细（充值余额/赠金）后合计单独带；
   *  缺省时消费端回落 balances[0]（见 format.ts balanceTotalOf）。 */
  balanceTotal?: string
  windows?: QuotaWindow[]
  /** 这条路由显式声明的模型清单（undefined = 没配，服务 pi-ai 目录全量）。 */
  models?: DeclaredModel[] | undefined
  /** 适配器给的一句话说明（欠费/未订阅套餐/限流…）。曾随快照下发但客户端不渲染，等于不可见。 */
  note?: string
}

/** 官方目录服务的 snapshot store；subscribe 契约各版本不一，我们只用 getSnapshot。 */
export interface SnapshotStore {
  getSnapshot?: () => unknown
  subscribe?: () => () => void
}

/** 会话 face 上的模型选择投影 cell。 */
export interface ProjectionCell {
  getSnapshot: () => unknown
  subscribe: () => () => void
}

/** sessions 服务：只用到 binding(sessionId).session.projections.faceOf(...) 与子代理寻址。 */
export interface SessionsFace {
  binding?: (sessionId: string) => {
    session?: { projections?: { faceOf?: (name: string) => ProjectionCell } }
  }
  /** 会话被寻址成某个子代理时返回其地址；普通会话返回 undefined（官方 /model 用它判可用性）。 */
  subagentAddress?: (sessionId: string) => unknown
}

/** /provider/presets 里的一个预置供应商。 */
export interface ProviderPreset {
  id: string
  label: string
  baseURL?: string
  api?: string
  apiKeyEnv?: string
  websiteUrl?: string
  configured?: boolean
  /** 路由在、凭据没值：仍算已配置，但下拉里不该禁选（选中就是去补密钥）。 */
  missingKey?: boolean
  custom?: boolean
  /**
   * 这家在目录里实际支持的协议分组（宿主按 (provider, api) 聚合）。
   * 路由级 api 是覆盖语义，只有按这份事实给选项才不会把多协议家的模型静默重指。
   */
  apiGroups?: Array<{ api: string; baseURL: string; models: number }>
  /** 该预设的 baseURL 是否需要额外查询配置（step_plan 类，host 按适配器求值）。 */
  queryConfigNeeded?: boolean
}

/** 「pi-ai 桥接」明细行：piAiBridgeRows 的产出，组件照着渲染。 */
export interface BridgeRow {
  key: string
  text: string
  value?: string
  title?: string
  bad?: boolean
  warn?: boolean
}

/** 卡片头部摘要 chip：窗口余量（label+text+percent）、钱包余额（只有 text）或组间分割线（sep）。
 *  tip 是可选的悬停详情（见 format.ts headlineChips 的错误分支）。 */
export interface HeadlineChip {
  sep?: boolean
  label?: string
  text?: string
  percent?: number | undefined
  reset?: string | undefined
  /**
   * 悬停详情原文。用户批注：「API key 有效…」这段详细报错改为鼠标 hover「查询失败」时出现，
   * 展开卡底部不再重复渲染——设置页 headlineChip 把它挂到 title 上；
   * 窗口/余额 chips 不产生 tip，模型面板的 hover 仍走 quotaTipOf。
   */
  tip?: string
}

/** createElement 里 input/select 的 onChange 事件对象：只读得到 target.value / target.checked。 */
export interface FieldEvent {
  target: { value: string; checked?: boolean }
}

/** 座位框架的 child-render 面：`renderSlot(name, owner, opts)`，渲染别的插件注册进我们声明的子 slot 的条目。 */
export type RenderSlotFn = (name: string, owner?: object, options?: { entryKey?: string; only?: string; fallback?: unknown }) => unknown

/** conversation.input.model 座位的注入面：会话 + 官方目录 store + 两个动作（见 directoryFace）。 */
export interface ModelSwitchSeatProps {
  sessionId: string
  sessions?: SessionsFace | undefined
  directory?: SnapshotStore
  load?: () => unknown
  select?: (selection: ModelSelection) => Promise<boolean>
  /**
   * 框架注入的 child-render 面（0.3 起）。座位组件只有声明过 children 才拿得到；
   * 官方座位用它渲染别家塞进模型菜单的条目（「智能体团队」开关就走这里）。
   */
  renderSlot?: RenderSlotFn | undefined
}

/** 推理等级面板里的一行：Default（effort 为 undefined）或目录声明的某个档位。 */
export interface EffortChoice {
  effort?: string
  label: string
}

/** 添加 provider 面板的注入面。 */
export interface AddProviderPanelProps {
  presets?: unknown
  /** 面板开合受控：父层持有状态（展开 provider 卡时要把这个面板关掉）。 */
  open?: boolean
  /** 面板开合上报：打开时父层把已展开的 provider 卡片全部收起（编辑面互斥）。 */
  onOpenChange?: (open: boolean) => void
  /** 添加/更新成功后回调（带结果文案，父层负责 toast——面板自身随即收起，装不下提示）。 */
  onAdded?: (message?: string) => void
  /** 全量模型详情索引（provider/id → 详情）：发现清单用来跨 provider 补能力/上下文展示。 */
  details?: Record<string, ModelDetail> | undefined | null
}

/** 座位注册表：inject(name, factory) + register(描述符, 组件)。 */
export interface SlotsService {
  inject: (name: string, factory: () => unknown) => unknown
  register: (descriptor: SlotDescriptor, component: unknown) => unknown
}

/** child slot 声明：kind/scope 与官方座位注册时的一致（见 ui-model-selection）。 */
export interface SlotChildDeclaration {
  kind?: 'single' | 'list' | 'keyed' | 'chain' | 'hoc'
  scope?: 'root' | 'session' | 'session-maybe'
  inline?: boolean
}

/** 座位描述符：两个座位用到的字段合集（inject 是「按会话产出注入面」的工厂）。 */
export interface SlotDescriptor {
  name: string
  id: string
  priority?: number
  order?: number
  label?: () => unknown
  children?: Record<string, SlotChildDeclaration>
  inject?: (sessionId: string) => unknown
}

/** 官方 ui-model-selection 的客户端服务：按会话给一个目录。 */
export interface ModelDirectory {
  store: SnapshotStore
  load: () => Promise<unknown>
  select: (selection: ModelSelection) => Promise<unknown>
}

export interface ModelDirectoriesService {
  directoryFor?: (sessionId: string) => ModelDirectory
}

/** /model 命令的一条可选项。 */
export interface CommandOption {
  id: string
  label: string
  detail: string
}

export interface CommandContribution {
  name: string
  label: () => string
  description: () => string
  /**
   * 官方契约**必填**：`CommandUiRuntime.candidates()` 对注册表里每一条贡献都直接调
   * `contribution.available(session)`，少了它就是 `TypeError: contribution.available is not a function`
   * —— 整批 `/` 候选（含 composer 的「＋」按钮）一起挂掉，不只是这一条。见上游 issue #7。
   * 实现必须**永远返回 boolean、永不抛**；签名容忍 null/undefined（合并版：取本地防御性超集）。
   */
  available: (session: { sessionId?: string } | null | undefined) => boolean
  ui: {
    kind: string
    options: () => Promise<CommandOption[]>
    onSelect: (option: CommandOption, session: { sessionId?: string } | null | undefined) => unknown
  }
}

export interface CommandUiService {
  register: (contribution: CommandContribution) => unknown
}

export interface LocaleService {
  register?: (namespace: string, dict: unknown) => void
  bind?: (namespace: string) => (key: string) => string
}

export interface StylesService {
  insert?: (css: string) => unknown
}

/** 客户端插件上下文：只声明我们 inject 到的那几样（其余走索引签名）。 */
export interface ClientContext {
  slots: SlotsService
  inject: (names: readonly string[], callback: (scope: ClientScope) => void) => void
  effect: (fn: () => unknown, label?: string) => void
  locale?: LocaleService
  styles?: StylesService
  sessions?: unknown
  [key: string]: unknown
}

/** inject 面里认得出的服务（谁 inject 谁才有）。 */
export interface ClientScope extends ClientContext {
  modelDirectories?: ModelDirectoriesService
  commandUi?: CommandUiService
}
