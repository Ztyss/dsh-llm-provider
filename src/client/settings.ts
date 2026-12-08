/**
 * 设置页 Provider 标签：CC Switch 式卡片 + 「添加供应商」面板 + 「pi-ai 桥接」二级标签。
 * 桥接明细行是纯函数（piAiBridgeRows），组件照着渲染——离线可测。
 */
import react from 'react'
import type { AnyRecord } from '../types.js'
import {
  apiCall,
  detailsOfProvider,
  detailKeyOf,
  dropPlanAccount,
  findById,
  getJson,
  loadModelCatalog,
  loadModelDetailMap,
  loadPlanStatus,
  loadProviderStatus,
  lookupDetail,
  lookupDetailAnySource,
  mergePlanAccount,
  onPlanChange,
  postJson,
  statusUnavailable,
  withKey,
  withKeys,
  catalogCandidatesOf,
  mappedCatalogProvider,
  pruneDeclaredDetails,
  hostCatalogOf,
  hostProtocolsOf,
} from './data.js'
import { balanceTotalOf, dotClass, formatContext, fuzzyMatch, headlineChips, linkTextOf, relativeTime, resetCountdownText, shortName, toneColor, worstPercent } from './format.js'
import { caretSvg, checkSvg } from './icons.js'
import { t, tf } from './i18n.js'
import { addModelRow, buildModelEditor, isMultiProtocolHost, modelListPayload, modelsNotInHostCatalog, patchModelRow, validateModelRows } from './model-editor.js'
import type { ModelEditorRow, ModelEditorState } from './model-editor.js'
import { PROVIDER_API_OPTIONS, apiChoiceOf, baseURLForApi, followCatalogPlan, isProviderEditDirty, providerApiLabel, providerEditForm, providerEditSaveOps, validateProviderEdit } from './provider-edit.js'
import type { ProviderEditForm } from './provider-edit.js'
import type { AddProviderPanelProps, BridgeRow, CatalogModel, DeclaredModel, FieldEvent, HeadlineChip, ModelDetail, ModelEditRow, PlanAccount, ProviderPreset } from './types.js'

/** 当前用的是哪一档 pi-ai，分三桶：官方（'dsh' / 'dsh-app'）vs 安全区自有（'safe-<版本>'）vs vendor。 */
function piAiSourceLabel(source: unknown): string {
  if (source === 'dsh' || source === 'dsh-app') return t('bridge.srcOfficial')
  // 安全区自有版（safe-<版本>）在版本行直接标「上游最新」——用户 09-22 批注：
  // 「用着上游最新」这件事归版本行说，开关右侧不再重复
  if (typeof source === 'string' && source.startsWith('safe-')) return t('bridge.srcLatest')
  return t('bridge.srcVendored')
}

function piAiSourceHint(source: unknown): string {
  if (source === 'dsh' || source === 'dsh-app') return t('bridge.hintOfficial')
  if (typeof source === 'string' && source.startsWith('safe-')) return t('bridge.hintSafe')
  return t('bridge.hintVendored')
}

/** 安全区里最新的已就位版本（数组是旧 → 新）；没有则 undefined。 */
function newestSafeVersion(piAi: AnyRecord): string | undefined {
  const versions = Array.isArray(piAi['safeVersions']) ? (piAi['safeVersions'] as unknown[]) : []
  for (let i = versions.length - 1; i >= 0; i -= 1) {
    const version = versions[i]
    if (typeof version === 'string' && version !== '') return version
  }
  return undefined
}

/**
 * 「pi-ai 桥接」标签页的明细行。纯函数，只返回数据，组件照着渲染——这样能离线测，
 * 也免得一堆拼字符串的逻辑埋在组件里。
 *
 * 只放**桥接事实**：版本 / 没体检 / 加载时被跳过的候选 / 未过检验的下载。开关态文字
 * （正在下载 / 重启生效 / 回退官方…）一句都不在这儿——那是 {@link piAiUpstreamText}
 * 在开关行右侧的专职，两处都写就会同一句出现两次（用户 09-22 报的坑）。
 * @param bridge - /provider/status 的 bridge 段（当前加载的那份）。
 * @param piAi - 同上的 piAi 段（未过检验的下载结论）。
 * @returns `[{ key, text, value?, title?, warn?, bad? }]`；value 是右侧的次要文字。
 */
export function piAiBridgeRows(bridge: unknown, piAi?: unknown): BridgeRow[] {
  var rows: BridgeRow[] = []
  if (bridge === undefined || bridge === null) return rows
  var bridgeRecord = bridge as AnyRecord
  if (bridgeRecord.active !== true) {
    rows.push({ key: 'err', text: String(bridgeRecord.error), bad: true })
    return rows
  }
  rows.push({
    key: 'pi',
    text: t('bridge.version'),
    value: tf('bridge.srcParen', { version: bridgeRecord.piAiVersion, source: piAiSourceLabel(bridgeRecord.source) }),
    title: piAiSourceHint(bridgeRecord.source),
  })
  // 体检没执行（bundle 的 import 需求解析不出）：这份 pi-ai 是靠「目录存在」放行的，没验证过
  if (bridgeRecord.probeUnverified === true) {
    rows.push({
      key: 'unverified',
      text: t('bridge.probeUnverified'),
      value: t('bridge.reason'),
      title: t('bridge.probeUnverifiedTip'),
      warn: true,
    })
  }
  // 体检没过的候选：为什么没用上更新的那版
  var rejected = Array.isArray(bridgeRecord.rejected) ? bridgeRecord.rejected : []
  for (var i = 0; i < rejected.length; i += 1) {
    var skipped = rejected[i] as AnyRecord
    rows.push({
      key: 'skip-' + i,
      text: tf('bridge.skip', { version: skipped.version }),
      value: t('bridge.reason'),
      title: String(skipped.error),
      warn: true,
    })
  }
  // 未过检验的最近一次下载（常驻，原因挂 title）。开关态文字（待重启 / 下载中 / 回退官方…）
  // 一律只在开关行右侧——明细行是桥接事实，不替开关说话。用户 09-22 批注的坑：同一句
  // 「本地已就位 0.87.0（上游 0.87.0），无需下载」曾在明细行与开关行各出现一次，
  // 而该说「重启生效」的时候偏偏不说。
  var piAiRecord: AnyRecord = piAi === undefined || piAi === null ? {} : (piAi as AnyRecord)
  var latestRejected = piAiRecord.latestRejected
  if (latestRejected !== undefined && latestRejected !== null) {
    var rej = latestRejected as AnyRecord
    rows.push({
      key: 'rejected',
      text: tf('bridge.stateRejected', { version: rej.version }),
      value: t('bridge.reason'),
      title: String(rej.error),
      warn: true,
    })
  }
  return rows
}

/**
 * 开关的勾态与忙碌态（纯函数）。
 *
 * enabled = 偏好是 'latest'（拨 ON）；downloading = 有一次下载正在进行
 * （/provider/status 的 piAi.download）。界面只认这两个事实，不自己推。
 */
export function piAiToggleState(piAi: unknown): { enabled: boolean; downloading: boolean } {
  var rec: AnyRecord = piAi === undefined || piAi === null ? {} : (piAi as AnyRecord)
  return {
    enabled: rec.preference === 'latest',
    downloading: rec.download !== undefined && rec.download !== null,
  }
}

/**
 * 开关右侧的状态文字（纯函数）：下载中 + 各终态，全部有明确文案（Q2-C/Q5）——
 * 拨了开关的用户回来要看得到结论，而不是一片安静。
 *
 * OFF 且未下载时返回 **undefined**（不渲染右侧文字）：那一态本来就是默认态，
 * 无需向用户复读「你在用 DSH 自带版本」——版本行已经写了（0.85.1（官方））。
 * OFF 且进程还在跑安全区版时返回「重启后回退官方」：文件确实还在用，不能标「未启用」。
 * @param piAi - /provider/status 的 piAi 段。
 * @param bridge - 同上的 bridge 段（判「已启用 x.y.z」用）。
 */
export function piAiUpstreamText(piAi: unknown, bridge?: unknown): string | undefined {
  var rec: AnyRecord = piAi === undefined || piAi === null ? {} : (piAi as AnyRecord)
  if (rec.download !== undefined && rec.download !== null) return t('bridge.stateDownloading')
  var safeNewest = newestSafeVersion(rec)
  if (rec.preference === 'latest') {
    if (rec.needsRestart === true && safeNewest !== undefined) {
      // 这一版是**本次检查真下载来的**（lastCheck.installed 正是它）→ 说「已更新」：
      // 重启后启动检查自动装上新版时，用户没手动下载过任何东西，「已下载」不是他看到的
      // 那件事（用户 09-22 批注）。文件早有、只是没在跑（原地启用）→ 仍是「已下载」。
      var checkRecord: AnyRecord = rec.lastCheck === undefined || rec.lastCheck === null ? {} : (rec.lastCheck as AnyRecord)
      return checkRecord.installed === safeNewest
        ? tf('bridge.stateUpdated', { version: safeNewest })
        : tf('bridge.statePending', { version: safeNewest })
    }
    if (rec.latestRejected !== undefined && rec.latestRejected !== null) {
      return tf('bridge.stateRejected', { version: (rec.latestRejected as AnyRecord).version })
    }
    // 已启用且当前跑的就是安全区那一版
    var bridgeRecord: AnyRecord = bridge === undefined || bridge === null ? {} : (bridge as AnyRecord)
    // 已启用态：右侧不显示——「0.87.0（上游最新）」版本行已经说了（用户 09-22 批注）
    if (bridgeRecord.active === true && typeof bridgeRecord.source === 'string' && bridgeRecord.source.startsWith('safe-')) {
      return undefined
    }
    var lastCheck = rec.lastCheck
    if (lastCheck !== undefined && lastCheck !== null && (lastCheck as AnyRecord).reason !== undefined) {
      return String((lastCheck as AnyRecord).reason ?? (lastCheck as AnyRecord).error)
    }
    // 拨过 ON 但本地没就绪副本、也没有进行态（典型：上次下载失败/卡死后重启）——
    // 这绝不能再显示「正在下载」（假的进行态），给一个可执行的下一步
    return t('bridge.stateMissing')
  }
  // 拨了 OFF：进程还在跑安全区版时该说「重启后回退」——那一态标「未启用」是假的
  // （版本行显示的就是它，文件也确实还在用）。已在跑官方版才是真的「已下载、没在用」。
  if (safeNewest !== undefined) {
    return rec.needsRestart === true
      ? tf('bridge.stateOffPending', { version: safeNewest })
      : tf('bridge.stateOffKept', { version: safeNewest })
  }
  return undefined
}

/**
 * 单个摘要 chip：「5h余量:90% 34min后重置」；余额类无标签只显示金额；sep 为组间分割线。
 * chip.tip 存在时挂到 title 上做原生 hover（用户批注：查询失败的详细报错 hover 才出现，
 * 不再平铺在展开卡底部）——与桥接页「短句 + 详情挂 title」同一套惯例。
 */
function headlineChip(chip: HeadlineChip, key: number) {
  if (chip.sep === true) {
    return react.createElement('span', { key: 'sep' + String(key), className: 'pv_chipSep' })
  }
  if (chip.label === undefined || chip.label === null) {
    // 余额类（API 按量）：无窗口标签，直接显示金额
    return react.createElement(
      'span',
      { key: String(key), className: 'pv_chipItem', title: chip.tip },
      react.createElement('span', { key: 't', style: { color: toneColor(chip.percent) } }, chip.text),
    )
  }
  var parts = [
    react.createElement('span', { key: 'l', className: 'pv_chipLabel' }, chip.label + ':'),
    react.createElement('span', { key: 't', style: { color: toneColor(chip.percent) } }, chip.text),
  ]
  if (chip.reset !== undefined && chip.reset !== '') {
    parts.push(react.createElement('span', { key: 'r', className: 'pv_chipReset' }, ' ◷ ' + resetCountdownText(chip.reset)))
  }
  return react.createElement('span', { key: String(key), className: 'pv_chipItem', title: chip.tip }, parts)
}

/**
 * 能力 id → 样式类 + 字典 key（模型行与详情卡共用一套）。
 *
 * 分开两件事是必须的：**样式类以 id 为键**（语言无关），显示名才走 t()。
 * 原来拿中文显示名当键，切到英文就一个类都匹配不上——徽章会丢掉配色。
 */
var CAP_KEYS: Record<string, { cls: string; label: string }> = {
  vision: { cls: 'pv_capVision', label: 'cap.vision' },
  reasoning: { cls: 'pv_capReason', label: 'cap.reasoning' },
  video: { cls: 'pv_capVideo', label: 'cap.video' },
}

/**
 * 一条详情里**已知为真**的能力 id（顺序：视觉、推理、视频），离线可测的纯函数。
 *
 * 返回 id 而不是显示名：id 是语言无关的内部标识，显示名在渲染时才 t() 出来。
 * 只认 `true`：`false` 是「明确不支持」，`undefined` 是「没查过」（自定义模型 id 在 pi-ai
 * 目录里查不到、route 也没声明模态时就是这样）。两者都不出徽章，但它们是两回事——
 * 详情卡里必须分开写，否则等于把「没查过」渲染成「没有视觉」。
 */
export function capabilityKeysOf(detail: ModelDetail | undefined): string[] {
  var keys: string[] = []
  if (detail === undefined || detail === null) return keys
  if (detail.vision === true) keys.push('vision')
  if (detail.reasoning === true) keys.push('reasoning')
  if (detail.video === true) keys.push('video')
  return keys
}

/** 一条详情的**显示用**能力徽章文案（顺序同 {@link capabilityKeysOf}）；语言由 t() 现取。 */
export function capabilityBadges(detail: ModelDetail | undefined): string[] {
  return capabilityKeysOf(detail).map(function (id) { return t(CAP_KEYS[id].label) })
}

/** 能力 id → 样式类；未知 id 不给类，不塞半条样式。 */
function capClassOf(id: string): string {
  return CAP_KEYS[id] === undefined ? '' : CAP_KEYS[id].cls
}

/** 能力字段有没有出处：三样全是 undefined 就是「未知」，界面得说明白。 */
export function capabilitiesKnown(detail: ModelDetail | undefined): boolean {
  if (detail === undefined || detail === null) return false
  return detail.vision !== undefined || detail.video !== undefined || detail.reasoning !== undefined
}

/**
 * 详情卡的「pi-ai 目录未收录」提示该不该出。
 *
 * 判据是**事实**（这个模型 id 在 pi-ai 目录里有没有），不是「哪一层最后写了这条详情」：
 * 宿主 `/provider/models` 的链路里，`mergeRouteModels` 先为「路由里有、目录里没有」的模型
 * 合成一条详情且**不标 source**（undefined），随后的 `withDeclaredModels` 见键已存在就跳过，
 * 不补 'declared' 标记。只认 `source === 'declared'` 的话：编辑保存后立刻 hover 有提示
 * （客户端乐观更新标了 declared），重进模型服务页提示就消失（用户 11-16 报的真实故障）。
 *
 * 收录与否按**全目录同 id** 判（用户 11-16 报的 zai-coding-cn-st 误报）：跟随目录的 custom
 * 路由（如 zai-coding-cn-st 跟 zai-coding-cn 同端点）模型明明在目录里，只是挂在另一家
 * provider 名下、本路由的合成详情不带 source——目录里任何一家有 `source === 'pi-ai'` 的
 * 同 id 条目就算已收录（与 resolveAddDefaults ①「跨供应商同名就是官方参数」同一先例）。
 *
 * 适配器自报（`source === 'adapter'`，合成 provider 那类）不算：能力是适配器口径，
 * 不是用户写的路由声明，不该说「来自这条路由的声明」。
 */
export function catalogUnlisted(
  detail: ModelDetail | undefined,
  detailsById: Record<string, ModelDetail> | undefined | null,
): boolean {
  if (detail === undefined || detail === null) return false
  if (detail.source === 'pi-ai' || detail.source === 'adapter') return false
  if (detailsById !== undefined && detailsById !== null) {
    for (var key in detailsById) {
      var entry = detailsById[key]
      if (entry === null || entry === undefined) continue
      if (entry.id === detail.id && entry.source === 'pi-ai') return false
    }
  }
  return true
}

/** 详情索引里取一条：键是 provider + id（见 data.ts 的 detailKeyOf，跨 provider 重名靠它分开）。 */
function detailOf(detailsById: Record<string, ModelDetail> | undefined | null, provider: string, modelId: string) {
  if (detailsById === undefined || detailsById === null) return undefined
  return detailsById[detailKeyOf(provider, modelId)]
}

/**
 * 自绘下拉视图（用户批注：原生 select 弹层是 OS 样式，与页面视觉不协调）。
 * 触发器与 pv_field 输入框同观感，弹层用页面 token（白底/圆角/投影/悬停灰底/选中品牌色）。
 * 开合状态由调用方持有（展开互斥、外点关闭、Escape 关闭都在调用方的 effect 里做）。
 */
function pvSelectView(config: {
  open: boolean
  value: string
  options: Array<{ value: string; label: string; title?: string }>
  onToggle: () => void
  onPick: (value: string) => void
}) {
  var currentLabel = config.value
  var currentTitle: string | undefined
  for (var i = 0; i < config.options.length; i += 1) {
    if (config.options[i].value === config.value) {
      currentLabel = config.options[i].label
      currentTitle = config.options[i].title
      break
    }
  }
  return react.createElement('div', { className: 'pv_sel' },
    react.createElement('button', {
      type: 'button',
      className: 'pv_selTrigger' + (config.open ? ' pv_selOpen' : ''),
      // 「默认（跟随模型）」这种选项名只是简称，语义要 hover 才看得到（用户 11-30 批注）
      ...(currentTitle === undefined ? {} : { title: currentTitle }),
      onClick: function () { config.onToggle() },
    },
      react.createElement('span', { className: 'pv_selValue' }, currentLabel),
      react.createElement('span', { className: 'pv_selChev' }, caretSvg(config.open)),
    ),
    config.open !== true ? null : react.createElement('div', { className: 'pv_selMenu' },
      config.options.map(function (option: { value: string; label: string; title?: string }) {
        var selected = option.value === config.value
        return react.createElement('div', {
          key: option.value === '' ? '__default' : option.value,
          className: 'pv_selOption' + (selected ? ' pv_selOptionOn' : ''),
          ...(option.title === undefined ? {} : { title: option.title }),
          onClick: function () { config.onPick(option.value) },
        },
          react.createElement('span', { className: 'pv_selOptLabel' }, option.label),
          // 选中项行尾一枚官方同款对勾：只有品牌色 + 加粗时，在一串 api 名跟前不够显眼
          // （用户 09-23 批注）；浅底见 .pv_selOptionOn
          selected ? react.createElement('span', { className: 'pv_selCheck' }, checkSvg()) : null,
        )
      }),
    ),
  )
}

/** 模型行：ID + 能力徽章（视觉/推理/视频）+ 上下文 / 最大输出标签，悬浮出 Cherry 式详情卡。 */
export function modelRow(model: CatalogModel, account: PlanAccount, detailsById: Record<string, ModelDetail> | undefined | null) {
  // issue #5：详情按 provider+id 查（同名模型不串家），查不到才退回裸 id
  var detail = lookupDetail(detailsById, account.id, model.id)
  var cw = detail !== undefined && detail.contextWindow !== undefined ? detail.contextWindow : model.contextWindow
  var ctx = formatContext(cw)
  var mt = detail !== undefined && detail.maxTokens !== undefined ? detail.maxTokens : undefined
  var max = formatContext(mt)
  var caps = capabilityKeysOf(detail).map(function (id) {
    return react.createElement('span', { key: id, className: 'pv_capMini ' + capClassOf(id) }, t(CAP_KEYS[id].label))
  })
  // 「声明」不再进能力列（用户批注：目录外模型保存后多出一枚不明所以的「声明」，看着像能力）。
  // 来源说明保留在悬浮详情卡（modelTip 的 cap.sourceDeclared 行），信息不丢。
  // 不放「名称」列：显示名是 ID 的注脚，详情卡悬浮里有，占着最宽的一列还把长 ID 挤成省略号；
  // 「最大输出」才是清单页缺的硬信息（与编辑器同款格式化，目录没给就留空）
  return react.createElement(
    'div',
    { className: 'pv_mRow', key: 'm-' + model.id },
    react.createElement('span', { className: 'pv_mId', title: model.id }, model.id),
    react.createElement('span', { className: 'pv_mCaps' }, caps),
    react.createElement('span', { className: 'pv_mCtx' }, ctx === undefined ? '' : ctx),
    react.createElement('span', { className: 'pv_mMax' }, max === undefined ? '' : max),
    modelTip(model, account, detail, detailsById),
  )
}

/** Cherry 式模型详情卡：服务商 / 模型 ID / 能力标记 / 上下文 / 最大输出 / 思维链。 */
export function modelTip(
  model: CatalogModel,
  account: PlanAccount,
  detail: ModelDetail | undefined,
  detailsById: Record<string, ModelDetail> | undefined | null,
) {
  var rows = [react.createElement('div', { className: 'pv_tipTitle', key: 't' }, model.name)]
  rows.push(tipLine(t('prov.provider'), shortName(account), 'p'))
  rows.push(tipLine(t('prov.modelId'), model.id, 'id'))
  var capIds = capabilityKeysOf(detail)
  if (capIds.length > 0) {
    // 能力行与其它行同构：左侧「能力」标签 + 右侧徽章（用户要求：标签列对齐）
    rows.push(react.createElement('div', { className: 'pv_tipRow', key: 'c' },
      react.createElement('span', { className: 'pv_tipLabel' }, t('prov.caps')),
      react.createElement('span', { className: 'pv_tipCaps' }, capIds.map(function (id) {
        return tipCap(t(CAP_KEYS[id].label), capClassOf(id))
      })),
    ))
  }
  // 能力没出处就明说：写「关闭」等于替用户断言它不支持，比留白更误导
  if (!capabilitiesKnown(detail)) {
    rows.push(react.createElement('div', { className: 'pv_tipDim', key: 'caps-unknown' }, t('cap.unknown')))
  }
  if (detail !== undefined) {
    // 窗口兜底到目录里的值——和模型行的算法一致：有出处的那份优先
    var cw = detail.contextWindow !== undefined ? detail.contextWindow : model.contextWindow
    if (cw !== undefined) rows.push(tipLine(t('cap.cw'), cw.toLocaleString('en-US'), 'cw'))
    if (detail.maxTokens !== undefined) rows.push(tipLine(t('cap.maxTokens'), detail.maxTokens.toLocaleString('en-US'), 'mt'))
    rows.push(tipLine(t('cap.chain'), detail.reasoning === undefined
      ? t('cap.unknownShort')
      : (detail.reasoning === true
        ? (Array.isArray(detail.thinkingLevels) && detail.thinkingLevels.length > 0 ? detail.thinkingLevels.join('、') : t('cap.auto'))
        : t('cap.off')), 'tk'))
  if (catalogUnlisted(detail, detailsById)) {
    rows.push(react.createElement('div', { className: 'pv_tipDim', key: 'src' }, t('cap.sourceDeclared')))
  }
  } else {
    rows.push(react.createElement('div', { className: 'pv_tipDim', key: 'dim' }, t('cap.noMeta')))
  }
  return react.createElement('div', { className: 'pv_tip' }, rows)
}

function tipLine(label: unknown, value: unknown, key: unknown) {
  return react.createElement(
    'div',
    { className: 'pv_tipRow', key: String(key) },
    react.createElement('span', { className: 'pv_tipLabel' }, label),
    react.createElement('span', null, String(value)),
  )
}

function tipCap(text: unknown, cls: string) {
  return react.createElement('span', { className: 'pv_cap ' + cls }, text)
}

/**
 * 逐模型清单编辑的一行：勾选框 + 模型 ID + 展开后的可改字段。
 *
 * 只暴露 `name` / `contextWindow` / `maxTokens` 三个可改字段：官方 schema 还认
 * `reasoningEfforts` / `compat`，但那两样的值是各家 wire 的拼写（写错会让**整条路由**解析失败），
 * 界面给不出可靠输入与提示，所以宁可**不写**（不写 = 沿用目录里那份）也不写错。
 * 输入模态只做只读回显，同理。
 * @param row - 编辑器里的一行。
 * @param routeId - 这行属于哪个 route。
 * @param editor - 该 route 的编辑器状态（改行时整份替换）。
 * @param update - 改状态的入口。
 * @param expanded - 行级展开表（key 是 routeId:modelId）。
 * @param toggleExpand - 切换某行的展开。
 */
function modelEditorRow(
  row: ModelEditorRow,
  routeId: string,
  editor: ModelEditorState,
  update: (routeId: string, next: ModelEditorState) => void,
  expanded: AnyRecord,
  toggleExpand: (key: string) => void,
) {
  var expandKey = routeId + ':' + row.id
  var isOpen = expanded[expandKey] === true
  var head = react.createElement(
    'div',
    { className: 'pv_edRow', key: 'head' },
    react.createElement('input', {
      type: 'checkbox',
      checked: row.served,
      onChange: function (ev: FieldEvent) {
        var next = (ev.target as unknown as { checked?: boolean }).checked === true
        update(routeId, { ...editor, rows: patchModelRow(editor.rows, row.id, { served: next }) })
      },
    }),
    react.createElement('span', { className: 'pv_edId', title: row.id }, row.id),
    row.source === 'declared' ? react.createElement('span', { className: 'pv_edTag' }, '自定义') : null,
    react.createElement(
      'button',
      {
        type: 'button',
        className: 'pv_edCaret',
        title: isOpen ? '收起参数' : '改参数',
        onClick: function () { toggleExpand(expandKey) },
      },
      isOpen ? '▾' : '▸',
    ),
  )
  var children: unknown[] = [head]
  if (isOpen) {
    children.push(
      react.createElement(
        'div',
        { className: 'pv_edFields', key: 'fields' },
        react.createElement(
          'label',
          { className: 'pv_edField' },
          '名称',
          react.createElement('input', {
            className: 'pv_field',
            value: row.name,
            onChange: function (ev: FieldEvent) {
              update(routeId, { ...editor, rows: patchModelRow(editor.rows, row.id, { name: ev.target.value }) })
            },
          }),
        ),
        react.createElement(
          'label',
          { className: 'pv_edField' },
          '上下文窗口',
          react.createElement('input', {
            className: 'pv_field',
            placeholder: '留空 = 用默认值',
            value: row.contextWindow,
            onChange: function (ev: FieldEvent) {
              update(routeId, { ...editor, rows: patchModelRow(editor.rows, row.id, { contextWindow: ev.target.value }) })
            },
          }),
        ),
        react.createElement(
          'label',
          { className: 'pv_edField' },
          '最大输出',
          react.createElement('input', {
            className: 'pv_field',
            placeholder: '留空 = 用默认值',
            value: row.maxTokens,
            onChange: function (ev: FieldEvent) {
              update(routeId, { ...editor, rows: patchModelRow(editor.rows, row.id, { maxTokens: ev.target.value }) })
            },
          }),
        ),
        react.createElement(
          'div',
          { className: 'pv_edField' },
          '输入模态',
          react.createElement(
            'span',
            { className: 'pv_hint' },
            row.input === undefined || row.input.length === 0 ? '未知（不写这个字段）' : row.input.join(' + '),
          ),
        ),
      ),
    )
  }
  return react.createElement(
    'div',
    { className: 'pv_edItem' + (row.served ? '' : ' pv_edItemOff'), key: 'ed-' + row.id },
    children,
  )
}

/**
 * 「添加供应商」下拉里一项的状态：已配置**且密钥在**才禁选。
 * 路由配好了但还没密钥（插件自带 config 就声明了 deepseek 这种）仍可选中——选中它就是走一遍
 * 表单把密钥存进去，否则用户既加不了新的、也补不了那一条缺的 key。
 */
export function presetPickState(preset: ProviderPreset): { disabled: boolean; tag: string | null } {
  if (preset.configured !== true) return { disabled: false, tag: null }
  if (preset.missingKey === true) return { disabled: false, tag: t('prov.presetMissingKey') }
  return { disabled: true, tag: t('prov.presetConfigured') }
}

/**
 * 保存供应商要发的 `settings/mutate` ops：**逐字段写**，不是整段覆盖。
 *
 * 原来这条发的是 `{op:'set', path:['providers', id], value:{api,baseURL,apiKeyEnv}}`，
 * 而宿主的 applyPathOp 对「路径正好到对象本身」的 set 是 `{...section, [id]: op.value}` ——
 * 也就是**整段替换**：对一个已有 route 点一次「确认添加」，手写的 models（逐模型
 * contextWindow / maxTokens / input / reasoningEfforts）、compat.thinkingFormat、retryPolicy
 * 会一起消失（issue #1 顺带报的写入路径坑，代价是静默的数据丢失）。
 *
 * 逐字段 set（路径带字段名）在 applyPathOp 里是 `{...child, [field]: value}`：只覆盖我们
 * 负责的那三个字段，其余原样保留。新建 route 时逐字段写同样成立（中间对象按需创建），
 * 所以不用分「新建 / 已存在」两条路径。
 *
 * 空值不发 op：没选协议（api 为空）时不该把已有的 api 抹成空串。
 * @param routeId - 目标 route id。
 * @param form - 表单里的三个字段。
 */
export function providerSaveOps(routeId: string, form: { api?: string; baseURL?: string; apiKeyEnv?: string }): unknown[] {
  var ops: unknown[] = []
  var fields: { field: string; value: string }[] = [
    { field: 'api', value: String(form.api ?? '') },
    { field: 'baseURL', value: String(form.baseURL ?? '').trim() },
    { field: 'apiKeyEnv', value: String(form.apiKeyEnv ?? '').trim() },
  ]
  for (var i = 0; i < fields.length; i += 1) {
    if (fields[i].value === '') continue
    ops.push({ op: 'set', path: ['providers', routeId, fields[i].field], value: fields[i].value })
  }
  return ops
}

/**
 * 这条 route 是不是已经配过了（决定「添加」还是「更新」的措辞与提示）。
 *
 * 依据是预设清单上的 configured 标记（宿主 `/provider/presets` 给的，与卡片上的
 * 「已配置 / 缺密钥」同源）——界面里不该另算一套「已存在」的判断。
 * @param presets - `/provider/presets` 的清单。
 * @param routeId - 要查的 route id。
 */
export function isRouteConfigured(presets: unknown, routeId: string): boolean {
  if (!Array.isArray(presets)) return false
  for (var i = 0; i < presets.length; i += 1) {
    var preset = presets[i] as AnyRecord
    if (preset !== null && typeof preset === 'object' && preset['id'] === routeId && preset['configured'] === true) return true
  }
  return false
}

/**
 * 删除前把一条 route 的配置导出成 YAML 文本（issue #3 的期望 4：删除要能留下原文）。
 *
 * 删除一次做两件事——清路由、清凭据——且都不可撤销；手写的 `models` / `compat` /
 * `retryPolicy` 会一起消失。给一份能直接贴回 `settings.yaml` 的原文是最低成本的补救。
 *
 * 密钥值**不导出**：浏览器端只拿得到掩码（宿主不下发真值），所以导出的是凭据名，
 * 让用户知道删除后该重填哪一条。
 * @param account - 卡片上的那条账户（含路由元信息）。
 */
export function routeYamlOf(account: PlanAccount): string {
  var lines = [t('yaml.header'), account.id + ':']
  if (typeof account.displayName === 'string' && account.displayName !== '') lines.push('  displayName: ' + account.displayName)
  if (typeof account.api === 'string' && account.api !== '') lines.push('  api: ' + account.api)
  if (typeof account.baseUrl === 'string' && account.baseUrl !== '') lines.push('  baseURL: ' + account.baseUrl)
  if (typeof account.apiKeyEnv === 'string' && account.apiKeyEnv !== '') {
    lines.push('  apiKeyEnv: ' + account.apiKeyEnv)
    lines.push(t('yaml.credNote'))
  }
  return lines.join('\n') + '\n'
}

/**
 * 「刷新余量 / 保存密钥」之后的结果判定：成功返回 undefined，失败给出原因。
 *
 * 宿主这两条路由一律回 200，成败看 body 的 ok；凭据没值时 ok=false，原因挂在 account.error
 * 上（"DEEPSEEK_API_KEY 没有值"）。只判 account 在不在会在没配 key 时弹一句"✓ 余量已刷新"，
 * 跟卡片上那句"未配置 key"直接打架。
 */
export function refreshFailure(result: unknown): string | undefined {
  var record = result === null || result === undefined ? {} : (result as AnyRecord)
  if (record.ok === true) return undefined
  var account = record.account
  if (account !== null && typeof account === 'object') {
    var reason = (account as AnyRecord).error
    if (reason !== undefined && reason !== null && String(reason) !== '') return String(reason)
  }
  if (record.error !== undefined && record.error !== null) return String(record.error)
  return t('err.unknown')
}

/**
 * 「刷新全部」的完成提示（用户 11-25 再批注：toast 写详细些，带家数与失败家数）。
 *
 * 统计口径：payload.accounts 里每一行算一家；error 非空 = 失败（原因仍由卡片告警 chip
 * 展示，提示条只报家数）。空/脏 payload 一律按 0 家，不抛。
 */
export function refreshAllSummary(payload: unknown): string {
  var record = payload !== null && typeof payload === 'object' ? (payload as AnyRecord) : {}
  var list = Array.isArray(record['accounts']) ? (record['accounts'] as unknown[]) : []
  var total = 0
  var failed = 0
  for (var i = 0; i < list.length; i += 1) {
    var account = list[i]
    if (account === null || typeof account !== 'object') continue
    total += 1
    var error = (account as AnyRecord)['error']
    if (error !== undefined && error !== null && String(error).trim() !== '') failed += 1
  }
  if (failed === 0) return t('toast.refreshAllDone')
  return tf('toast.refreshAllFailed', { count: String(total), failed: String(failed) })
}

/**
 * 添加 provider：选预设 → 填密钥/端点 → 测试 → 通过才能添加。
 * 测试走官方 llm/discoverModels 草稿探测（不落盘）；写入走官方同一套控制器
 * （settings/mutate 写 llm-pi-ai.providers 段 + credentials/set 存密钥），
 * 与官方 Models 页的存储完全同源。
 */
function AddProviderPanel(props: AddProviderPanelProps) {
  var presets: ProviderPreset[] = Array.isArray(props.presets) ? props.presets : []
  var detailsIndex = props.details !== undefined && props.details !== null ? props.details : null
  // 面板开合受控于父层（用户批注：展开已有 provider 卡时要把这个面板关掉）——
  // 开合只经 onOpenChange 上报，父层改 open 再传回来
  var open = props.open === true
  var setOpen = function (next: boolean) {
    if (typeof props.onOpenChange === 'function') props.onOpenChange(next)
  }
  var formState = react.useState({ presetId: '', routeId: '', key: '', baseURL: '', api: '', apiKeyEnv: '', websiteUrl: undefined })
  var form = formState[0]
  var setForm = formState[1]
  // 协议自绘下拉的开合（用户批注：原生弹层与页面视觉不协调）＋外点/Escape 关闭
  var apiOpenState = react.useState(false)
  var apiOpen = apiOpenState[0]
  var setApiOpen = apiOpenState[1]
  react.useEffect(
    function () {
      if (apiOpen !== true) return undefined
      function onDown(event: Event) {
        var target = event.target as AnyRecord | null
        if (target !== null && typeof target === 'object' && typeof target.closest === 'function' && target.closest('.pv_sel') !== null) return
        setApiOpen(false)
      }
      function onKey(event: Event) { if ((event as KeyboardEvent).key === 'Escape') setApiOpen(false) }
      document.addEventListener('pointerdown', onDown)
      document.addEventListener('keydown', onKey)
      return function () {
        document.removeEventListener('pointerdown', onDown)
        document.removeEventListener('keydown', onKey)
      }
    },
    [apiOpen],
  )
  // 「发现模型」成功时把发现的模型一并留下：自定义网关（目录外路由）在 settings/mutate 时
  // 必须带 models 清单，否则官方校验直接拒绝（"resolves no models"）
  var testState = react.useState({ phase: 'idle', message: '', models: [] as { id: string; name?: string; ctx?: number; max?: number; input?: string[] }[] })
  var test = testState[0]
  var setTest = testState[1]
  // 发现的模型的勾选态（id → 是否加入）；用户要求：发现模型后弹出清单供选择，不自动全加
  var queryCookieOpenState = react.useState(false)
  var queryCookieOpen = queryCookieOpenState[0]
  var setQueryCookieOpen = queryCookieOpenState[1]
  var queryCookieDraftState = react.useState('')
  var queryCookieDraft = queryCookieDraftState[0]
  var setQueryCookieDraft = queryCookieDraftState[1]
  var modelPickState = react.useState({} as AnyRecord)
  var modelPick = modelPickState[0]
  var setModelPick = modelPickState[1]
  var busyState = react.useState(false)
  var busy = busyState[0]
  var setBusy = busyState[1]
  var noteState = react.useState(null)
  var note = noteState[0]
  var setNote = noteState[1]
  var pickRef = react.useRef(null)
  var pickOpenState = react.useState(false)
  var pickOpen = pickOpenState[0]
  var setPickOpen = pickOpenState[1]
  var pickFilterState = react.useState('')
  var pickFilter = pickFilterState[0]
  var setPickFilter = pickFilterState[1]

  // 供应商下拉：点外部关闭
  react.useEffect(
    function () {
      if (pickOpen !== true) return undefined
      function onPointerDown(event: PointerEvent) {
        if (pickRef.current !== null && pickRef.current.contains(event.target) === false) {
          setPickOpen(false)
        }
      }
      document.addEventListener('pointerdown', onPointerDown)
      return function () {
        document.removeEventListener('pointerdown', onPointerDown)
      }
    },
    [pickOpen],
  )

  function patchForm(patch: AnyRecord) {
    setForm(function (prev: AnyRecord) {
      return withKeys(prev, patch)
    })
  }
  function pickPreset(id: string) {
    var preset = findById(presets, id)
    if (preset === undefined) return
    patchForm({
      // presetId 单独记「选中的是哪个预设」：customPicked 靠它判断。此前用 routeId 反查，
      // 用户一改自定义路由 ID，反查就落空，输入框立刻变回只读——字打到一半就被锁死
      presetId: preset.id,
      // 自定义网关（custom: true）的路由 ID 是「建议值」不是预填值：留空让用户输入，
      // 输入框里以 placeholder 展示建议（custom-gateway），一旦输入即覆盖（对齐密钥框行为）
      routeId: preset.custom === true ? '' : preset.id,
      // 形态归一成字符串：预设可能不带 baseURL / api（如只填了 label 的条目），
      // undefined 会让下游 `form.baseURL === ''` 判断失准、`.trim()` 直接抛
      baseURL: preset.baseURL ?? '',
      api: preset.api ?? '',
      apiKeyEnv: preset.apiKeyEnv ?? '',
      websiteUrl: preset.websiteUrl,
      key: '',
    })
    setTest({ phase: 'idle', message: '' })
    setNote(null)
  }
  function runTest() {
    // 路由 ID 留空时（自定义网关的建议值形态）不拦测试——探测的是端点+密钥，
    // provider 名只是请求里的标签，用预设建议值顶上即可
    var providerId = form.routeId.trim() !== '' ? form.routeId.trim() : (pickedPreset !== undefined ? pickedPreset.id : '')
    // 目录内供应商的端点由目录给（预设不再预填 baseURL = 跟随目录），所以这里只要
    // 路由 ID 与密钥；地址空着就交给宿主的目录默认端点（宿主 discovery.ts 对目录内
    // 路由直接从目录回答，压根不走 HTTP）。
    if (providerId === '' || form.key.trim() === '') {
      setTest({ phase: 'fail', message: t('prov.addManualHint') })
      return
    }
    setTest({ phase: 'run', message: t('prov.testing') })
    apiCall('llm/discoverModels', {
      settingsNs: 'llm-pi-ai',
      request: {
        provider: providerId,
        baseURL: form.baseURL.trim(),
        api: form.api,
        apiKey: form.key.trim(),
      },
    })
      .then(function (value) {
        var models = Array.isArray(value) ? value : (value !== null && typeof value === 'object' && Array.isArray(value.models) ? value.models : [])
        var names = []
        // 网关的 /models 一般只回 id；有的（openrouter 这类）会附带 contextWindow /
        // inputModalities——有就带上，发现清单能多显示一列是一列
        var discovered: { id: string; name?: string; ctx?: number; max?: number; input?: string[] }[] = []
        for (var i = 0; i < models.length; i += 1) {
          var m = models[i]
          var mid = typeof m === 'string' ? m : String((m && (m.id || m.name)) || '')
          if (mid === '') continue
          if (typeof m === 'string') {
            discovered.push({ id: mid })
          } else {
            var rec = m as AnyRecord
            var entry: { id: string; name?: string; ctx?: number; max?: number; input?: string[] } = { id: mid }
            if (rec['name'] !== undefined && rec['name'] !== null && String(rec['name']) !== '') entry.name = String(rec['name'])
            var ctxRaw = rec['contextWindow'] !== undefined ? rec['contextWindow'] : rec['context_length']
            if (typeof ctxRaw === 'number' && ctxRaw > 0) entry.ctx = ctxRaw
            var maxRaw = rec['maxTokens'] !== undefined ? rec['maxTokens'] : rec['max_output_tokens']
            if (typeof maxRaw === 'number' && maxRaw > 0) entry.max = maxRaw
            var input = rec['inputModalities'] !== undefined ? rec['inputModalities'] : rec['input']
            if (Array.isArray(input)) entry.input = input.filter(function (x: unknown) { return typeof x === 'string' })
            discovered.push(entry)
          }
          if (names.length < 3) names.push(typeof m === 'string' ? m : String((m && (m.name || m.id)) || '?'))
        }
        setTest({
          phase: 'ok',
          message: names.length === 0
            ? tf('prov.testOk', { count: models.length })
            : tf('prov.testOkNames', {
              count: models.length,
              names: models.length > 3
                ? tf('prov.testOkMore', { names: names.join('、') })
                : names.join('、'),
            }),
          models: discovered,
        })
        // 发现后默认全部勾选，由用户逐个取消（用户要求：弹出清单供选择，不自动全加）
        var initialPick: AnyRecord = {}
        for (var pi = 0; pi < discovered.length; pi += 1) initialPick[discovered[pi].id] = true
        setModelPick(initialPick)
      })
      .catch(function (cause) {
        setTest({ phase: 'fail', message: '✗ ' + String(cause && cause.message ? cause.message : cause), models: [] })
      })
  }
  /**
   * 保存供应商：**逐字段写**，不是整段覆盖。
   *
   * 原来这条发的是 `{op:'set', path:['providers', id], value:{api,baseURL,apiKeyEnv}}`，
   * 而宿主的 applyPathOp 对「路径到对象本身」的 set 是 `{...section, [id]: op.value}` ——
   * 也就是**整段替换**：对一个已有 route 点一次「确认添加」，手写的 models（逐模型
   * contextWindow/maxTokens/input/reasoningEfforts）、compat.thinkingFormat、retryPolicy
   * 会一起消失（issue #1 顺带报的写入路径坑，代价是静默的数据丢失）。
   *
   * 逐字段 set（路径带字段名）在 applyPathOp 里是 `{...child, [field]: value}`：只覆盖我们
   * 负责的那三个字段，其余原样保留。新建 route 时逐字段写同样成立（中间对象按需创建），
   * 所以这里不需要分「新建 / 已存在」两条路径。
   */
  /** 查询配置（Step Plan 控制台 cookie）：写 CONSOLE_COOKIE 凭据，成功后日志确认。 */
  function saveQueryCookieForm() {
    var ref = String(form.routeId ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '_') + '_CONSOLE_COOKIE'
    var value = String(queryCookieDraft ?? '').trim()
    if (ref === '' || ref.indexOf('_CONSOLE_COOKIE') === -1) {
      setTest({ phase: 'fail', message: '✗ 未找到 CONSOLE_COOKIE 凭据名（先选协议与 API 地址）' })
      return
    }
    if (value === '') {
      setTest({ phase: 'fail', message: t('prov.queryCookieEmpty') })
      return
    }
    apiCall('credentials/set', { ref: ref, value: value })
      .then(function () {
        setQueryCookieDraft('')
        setTest({ phase: 'ok', message: t('prov.queryCookieSaved') })
      })
      .catch(function (cause) {
        setTest({ phase: 'fail', message: tf('prov.queryCookieFailed', { reason: cause && cause.message ? cause.message : cause }) })
      })
  }

  function add() {
    var routeId = form.routeId.trim()
    if (routeId === '') {
      // 自定义网关的路由 ID 是建议值形态（留空待填），空着就添加会写出残缺路由
      setNote(t('prov.routeIdRequired'))
      return
    }
    // 只校验勾选的模型：未勾选的不会写进这条路由，拦它们是误伤（用户 12-08 报的 P0）。
    var pickedIds: string[] = []
    if (Array.isArray(test.models)) {
      for (var pickIndex = 0; pickIndex < test.models.length; pickIndex += 1) {
        var pickedMid = test.models[pickIndex].id
        if (pickedMid === '' || modelPick[pickedMid] === false) continue
        pickedIds.push(pickedMid)
      }
    }
    // 「跟随模型」能不能照原样落地，与宿主 resolveEntry 同构（followCatalogPlan）：
    // 目录全收录 → 原样放行；单协议家目录外 → 宿主 routeApi 兜底放行；多协议家 +
    // 目录外 → 按目录证据解析协议写入。校验目录用 hostCatalogOf()/hostProtocolsOf()
    // （宿主校验真正用的那份 pi-ai），不再用 detailsIndex 全量裸 id——那会把「别家
    // 目录里有」误当「这家能存」，也会被页面开着期间的过期快照误拦（用户 12-08 报：
    // 目录里明明有的模型被拦「目录外」）。
    var followPlan = followCatalogPlan(routeId, pickedIds, String(form.api ?? ''), hostCatalogOf(), hostProtocolsOf(), detailsIndex)
    if (followPlan.ok !== true) {
      setNote(tf('prov.apiRequiredForUnlisted', { ids: followPlan.conflict.join('、') }))
      return
    }
    var saveForm = form
    if (followPlan.resolvedApi !== undefined) {
      // 跟随模型落不了地（多协议家 + 目录外模型）：按目录证据选定协议并显式写入。
      // 端点跟随协议的目录分组补全（与协议下拉 onPick 的联动一致）；这趟写入的模型
      // 全是目录外或同协议的，路由里没有目录内模型被这个显式协议覆盖。
      saveForm = { ...form, api: followPlan.resolvedApi }
      var followBase = String(form.baseURL ?? '').trim() === ''
        ? followPlan.resolvedBaseURL || baseURLForApi(pickedPreset, followPlan.resolvedApi)
        : ''
      if (followBase !== '') saveForm.baseURL = followBase
      setNote(tf('prov.followResolved', { api: providerApiLabel(followPlan.resolvedApi) }) + (followBase !== '' ? t('prov.followResolvedBase') : ''))
    }
    setBusy(true)
    if (followPlan.resolvedApi === undefined) setNote(null)
    var existed = isRouteConfigured(presets, routeId)
    var ops = providerSaveOps(routeId, saveForm)
    // 目录外的自定义网关必须带 models 清单（官方校验：catalog 不描述这条路由时，
    // models 必须列在配置里，否则 "resolves no models" 整体拒绝——StepFun 就是它）。
    // 「发现模型」成功后弹出的清单里，只把用户勾选的写进去。
    // 发现到的元数据（上下文/最大输出/模态）必须一并落盘（用户批注：发现报 1024K、
    // 落盘变 256K——条目只写 {id,name} 时上下文被路由默认值 262144 兜底掩盖）。
    // 字段名与逐模型编辑器写盘一致。已存在的路由不动它的 models（避免覆盖手写清单）。
    if (existed !== true && Array.isArray(test.models) && test.models.length > 0) {
      var chosen = test.models.filter(function (m: { id: string; name?: string; ctx?: number; max?: number; input?: string[] }) {
        return modelPick[m.id] !== false
      })
      if (chosen.length === 0) {
        setBusy(false)
        setNote(t('prov.pickSomeModels'))
        return
      }
      ops = ops.concat([{
        op: 'set',
        path: ['providers', routeId, 'models'],
        value: chosen.map(function (m: { id: string; name?: string; ctx?: number; max?: number; input?: string[] }) {
          var entry: { id: string; name?: string; contextWindow?: number; maxTokens?: number; input?: string[] } = { id: m.id }
          if (m.name !== undefined) entry.name = m.name
          if (typeof m.ctx === 'number' && m.ctx > 0) entry.contextWindow = m.ctx
          if (typeof m.max === 'number' && m.max > 0) entry.maxTokens = m.max
          if (Array.isArray(m.input) && m.input.length > 0) entry.input = m.input
          return entry
        }),
      }])
    }
    apiCall('settings/mutate', { ns: 'llm-pi-ai', ops: ops })
      .then(function () {
        return apiCall('credentials/set', { ref: form.apiKeyEnv.trim(), value: form.key.trim() })
      })
      .then(function () {
        // 添加/更新成功：面板立即自动收起（用户批注）。成功文案改走父层 toast
        // （面板都没了，自己的提示行没处站）；表单与发现勾选态一并复位，
        // 下次打开是干净的面板。
        setTest({ phase: 'idle', message: '' })
        setForm({ presetId: '', routeId: '', key: '', baseURL: '', api: '', apiKeyEnv: '', websiteUrl: undefined })
        setModelPick({})
        setOpen(false)
        if (typeof props.onAdded === 'function') {
          props.onAdded(existed ? tf('prov.updated', { id: routeId }) : tf('prov.added', { id: routeId }))
        }
      })
      .catch(function (cause) {
        setNote(tf('prov.addFailed', { reason: cause && cause.message ? cause.message : cause }))
      })
      .then(function () {
        setBusy(false)
      })
  }

  if (!open) {
    return react.createElement(
      'button',
      {
        type: 'button',
        className: 'pv_addBtn',
        onClick: function () { setOpen(true) },
      },
      t('addProvider'),
    )
  }

  // 供应商可过滤下拉：fuzzyMatch 复用模型过滤那套（缩写/错拼都行）
  var pickedPreset = findById(presets, form.presetId !== '' ? form.presetId : form.routeId)
  var pickedLabel = pickedPreset === undefined ? form.routeId : pickedPreset.label
  var customPicked = pickedPreset !== undefined && pickedPreset.custom === true
  // 自定义网关的建议值：路由 ID 用预设 id（custom-gateway），清空路由后凭据名回落到预设建议值
  var suggestedId = pickedPreset !== undefined && customPicked ? pickedPreset.id : ''
  var suggestedEnv = pickedPreset !== undefined && customPicked ? pickedPreset.apiKeyEnv : ''
  // 没选供应商时，下面四项一概不可填（用户 09-23 批注：现状是密钥和 API 地址还能打字）
  var fieldEditable = pickedPreset !== undefined
  // 不可填的字段渲染成 span 而不是 input(readOnly)：宿主那圈黄色 focus 环只在可聚焦元素上
  // 出现，span 压根聚焦不了，点击就是「无法编辑」（用户 09-23 批注）——比压 outline 根治，
  // 宿主规则特异性更高，outline:0 未必压得住。
  function roField(text: string) {
    return react.createElement('span', { className: 'pv_field pv_ro pv_fitCell' }, text)
  }
  var pickItems = []
  for (var pk = 0; pk < presets.length; pk += 1) {
    ;(function (preset) {
      if (pickFilter.trim() !== '' && fuzzyMatch(pickFilter, preset.label + ' ' + preset.id) !== true) return
      var pick = presetPickState(preset)
      pickItems.push(
        react.createElement(
          'button',
          {
            key: preset.id,
            type: 'button',
            className: 'pv_pickItem',
            disabled: pick.disabled,
            onClick: function () {
              pickPreset(preset.id)
              setPickOpen(false)
            },
          },
          preset.label,
          pick.tag === null
            ? null
            : react.createElement('span', { className: 'plan_tag', style: { marginLeft: '6px' } }, pick.tag),
        ),
      )
    })(presets[pk])
  }
  if (pickItems.length === 0) {
    pickItems.push(react.createElement('div', { className: 'pv_pickEmpty', key: 'empty' }, t('prov.noMatch')))
  }

  return react.createElement(
    'div',
    { className: 'pv_pc' },
    react.createElement('div', { className: 'pv_pcBody', style: { borderTop: '0', paddingTop: '10px', gap: '6px' } },
      react.createElement(
        'div',
        { className: 'pv_line pv_row' },
        react.createElement('span', null, t('prov.provider')),
        react.createElement(
          'span',
          { className: 'pv_pick', ref: pickRef },
          react.createElement(
            'button',
            {
              type: 'button',
              className: 'pv_field pv_pickBtn' + (pickOpen ? ' pv_pickOpen' : ''),
              onClick: function () {
                setPickOpen(!pickOpen)
                setPickFilter('')
              },
            },
            react.createElement('span', null, pickedLabel === '' ? t('prov.selectPlaceholder') : pickedLabel),
            // 箭头与协议下拉同一只官方 caretSvg（用户 09-23 批注：供应商下拉框的箭头应与
            // 协议下拉框一致）。此前是 ▸/▾ 文本字形，两个下拉长得不一样。
            react.createElement('span', { className: 'pv_selChev' }, caretSvg(pickOpen)),
          ),
          pickOpen === false
            ? null
            : react.createElement(
                'div',
                { className: 'pv_pickMenu' },
                react.createElement('input', {
                  className: 'pv_mFilter',
                  style: { width: '100%' },
                  type: 'text',
                  placeholder: t('prov.filter'),
                  value: pickFilter,
                  autoFocus: true,
                  onChange: function (event: FieldEvent) { setPickFilter(event.target.value) },
                }),
                react.createElement('div', { className: 'pv_pickList' }, pickItems),
              ),
        ),
      ),
      react.createElement(
        'div',
        { className: 'pv_line pv_row' },
        react.createElement('span', null, t('prov.routeId')),
        customPicked !== true
          ? roField(form.routeId)
          : react.createElement('input', {
              className: 'pv_field pv_key pv_fitCell',
              value: form.routeId,
              // 自定义网关：路由 ID 是建议值（placeholder 展示），一旦输入即覆盖；
              // 清空则凭据名回落到预设建议值（CUSTOM_GATEWAY_API_KEY），不产生 _API_KEY 这种残缺名
              placeholder: suggestedId,
              title: t('prov.routeIdHintCustom'),
              onChange: function (event: FieldEvent) {
                var next = event.target.value
                if (next.trim() === '') {
                  // 清空 = 回到建议状态：凭据名也回落到预设建议值
                  patchForm({ routeId: '', apiKeyEnv: suggestedEnv })
                  return
                }
                patchForm({ routeId: next, apiKeyEnv: next.toUpperCase().replace(/[^A-Z0-9]/g, '_') + '_API_KEY' })
              },
            }),
        // 尾部两个槽（按钮槽 / 链接槽）：本行没有按钮和链接，留空占位，
        // 保证与密钥 / 地址 / 协议四行的尾部等宽（用户 11-26 批注：四框要同宽）
        react.createElement('span', { className: 'pv_rowSlot', key: 'slotBtn' }),
        react.createElement('span', { className: 'pv_rowSlot', key: 'slotLink' }),
      ),
      react.createElement(
        'div',
        { className: 'pv_line pv_row' },
        react.createElement('span', null, t('prov.apiKey')),
        fieldEditable !== true
          ? roField('')
          : react.createElement('input', {
              className: 'pv_field pv_key pv_fitCell',
              type: 'password',
              // 不放 sk-… 占位：自定义网关的密钥格式不一定是 sk 开头，别误导（用户要求）
              value: form.key,
              onChange: function (event: FieldEvent) { patchForm({ key: event.target.value }) },
            }),
        // 按钮槽：「发现模型」右对齐放进 80px 槽里，槽宽与其它行一致
        react.createElement('span', { className: 'pv_rowSlot', key: 'slotBtn' },
          react.createElement('button', {
            type: 'button',
            className: 'pv_action',
            style: { marginLeft: '0' },
            // 没选供应商或密钥还空着就置灰（用户 09-23 批注 1：两个都填了才可点）。
            // 不再要求 API 地址：目录内供应商的端点由目录给（预设不预填 = 跟随目录），
            // 地址空着是正常态，别让「默认（跟随目录）」这种配置从一开始就点不下去。
            disabled: fieldEditable !== true || String(form.key ?? '').trim() === '' || test.phase === 'run',
            onClick: runTest,
          }, test.phase === 'run' ? t('prov.discovering') : t('prov.discover')),
        ),
        // 链接槽：「获取密钥」右对齐（没官网链接时槽仍在，只是空着）
        react.createElement('span', { className: 'pv_rowSlot', key: 'slotLink' },
          form.websiteUrl === undefined
            ? null
            : react.createElement('a', { className: 'pv_pcLink', href: form.websiteUrl, target: '_blank', rel: 'noreferrer' }, t('prov.keyLink')),
        ),
      ),
      react.createElement(
        'div',
        { className: 'pv_line pv_row' },
        react.createElement('span', null, t('prov.apiBase')),
        // 单协议家（协议只读）→ 地址由目录决定：只读显示实际端点，框线与协议同款
        //（用户 11-26 批注：别用「默认」占位，也别让用户以为能自填）。
        // 多协议 / 目录外仍可手填（选协议会联动填端点）。
        (function () {
          if (fieldEditable !== true) return roField(form.baseURL)
          var addrChoice = apiChoiceOf(pickedPreset)
          if (addrChoice.mode === 'readonly') {
            var shownBase = form.baseURL !== ''
              ? form.baseURL
              : baseURLForApi(pickedPreset, addrChoice.apis.length === 1 ? addrChoice.apis[0] : '')
            return react.createElement(
              'span',
              {
                className: 'pv_field pv_ro pv_urlRo',
                title: shownBase === '' ? undefined : shownBase,
              },
              shownBase === '' ? t('prov.followCatalog') : shownBase,
            )
          }
          return react.createElement('input', {
            className: 'pv_field pv_key pv_fitCell',
            value: form.baseURL,
            placeholder: t('edit.baseUrlPlaceholder'),
            onChange: function (event: FieldEvent) { patchForm({ baseURL: event.target.value }) },
          })
        })(),
        // 按钮槽：「查询配置」右对齐，槽宽与密钥行一致（两按钮因此永远同列）
        react.createElement('span', { className: 'pv_rowSlot', key: 'slotBtn' },
          react.createElement('button', {
            type: 'button',
            className: 'pv_action',
            style: { marginLeft: '0' },
            // 与「发现模型」同款：密钥或 API 地址任一为空就置灰（用户 09-23 批注 1：两者都填才可点）
            disabled: String(form.key ?? '').trim() === '' || String(form.baseURL ?? '').trim() === '',
            title: t('prov.queryConfigTip'),
            onClick: function () {
              var pickedPreset = presets.find(function (p: ProviderPreset) { return p.id === form.presetId })
              if (pickedPreset === undefined || pickedPreset.queryConfigNeeded !== true) {
                setTest({ phase: 'ok', message: t('prov.noQueryConfigNeeded') })
                return
              }
              setQueryCookieOpen(true)
            },
          }, t('prov.queryConfig')),
        ),
        // 链接槽：地址行没有官网链接，留空占位（与密钥行同宽，值列才会四行同宽）
        react.createElement('span', { className: 'pv_rowSlot', key: 'slotLink' }),
      ),
      react.createElement(
        'div',
        { className: 'pv_line pv_row' },
        react.createElement('span', null, t('prov.protocol')),
        // 协议按「这家在目录里实际支持的协议」给选项（与宿主 supportedProtocols 求交）：
        // 路由级 api 是覆盖语义（宿主 catalog.ts:918），给全局表会让用户把多协议家静默重指成一种。
        (function () {
          var choice = apiChoiceOf(pickedPreset)
          // 单协议家：直接显示那一种协议——「默认（跟随目录）」在这里是误导项（只有一种可选，
          // 目录里既然只有它，写不写 api 解析结果相同，而写死只会丢掉目录 provider 复用）。
          // 数据未就绪（老宿主没带 apiGroups）时才退回「默认」并挂 title 说明。
          if (choice.mode === 'readonly') {
            // 还没选供应商：协议无从谈，空格子就行——别显示「默认（跟随模型）」，
            // 那会让人以为协议已经定了（用户 11-26 报的就是它）。
            if (pickedPreset === undefined) return roField('')
            var readonlyText = choice.apis.length === 1 ? providerApiLabel(choice.apis[0]) : t('prov.followCatalog')
            return choice.pending === true
              ? react.createElement(
                  'span',
                  { className: 'pv_field pv_ro pv_fitCell', title: t('prov.protocolPending') },
                  readonlyText,
                )
              : roField(readonlyText)
          }
          var options: Array<{ value: string; label: string; title?: string }> = []
          if (choice.allowDefault === true) {
            options.push({ value: '', label: t('prov.followCatalog'), title: t('prov.followCatalogTip') })
          }
          for (var optionIndex = 0; optionIndex < choice.apis.length; optionIndex += 1) {
            var optionApi = choice.apis[optionIndex]
            options.push({ value: optionApi, label: providerApiLabel(optionApi) })
          }
          return pvSelectView({
            open: apiOpen,
            value: form.api,
            options,
            onToggle: function () { setApiOpen(!apiOpen) },
            onPick: function (value: string) {
              setApiOpen(false)
              // 协议和地址对应变化（用户 11-25 决定）：选协议填该协议的目录端点，
              // 选默认清空（空 = 不写 baseURL = 跟随目录）。
              patchForm({ api: value, baseURL: baseURLForApi(pickedPreset, value) })
            },
          })
        })(),
        // 协议行同样带两个空槽：与密钥 / 地址 / 路由 ID 四行尾宽一致 → 值列同宽
        react.createElement('span', { className: 'pv_rowSlot', key: 'slotBtn' }),
        react.createElement('span', { className: 'pv_rowSlot', key: 'slotLink' }),
      ),
      react.createElement(
        'div',
        // 发现模型 / 查询配置 已各自挪到 API 密钥 / API 地址行旁（用户 09-23 批注），
        // 底部只剩「添加到列表」（左对齐）与「取消」（靠右）
        { className: 'pv_actRow' },
        react.createElement('button', {
          type: 'button',
          className: 'pv_action',
          style: { marginLeft: '0' },
          disabled: busy || test.phase !== 'ok',
          title: test.phase === 'ok' ? '' : t('prov.needTestFirst'),
          onClick: add,
        }, busy ? t('prov.adding') : t('prov.addToList')),
        react.createElement('button', {
          type: 'button',
          className: 'pv_action',
          style: { marginLeft: 'auto' },
          onClick: function () {
            // 取消 = 清空本次编辑并收起卡片（用户 09-23 批注 3）：此前只收起不清空，
            // 旧输入会留到下次打开（只有切换供应商才会被 pickPreset 覆盖）。
            // 回到与初始 useState 一致的空表单，弹层/草稿一并归零
            setOpen(false)
            setForm({ presetId: '', routeId: '', key: '', baseURL: '', api: '', apiKeyEnv: '', websiteUrl: undefined })
            setModelPick({})
            setQueryCookieOpen(false)
            setQueryCookieDraft('')
            setPickOpen(false)
            setApiOpen(false)
            setTest({ phase: 'idle', message: '' })
            setNote(null)
          },
        }, t('prov.cancel')),
      ),
      queryCookieOpen
        ? react.createElement(
            'div',
            { className: 'pv_line pv_row' },
            react.createElement('span', null, t('prov.queryCookieLabel')),
            react.createElement('input', {
              className: 'pv_field pv_key',
              type: 'text',
              value: queryCookieDraft,
              placeholder: t('prov.queryCookiePlaceholder'),
              onChange: function (event: FieldEvent) { setQueryCookieDraft(event.target.value) },
            }),
            react.createElement('button', { type: 'button', className: 'pv_action', onClick: saveQueryCookieForm }, t('prov.save')),
          )
        : null,
      test.message === ''
        ? null
        : react.createElement('div', { className: 'plan_note' + (test.phase === 'fail' ? ' plan_badText' : '') }, test.message),
      // 发现模型后弹出可勾选清单（用户要求）：默认全勾，不想要的取消勾选，
      // 「添加到列表」只写勾选中的。排版与逐模型编辑器同一套表格（勾选 | 模型 ID |
      // 能力 | 上下文 | 最大输出）；能力/上下文优先用网关 /models 自带的元数据，没有就
      // 跨 provider 查 pi-ai 目录同名模型（官方参数），再没有就显示「—」（用户要求）
      test.phase === 'ok' && test.models.length > 0
        ? (function () {
            var allPicked = test.models.every(function (m: { id: string }) { return modelPick[m.id] !== false })
            function pickAll(picked: boolean) {
              var next: AnyRecord = {}
              for (var pi = 0; pi < test.models.length; pi += 1) next[test.models[pi].id] = picked
              setModelPick(next)
            }
            var rows = test.models.map(function (m: { id: string; name?: string; ctx?: number; max?: number; input?: string[] }) {
              // 元数据：网关自报优先，其次跨 provider 查 pi-ai 目录同名模型（只认 source==='pi-ai'）
              var detail = lookupDetailAnySource(detailsIndex, m.id)
              var vision = m.input !== undefined ? m.input.indexOf('image') !== -1 : (detail !== undefined && detail.vision === true)
              var video = m.input !== undefined ? m.input.indexOf('video') !== -1 : (detail !== undefined && detail.video === true)
              var reasoning = detail !== undefined && detail.reasoning === true
              var ctxText = m.ctx !== undefined ? formatContext(m.ctx) : (detail !== undefined && detail.source === 'pi-ai' ? formatContext(detail.contextWindow) : undefined)
              var maxText = m.max !== undefined ? formatContext(m.max) : (detail !== undefined && detail.source === 'pi-ai' ? formatContext(detail.maxTokens) : undefined)
              var caps: unknown[] = []
              if (vision === true) caps.push(react.createElement('span', { key: 'v', className: 'pv_capMini pv_capVision' }, '视觉'))
              if (video === true) caps.push(react.createElement('span', { key: 'd', className: 'pv_capMini pv_capVideo' }, '视频'))
              if (reasoning === true) caps.push(react.createElement('span', { key: 'r', className: 'pv_capMini pv_capReason' }, '推理'))
              return react.createElement(
                'div',
                { className: 'pv_meRow', key: m.id },
                react.createElement('input', {
                  type: 'checkbox',
                  className: 'pv_meCheck',
                  checked: modelPick[m.id] !== false,
                  onChange: function () {
                    setModelPick(function (prev: AnyRecord) { return withKeys(prev, { [m.id]: modelPick[m.id] === false }) })
                  },
                }),
                react.createElement(
                  'span',
                  { className: 'pv_mId', title: m.name !== undefined && m.name !== m.id ? m.name : m.id },
                  m.id,
                  m.name !== undefined && m.name !== '' && m.name !== m.id
                    ? react.createElement('span', { className: 'pv_modelPickName' }, m.name)
                    : null,
                ),
                react.createElement('span', { className: 'pv_mCaps' }, caps.length > 0 ? caps : [react.createElement('span', { key: 'none', className: 'pv_pickNone' }, '—')]),
                react.createElement('span', { className: 'pv_mCtx' }, ctxText !== undefined ? ctxText : '—'),
                react.createElement('span', { className: 'pv_mMax' }, maxText !== undefined ? maxText : '—'),
              )
            })
            return react.createElement(
              'div',
              { className: 'pv_modelPick' },
              react.createElement(
                'div',
                { className: 'pv_meHeadRow' },
                react.createElement('span', null,
                  react.createElement('input', {
                    type: 'checkbox',
                    className: 'pv_meCheck',
                    checked: allPicked,
                    title: allPicked ? '全不选' : '全选',
                    onChange: function () { pickAll(allPicked !== true) },
                  }),
                ),
                react.createElement('span', { style: { fontFamily: 'inherit' } }, t('prov.modelId')),
                react.createElement('span', null, t('prov.caps')),
                react.createElement('span', null, t('prov.ctx')),
                react.createElement('span', null, t('cap.maxTokens')),
              ),
              rows,
            )
          })()
        : null,
      !note ? null : react.createElement('div', { className: 'plan_note' }, note),
    ),
  )
}

/**
 * 逐模型编辑器的一行：列序固定（勾选 | 模型 ID | 能力 | 上下文 | 最大输出 | 移除），
 * 与表头共用同一套网格列宽，逐列严格对齐。不设名称列——模型 ID 本身就是唯一标识，
 * 单行省略号截断（title 兜底）。所有行都只读展示（目录条目与自定义条目同款外观，
 * 自定义条目要改参数就 ✕ 掉重新添加）——清单只做新增与移除。
 *
 * 勾选语义（回归草稿制）：勾选 / 取消只改草稿，点「保存」一次性写入 settings.yaml；
 * ✕ 只出现在「添加模型」加进来的行上（本会话新加的 + 路由声明里已有的条目），
 * 目录候选行没有 ✕——不想要就不勾。
 */
function modelEditRow(
  row: ModelEditRow,
  _patch: (id: string, next: AnyRecord) => void,
  remove: (id: string) => void,
  onToggle: (row: ModelEditRow, checked: boolean) => void,
  busy: boolean,
  expanded: boolean,
  onToggleExpand: (id: string) => void,
) {
  var known = row.known === true
  var editable = row.inPiAi !== true
  // 能力列：统一只读徽章（与显示清单同款）。推理标记：目录条目来自元数据，
  // 自定义条目来自添加表单的勾选（保存时写进声明条目的 reasoning: true）。
  var caps = [
    row.vision === true ? react.createElement('span', { key: 'v', className: 'pv_capMini pv_capVision', title: known ? '目录元数据：支持图片输入' : '添加时勾选：支持图片输入' }, '视觉') : null,
    row.video === true ? react.createElement('span', { key: 'd', className: 'pv_capMini pv_capVideo', title: known ? '目录元数据：支持视频输入' : '添加时勾选：支持视频输入' }, '视频') : null,
    (row.knownReasoning === true || row.reasoning === true) ? react.createElement('span', { key: 'r', className: 'pv_capMini pv_capReason', title: known ? '目录元数据：支持思维链' : '添加时勾选：支持思维链（声明条目写 reasoning: true）' }, '推理') : null,
  ]
  return react.createElement(
    'div',
    { className: 'pv_meRow' + (row.enabled ? '' : ' pv_meRowOff'), key: row.id },
    react.createElement('input', {
      type: 'checkbox',
      className: 'pv_meCheck',
      checked: row.enabled,
      disabled: busy,
      title: '勾选 / 取消只改草稿，点「保存」后写入 settings.yaml',
      onChange: function (event: FieldEvent) { onToggle(row, event.target.checked === true) },
    }),
    react.createElement(
      'span',
      { className: 'pv_meIdBox' },
      // 目录外条目（自定义 provider 的模型 / 手写模型）的 ID 可点击进入行内编辑（虚线
      // 下划线标示，不带图标——用户要求）；pi-ai 目录收录的参数以上游目录为准，ID 不可点
      react.createElement(
        'span',
        {
          className: 'pv_mId' + (editable ? ' pv_mIdEdit' : '') + (expanded ? ' pv_mIdOpen' : ''),
          title: editable ? '点击编辑这条模型的显示名 / 上下文 / 最大输出 / 能力' : row.id,
          onClick: editable ? function () { onToggleExpand(row.id) } : undefined,
        },
        row.id,
      ),
      // 宿主内置 pi-ai 目录里没有这个 id：候选上直接标出来（用户 11-26 批注），
      // 免得勾选保存后才发现被官方校验拒
      row.hostMissing === true
        ? react.createElement(
            'span',
            {
              key: 'hostMissing',
              className: 'pv_capMini pv_hostMiss',
              title: t('prov.hostNotListedTip'),
            },
            t('prov.hostNotListed'),
          )
        : null,
    ),
    react.createElement('span', { className: 'pv_mCaps' }, caps),
    // 上下文 / 最大输出统一只读展示：目录条目显示元数据值，自定义条目显示添加/行内编辑后的值
    // （行内编辑过的行显示草稿值，否则改了参数单元格数字不动，看着像没生效）
    react.createElement('span', { className: 'pv_mCtx', title: '上下文窗口' }, known && row.edited !== true ? (formatContext(row.knownContextWindow) ?? '') : (formatContext(parsePositiveInt(row.contextWindow)) ?? '')),
    react.createElement('span', { className: 'pv_mMax', title: '最大输出' }, known && row.edited !== true ? (formatContext(row.knownMaxTokens) ?? '') : (formatContext(parsePositiveInt(row.maxTokens)) ?? '')),
    // ✕ 只给「pi-ai 目录之外」的行：known 只说明"有元数据可显示"，元数据可能是 declared
    // （settings 声明兜底）或 adapter（网关自报）——这些目录外条目同样必须有 ✕（用户要求：
    // 手写进 settings.yaml 的自定义 id 目录没收录，也必须能删）。pi-ai 目录收录的（inPiAi）
    // 不配 ✕——不想要取消勾选即可。
    row.inPiAi !== true
      ? react.createElement('button', {
          type: 'button',
          className: 'pv_iconBtn',
          disabled: busy,
          title: '把这条自定义模型从清单里删掉（点「保存」后生效）',
          onClick: function () { remove(row.id) },
        }, '✕')
      : null,
  )
}

/**
 * 「添加模型」表单留空时的默认值，三级优先（用户批注定的策略）：
 *   ① 精确匹配：pi-ai 目录（source==='pi-ai'，全量元数据不分 provider）里有同 id 条目 →
 *      用它的官方 contextWindow / maxTokens（跨供应商同名模型就是官方参数）；
 *   ② 没有精确匹配：按目录已知模型的「最小档」填——保守，宁可窗口偏小也别虚报导致上游拒绝；
 *   ③ 连已知模型都没有：回退保守常数 131072 / 8192。
 * ①② 都只认 source==='pi-ai' 的目录值：declared（settings 声明兜底）/ adapter（网关自报，
 * 比如 opencode 给 deepseek-v4.1-flash 报 203K）不是官方参数，不能当默认值——用户报过
 * 「自动填的 203K 不对，应该是 1M」，根因就是适配器自报值混进了默认值链。
 * 导出供离线测试钉住（精确匹配 / 最小档 / 常数回退 / 非法值忽略）。
 */
export function resolveAddDefaults(
  rows: readonly ModelEditRow[],
  modelId: string,
  details: Record<string, ModelDetail> | undefined | null,
): { ctx: string; max: string } {
  // ① 精确匹配：pi-ai 目录（source==='pi-ai'，不分 provider）里同 id 的条目 → 官方参数。
  //    多条同名时取各维度的最小值，保守且确定。
  var exactCtx: number | undefined = undefined
  var exactMax: number | undefined = undefined
  if (details !== null && details !== undefined && modelId !== '') {
    var ctxs: number[] = []
    var maxs: number[] = []
    for (var dk in details) {
      var d = details[dk]
      if (d === null || d === undefined || d.id !== modelId) continue
      if (d.source !== 'pi-ai') continue
      if (typeof d.contextWindow === 'number' && d.contextWindow > 0) ctxs.push(d.contextWindow)
      if (typeof d.maxTokens === 'number' && d.maxTokens > 0) maxs.push(d.maxTokens)
    }
    if (ctxs.length > 0) exactCtx = Math.min.apply(null, ctxs)
    if (maxs.length > 0) exactMax = Math.min.apply(null, maxs)
  }
  // ② 目录已知模型（source==='pi-ai'）里的最小档：虚报大窗口会让超长输入打到上游才被拒，
  //    最小档是最不误导的默认。declared/adapter 行的手填/自报值不进这个池子。
  var tierCtx: number | undefined = undefined
  var tierMax: number | undefined = undefined
  for (var i = 0; i < rows.length; i += 1) {
    var r = rows[i]
    if (r.inPiAi !== true) continue
    if (typeof r.knownContextWindow === 'number' && r.knownContextWindow > 0 && (tierCtx === undefined || r.knownContextWindow < tierCtx)) tierCtx = r.knownContextWindow
    if (typeof r.knownMaxTokens === 'number' && r.knownMaxTokens > 0 && (tierMax === undefined || r.knownMaxTokens < tierMax)) tierMax = r.knownMaxTokens
  }
  var ctx = exactCtx !== undefined ? exactCtx : tierCtx !== undefined ? tierCtx : 131072
  var max = exactMax !== undefined ? exactMax : tierMax !== undefined ? tierMax : 8192
  return { ctx: String(ctx), max: String(max) }
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === null) return undefined
  var trimmed = String(raw).trim()
  if (trimmed === '') return undefined
  var num = Number(trimmed)
  if (!isFinite(num) || Math.floor(num) !== num || num <= 0) return undefined
  return num
}

/** 编辑器初始行：当前生效的目录模型 + 目录里该 provider 的全部模型 + 路由声明过的模型。 */
/** 导出供离线测试钉住初始勾选语义（跟随目录勾目录快照 / 自定义清单只勾声明条目）。 */
/**
 * 思考档位（用户批注：编辑器/添加表单要能自定义档位，不用手写 yaml）。
 *
 * 官方 resolver（dsh-llm-pi-ai 的 THINKING_LEVELS）定义了 7 个**规范档位**，声明键只能从这里选；
 * 协议差异由「线值」吸收——线值 = 该档实际发给网关的字符串（pi-ai 数据里绝大多数是恒等映射，
 * 例外如 off→"none"、min→low 这类重命名；README 明文支持 max: ultra）。声明 reasoningEfforts
 * dict 时官方校验四条：键 ⊆ 规范档位；值 = 非空线值字符串或 null（null 仅 off 合法 = 不发送参数）；
 * 至少一个非 off 档；空对象拒绝。下面的解析/预填/序列化照这四条来。
 */
export var EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/** 目录外模型没有任何线索可循时的兜底阶梯（OpenAI 兼容最通用；用户称「全局档位」）。 */
export var DEFAULT_EFFORT_LADDER = ['low', 'medium', 'high']

/**
 * 内置家族档位表（用户批注：多收集模型系标准，内置判断）——从 pi-ai 全目录 1000+ 模型的
 * thinkingLevelMap 按模型系聚合取众数（2026-09 快照）：deepseek/glm/zai = low/high/max、
 * claude = xhigh/max、grok = low/medium/high/xhigh、qwen = low/medium/xhigh、gpt/o 系 = 低中高(+xhigh)、
 * gemini = low/medium/high。匹配 = 模型 id 小写前缀；都不命中回 DEFAULT_EFFORT_LADDER。
 */
export var EFFORT_FAMILY_LADDERS: Array<[string, string[]]> = [
  ['deepseek', ['low', 'high', 'max']],
  ['glm', ['low', 'high', 'max']],
  ['zai', ['low', 'high', 'max']],
  ['kimi', ['low', 'high', 'max']],
  ['claude', ['xhigh', 'max']],
  ['grok', ['low', 'medium', 'high', 'xhigh']],
  ['qwen', ['low', 'medium', 'xhigh']],
  ['gemini', ['low', 'medium', 'high']],
  ['gpt', ['low', 'medium', 'high', 'xhigh']],
  ['o1', ['low', 'medium', 'high']],
  ['o3', ['low', 'medium', 'high']],
  ['o4', ['low', 'medium', 'high']],
]

/**
 * 读声明原文里的 reasoningEfforts 为草稿（规范档 → 线值；off 的 '' = 不发送参数）。
 * 未知键不进草稿（保存时从声明原文原样带回）；`false` / 非对象 / 空对象都算「没声明」。
 */
export function effortsDraftOf(entry: DeclaredModel | undefined): Record<string, string> | undefined {
  if (entry === undefined || entry === null) return undefined
  var raw = entry['reasoningEfforts']
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  var out: Record<string, string> = {}
  var has = false
  for (var level in raw as AnyRecord) {
    if (EFFORT_LEVELS.indexOf(level) === -1) continue
    var wire = (raw as AnyRecord)[level]
    if (typeof wire === 'string' && wire !== '') { out[level] = wire; has = true }
    else if (wire === null && level === 'off') { out[level] = ''; has = true }
  }
  return has ? out : undefined
}

/**
 * 档位预填（用户选型：兄弟模型优先）——声明原文 > 同 provider 目录/适配器兄弟模型的
 * 众数档位表 > 内置家族档位表（按模型 id 前缀）> 默认 low/medium/high。
 * off 恒预填「不发送参数」（resolver 认可的关思考语义）。
 */
export function prefillEffortsOf(
  entry: DeclaredModel | undefined,
  details: Record<string, ModelDetail> | undefined | null,
  providerId: string,
  modelId?: string,
): Record<string, string> {
  var fromEntry = effortsDraftOf(entry)
  if (fromEntry !== undefined) return fromEntry
  var counts: Record<string, { count: number; levels: string[] }> = {}
  var own = detailsOfProvider(details, providerId)
  for (var i = 0; i < own.length; i += 1) {
    var detail = own[i]
    // 兄弟只认目录/适配器元数据：declared 是别的声明条目，不是网关真实词表
    if (detail.source === 'declared') continue
    var levels = detail.thinkingLevels
    if (!Array.isArray(levels) || levels.length === 0) continue
    var ordered = levels.slice().sort(function (a: string, b: string) { return EFFORT_LEVELS.indexOf(a) - EFFORT_LEVELS.indexOf(b) })
    var sig = ordered.join(',')
    counts[sig] = counts[sig] || { count: 0, levels: ordered }
    counts[sig].count += 1
  }
  var best: string[] | undefined
  var bestCount = 0
  for (var sig2 in counts) {
    if (counts[sig2].count > bestCount) { bestCount = counts[sig2].count; best = counts[sig2].levels }
  }
  if (best === undefined && modelId !== undefined) {
    var lowered = modelId.toLowerCase()
    for (var f = 0; f < EFFORT_FAMILY_LADDERS.length; f += 1) {
      if (lowered.indexOf(EFFORT_FAMILY_LADDERS[f][0]) === 0) { best = EFFORT_FAMILY_LADDERS[f][1]; break }
    }
  }
  var ladder = best !== undefined ? best : DEFAULT_EFFORT_LADDER
  var out: Record<string, string> = {}
  for (var j = 0; j < ladder.length; j += 1) {
    var level = ladder[j]
    if (EFFORT_LEVELS.indexOf(level) === -1) continue
    out[level] = level === 'off' ? '' : level
  }
  return out
}

/**
 * 草稿 + 声明原文（未知键原样带回）→ 官方 resolver 认的 reasoningEfforts dict。
 * 校验失败返回 error 文案（与官方四条一致：键规范、非 off 线值必填、≥1 非 off 档）。
 */
export function effortsToDeclared(
  draft: Record<string, string>,
  declared: DeclaredModel | undefined,
): { value: AnyRecord; error: string | undefined } {
  var out: AnyRecord = {}
  var raw = declared === undefined || declared === null ? undefined : declared['reasoningEfforts']
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    for (var k in raw as AnyRecord) {
      if (EFFORT_LEVELS.indexOf(k) === -1) out[k] = (raw as AnyRecord)[k]
    }
  }
  var nonOff = false
  for (var i = 0; i < EFFORT_LEVELS.length; i += 1) {
    var level = EFFORT_LEVELS[i]
    var wire = draft[level]
    if (wire === undefined) continue
    if (level === 'off' && wire === '') { out[level] = null; continue }
    if (typeof wire !== 'string' || wire.trim() === '') {
      return { value: out, error: '档位「' + level + '」的线值不能为空（只有 off 留空才表示不发送参数）' }
    }
    out[level] = wire.trim()
    if (level !== 'off') nonOff = true
  }
  if (!nonOff) return { value: out, error: '至少要提供一个思考档位（off 只表示「关闭思考」，不能单独作为档位表）' }
  return { value: out, error: undefined }
}

/**
 * custom 路由的目录候选行 → 自包含声明条目（2026-11-18 zai-coding-cn-wc 裸 id 事故）。
 *
 * 「目录收录只写裸 {id}」的前提是官方 resolver 能按 (provider,id) 查到 pi-ai 目录——官方
 * 路由成立；custom 路由（如 zai-coding-cn-wc，目录里只有 zai-coding-cn）查不到，裸 id 被
 * 物化成无参数非推理模型：清单无推理徽标、详情卡「能力未知」、选择器思考档位不可用。
 * 这里把行上带出的目录元数据物化成完整声明：name/窗口/输出/input；reasoning=true 时档位表
 * 用目录 thinkingLevelMap 的非 null 档（off:null + 各档 level:level，与手写 glm-5.3-flash
 * 声明同构），目录没给档位再退兄弟众数/家族表（prefillEffortsOf）。
 */
function materializeCatalogRow(
  row: ModelEditRow,
  ctx: { details: Record<string, ModelDetail> | undefined | null; providerId: string },
  fail: (message: string) => void,
): DeclaredModel | undefined {
  var entry: DeclaredModel = { id: row.id }
  var name = typeof row.name === 'string' ? row.name.trim() : ''
  if (name !== '' && name !== row.id) entry.name = name
  if (typeof row.knownContextWindow === 'number' && Number.isInteger(row.knownContextWindow) && row.knownContextWindow > 0) entry.contextWindow = row.knownContextWindow
  if (typeof row.knownMaxTokens === 'number' && Number.isInteger(row.knownMaxTokens) && row.knownMaxTokens > 0) entry.maxTokens = row.knownMaxTokens
  // video 不写：官方校验的 input 模态只有 text/image（与自定义分支同一条约束）
  var input = ['text']
  if (row.vision === true) input.push('image')
  entry.input = input
  if (row.knownReasoning === true) {
    entry.reasoning = true
    var draft: Record<string, string> | undefined = undefined
    if (Array.isArray(row.catalogLevels)) {
      var ladder: Record<string, string> = { off: '' }
      for (var i = 0; i < row.catalogLevels.length; i += 1) {
        var level = row.catalogLevels[i]
        if (level !== 'off' && EFFORT_LEVELS.indexOf(level) !== -1) ladder[level] = level
      }
      if (Object.keys(ladder).length > 1) draft = ladder
    }
    if (draft === undefined) draft = prefillEffortsOf(row.declared, ctx.details, ctx.providerId, row.id)
    var effortOut = effortsToDeclared(draft, undefined)
    if (effortOut.error !== undefined) { fail('「' + row.id + '」' + effortOut.error); return undefined }
    entry.reasoningEfforts = effortOut.value
  }
  return entry
}

/**
 * 给定行列表 → settings 的 models 数组（模块级纯函数，供组件与单测共用）。
 *
 * 清单做「新增 / 移除 / 行内编辑」：
 *   声明过的条目 —— 以声明原文为底；行内编辑过的参数（显示名/上下文/最大输出/能力）
 *     覆盖回条目，其余手写字段（reasoningEfforts / compat）原样保留；
 *   目录收录的条目 —— 只写 {id}（参数以上游目录为准）；
 *   自定义条目（目录里没有）—— 上下文 / 最大输出必填，能力开关写进 input 模态。
 *
 * @param ctx   组件上下文：元数据索引（预填用）与 provider 路由 id。
 * @param fail  校验失败时的报错出口（组件里是 setError）；返回 undefined 表示放弃保存。
 */
export function payloadFromRows(
  list: ModelEditRow[],
  ctx: { details: Record<string, ModelDetail> | undefined | null; providerId: string },
  fail: (message: string) => void,
): DeclaredModel[] | undefined {
  var failExit = function (message: string): undefined { fail(message); return undefined }
  var out: DeclaredModel[] = []
  for (var i = 0; i < list.length; i += 1) {
    var row = list[i]
    if (row.enabled !== true) continue
    if (row.declared !== undefined) {
      var declared: DeclaredModel = { ...row.declared, id: row.id }
      // 存量自愈：旧版本在 custom 路由落盘的裸 id（只有 id 键）重存时物化全套——
      // 「目录收录只写 {id}」对 custom 路由是坏的（见 materializeCatalogRow 批注）；
      // 官方路由不动，手写过任何参数的声明也不动（尊重手写）。
      if (row.catalogOwn !== true && row.inPiAi === true && Object.keys(row.declared).every(function (k) { return k === 'id' })) {
        var healed = materializeCatalogRow(row, ctx, fail)
        if (healed === undefined) return undefined
        out.push(healed)
        continue
      }
      if (row.edited === true) {
        // 行内编辑过的参数覆盖回声明条目。留空的字段保留声明原值；填了但不是正整数要拦。
        var name = typeof row.name === 'string' ? row.name.trim() : ''
        if (name !== '' && name !== row.id) declared.name = name
        var ctxRaw = row.contextWindow.trim()
        if (ctxRaw !== '') {
          var ctxVal = parsePositiveInt(ctxRaw)
          if (ctxVal === undefined) return failExit('「' + row.id + '」的上下文窗口要填正整数')
          declared.contextWindow = ctxVal
        }
        var maxRaw = row.maxTokens.trim()
        if (maxRaw !== '') {
          var maxVal = parsePositiveInt(maxRaw)
          if (maxVal === undefined) return failExit('「' + row.id + '」的最大输出要填正整数')
          declared.maxTokens = maxVal
        }
        var modalities = Array.isArray(declared.input) ? declared.input.filter(function (x) { return x !== 'image' && x !== 'video' }) : ['text']
        if (modalities.indexOf('text') === -1) modalities.unshift('text')
        if (row.vision === true && modalities.indexOf('image') === -1) modalities.push('image')
        if (row.vision !== true) modalities = modalities.filter(function (x) { return x !== 'image' })
        if (row.video === true && modalities.indexOf('video') === -1) modalities.push('video')
        if (row.video !== true) modalities = modalities.filter(function (x) { return x !== 'video' })
        declared.input = modalities
        if (row.reasoning !== undefined) {
          declared.reasoning = row.reasoning === true
          if (row.reasoning === true) {
            // 显式档位表是目录外思考模型真正生效的开关：官方 resolver 对省略 reasoningEfforts
            // 的目录外条目按非推理物化（base 为空）。草稿/声明都没有就按预填现算一份——
            // pi-ai 目录收录的行除外（参数以上游为准，保持省略）。
            var effortDraft = row.effortsDraft !== undefined ? row.effortsDraft : effortsDraftOf(row.declared)
            if (effortDraft === undefined && row.inPiAi !== true) {
              effortDraft = prefillEffortsOf(row.declared, ctx.details, ctx.providerId, row.id)
            }
            if (effortDraft !== undefined) {
              var effortOut = effortsToDeclared(effortDraft, row.declared)
              if (effortOut.error !== undefined) return failExit('「' + row.id + '」' + effortOut.error)
              declared.reasoningEfforts = effortOut.value
            }
          } else {
            // 取消推理必须显式写 false：声明里残留的档位表会让官方 resolver 继续按思考模型物化
            declared.reasoningEfforts = false
          }
        }
      }
      // 裸「reasoning: true」修复（用户报：step-5-preview 档位「看着配置了」，保存后模型
      // 选择器仍报 model-unavailable）：目录外声明条目 reasoning 开着却没有 reasoningEfforts
      // 时，官方 resolver 按非推理物化，选择器一选档位就被 dsh-llm 拒（UNSUPPORTED_REASONING_
      // EFFORT）。面板预填的档位只是展示（草稿未动 = edited 不置位），旧逻辑整段原样透传，
      // 坏状态原样落盘——所以这里不管 edited 与否统一补齐：草稿 > 声明原文 > 预填，与面板
      // 所见一致。pi-ai 目录收录的行不动（参数以上游为准）；显式 false（非推理声明）也不动。
      if (declared.reasoning === true && declared.reasoningEfforts === undefined && row.inPiAi !== true) {
        var repairDraft = row.effortsDraft !== undefined ? row.effortsDraft : effortsDraftOf(row.declared)
        if (repairDraft === undefined) repairDraft = prefillEffortsOf(row.declared, ctx.details, ctx.providerId, row.id)
        var repairOut = effortsToDeclared(repairDraft, row.declared)
        if (repairOut.error !== undefined) return failExit('「' + row.id + '」' + repairOut.error)
        declared.reasoningEfforts = repairOut.value
      }
      out.push(declared)
      continue
    }
    if (row.known === true) {
      // 裸 {id} 的合法性判据 catalogOwn：provider 自己在目录里有这条（官方 resolver 按
      // (provider,id) 查得到）。custom 路由的候选行（baseURL 映射到别家目录）物化全套，
      // 否则裸 id 被物化成无参数非推理模型（zai-coding-cn-wc 事故）；adapter/declared
      // 兜底详情的行（known 但非目录元数据）维持原样裸 {id}。
      if (row.catalogOwn === true || row.inPiAi !== true) { out.push({ id: row.id }); continue }
      var materialized = materializeCatalogRow(row, ctx, fail)
      if (materialized === undefined) return undefined
      out.push(materialized)
      continue
    }
    var ctxText = row.contextWindow.trim()
    if (ctxText === '') return failExit('自定义模型「' + row.id + '」要填上下文窗口')
    var ctxNum = Number(ctxText)
    if (!isFinite(ctxNum) || Math.floor(ctxNum) !== ctxNum || ctxNum <= 0) return failExit('「' + row.id + '」的上下文窗口要填正整数')
    var max = row.maxTokens.trim()
    if (max === '') return failExit('自定义模型「' + row.id + '」要填最大输出')
    var maxNum = Number(max)
    if (!isFinite(maxNum) || Math.floor(maxNum) !== maxNum || maxNum <= 0) return failExit('「' + row.id + '」的最大输出要填正整数')
    var input = ['text']
    if (row.vision === true) input.push('image')
    // video 不写：官方校验的 input 模态只有 text/image（写 video 整单被拒）
    // 键序按 settings.yaml 惯例：id、name、contextWindow、maxTokens、input
    var entry: DeclaredModel = { id: row.id }
    // 表单里填了显示名（且不等于 ID）才写 name，避免冗余字段进 settings.yaml
    if (typeof row.name === 'string' && row.name !== '' && row.name !== row.id) entry.name = row.name
    entry.contextWindow = ctxNum
    entry.maxTokens = maxNum
    entry.input = input
    if (row.reasoning === true) {
      entry.reasoning = true
      // 自定义条目（目录外）：保存时物化预填档位表（声明原文/兄弟/家族/全局），
      // 让官方 resolver 真正按思考模型物化——添加表单不设档位，这里兜底（用户批注）
      var customDraft = row.effortsDraft !== undefined
        ? row.effortsDraft
        : prefillEffortsOf(undefined, ctx.details, ctx.providerId, row.id)
      var customEffort = effortsToDeclared(customDraft, undefined)
      if (customEffort.error !== undefined) return failExit('「' + row.id + '」' + customEffort.error)
      entry.reasoningEfforts = customEffort.value
    }
    out.push(entry)
  }
  if (out.length === 0) return failExit('至少要勾选一个模型（全部不勾的清单无法保存）')
  return out
}

export function buildEditRows(
  account: PlanAccount,
  catalog: CatalogModel[],
  details: Record<string, ModelDetail> | undefined | null,
  hostCatalog?: Record<string, string[]> | undefined,
  hostProtocols?: Record<string, string[]> | undefined,
): ModelEditRow[] {
  var declared = Array.isArray(account.models) ? account.models : []
  var followingCatalog = declared.length === 0
  var hostIds = hostCatalog !== undefined && hostCatalog !== null ? hostCatalog[account.id] : undefined
  // 只有多协议家才会「目录外模型确定不了协议」：单协议家宿主用唯一协议兜底，自定义模型能存。
  // 所以「DSH 未收录」只在多协议家标（用户 11-30 批注）。
  var multiProtocolHost = isMultiProtocolHost(account.id, hostProtocols)
  var rows: ModelEditRow[] = []
  var seen: AnyRecord = {}
  function add(id: string, name: string, detail: ModelDetail | undefined, entry: DeclaredModel | undefined, inCatalog: boolean) {
    if (id === '' || seen[id] === true) return
    seen[id] = true
    var declaredInput: string[] = entry !== undefined && Array.isArray(entry.input) ? entry.input : []
    rows.push({
      id: id,
      name: name,
      // 多协议家 + 宿主目录里查不到这个 id：标「DSH 未收录」（保存会被官方校验拒）
      hostMissing: multiProtocolHost && Array.isArray(hostIds) && hostIds.indexOf(id) === -1,
      // 勾选 = 当前真正生效的模型：
      //   声明过的条目（第一来源）恒勾；
      //   配了 models（自定义清单）→ 其余行只勾声明过的；
      //   没配 models（跟随目录）→ 只有「目录快照」里的在生效——pi-ai 跟随的是目录，
      //   不是元数据库里的全量历史模型。所以目录行全勾，元数据补进来的候选行**不勾**：
      //   此前把候选也全勾，编辑器报「当前已添加17个」而卡片头是「模型 (3)」，对不上
      //   （深度求索官方路由，用户报的就是它；最早那版「一个都不勾」的修正仍然保留）。
      enabled: entry !== undefined ? true : followingCatalog ? inCatalog : declared.some(function (item) { return item.id === id }),
      contextWindow: entry !== undefined && entry.contextWindow !== undefined ? String(entry.contextWindow) : '',
      maxTokens: entry !== undefined && entry.maxTokens !== undefined ? String(entry.maxTokens) : '',
      vision: detail !== undefined ? detail.vision === true : declaredInput.indexOf('image') !== -1,
      video: detail !== undefined ? detail.video === true : declaredInput.indexOf('video') !== -1,
      known: detail !== undefined,
      // 目录收录与否只认详情来源：declared（settings 声明兜底）/ adapter（适配器自报，如网关
      // 上报的新 id）都不算「pi-ai 目录里有」——目录外的行必须给 ✕（用户要求）
      inPiAi: detail !== undefined && detail.source === 'pi-ai',
      knownContextWindow: detail === undefined ? undefined : detail.contextWindow,
      knownMaxTokens: detail === undefined ? undefined : detail.maxTokens,
      knownReasoning: detail !== undefined && detail.reasoning === true,
      // 裸 {id} 的合法性判据：provider 自己（而非 baseURL 映射到的别家）在目录里有这条
      catalogOwn: detail !== undefined && detail.provider === account.id && detail.source === 'pi-ai',
      catalogLevels: detail !== undefined && detail.source === 'pi-ai' && Array.isArray(detail.thinkingLevels) ? detail.thinkingLevels : undefined,
      // 声明条目里的 reasoning 要回填（用户批注：勾了推理保存后徽标消失）——
      // 行重建时不带它，勾选态和徽标就会跟着目录/适配器元数据走，声明等于白写
      reasoning: entry !== undefined && entry.reasoning !== undefined ? entry.reasoning === true : undefined,
      originVision: detail !== undefined ? detail.vision === true : declaredInput.indexOf('image') !== -1,
      originVideo: detail !== undefined ? detail.video === true : declaredInput.indexOf('video') !== -1,
      declared: entry,
      // 思考档位草稿：声明里有 reasoningEfforts 就解析出来（面板勾选态/线值回显），
      // 没有就 undefined——面板打开时按「兄弟模型优先」预填展示，动过才写进草稿
      effortsDraft: effortsDraftOf(entry),
    })
  }
  // 1. 声明过的（含别名 id）优先占位；2. 当前生效目录；3. 目录里该 provider 的全量候选
  //    第 3 步在 custom 路由上按 baseURL 追加映射到的目录 provider 候选（用户 09-28
  //    需求：custom zai 编辑模型时也能看到 pi-ai zai 的清单）——同名声明行的元数据
  //    以目录版为准（known/inPiAi/knownContextWindow 替换手填的过时字段），勾选状态
  //    仍由 declared 决定；保存语义不变（勾选保存才写，写入仍走各自行的原分支）。
  var candidates = catalogCandidatesOf(details, account)
  var candidateById: AnyRecord = {}
  for (var q = 0; q < candidates.length; q += 1) {
    if (typeof candidates[q].id !== 'string') continue
    candidateById[candidates[q].id as string] = candidates[q]
  }
  for (var d = 0; d < declared.length; d += 1) {
    var entry = declared[d]
    if (entry === null || typeof entry !== 'object') continue
    var entryId = typeof entry.id === 'string' ? entry.id : ''
    if (entryId === '') continue
    // 同名行取数**目录版优先**：宿主 /provider/models 的增强链给 custom 路由自己的
    // 声明模型也产详情（provider=路由 id、无 source），qualified 键先命中会让
    // inPiAi 恒 false、行内编辑恒开（实机回归）——候选（目录版，source='pi-ai'）
    // 存在时以它为准，目录没有该 id 才落回自家详情。
    var entryDetail = (candidateById[entryId] as ModelDetail | undefined) ?? lookupDetail(details, account.id, entryId)
    add(entryId, entry.name !== undefined ? String(entry.name) : (entryDetail !== undefined && entryDetail.name !== undefined ? entryDetail.name : entryId), entryDetail, entry, false)
  }
  for (var c = 0; c < catalog.length; c += 1) {
    var model = catalog[c]
    add(model.id, model.name, lookupDetail(details, account.id, model.id), undefined, true)
  }
  var own = detailsOfProvider(details, account.id)
  for (var o = 0; o < own.length; o += 1) {
    if (typeof own[o].id !== 'string') continue
    add(own[o].id as string, own[o].name === undefined ? String(own[o].id) : String(own[o].name), own[o], undefined, false)
  }
  for (var b = 0; b < candidates.length; b += 1) {
    if (typeof candidates[b].id !== 'string') continue
    add(candidates[b].id as string, candidates[b].name === undefined ? String(candidates[b].id) : String(candidates[b].name), candidates[b], undefined, false)
  }
  return rows
}

/**
 * 「可用模型」面板（本地版新增）：端点清单 → 可勾选行的纯函数。
 *
 * 端点（GET /models）自报的清单是自定义/中转 provider 唯一可靠的模型来源——pi-ai 目录
 * 里没有它们。这里把「拉回来的清单怎么变成面板行」钉成可离线测试的规则：
 *   - 参数预填三级：端点元数据 > pi-ai 目录精确匹配/最小档（resolveAddDefaults）> 保守常数；
 *   - 能力（视觉/推理）只信 pi-ai 目录详情（source==='pi-ai'）——端点清单不报能力，
 *     自报的（如果有）也不可信（见 resolveAddDefaults 的批注：adapter 自报值出过事故）；
 *   - 已在编辑器行集的 id 标 exists：面板置灰禁选并注「已在清单」，去重交给禁选。
 * 重复 id 只留首个（保端点顺序）。
 */
export interface AvailableModelRow {
  id: string
  /** 已在编辑器行集（目录 / 声明 / 本会话添加都算）——面板里置灰禁选。 */
  exists: boolean
  ctx: string
  max: string
  vision: boolean
  reasoning: boolean
}

export function availableModelRows(
  models: ReadonlyArray<{ id?: unknown; contextWindow?: unknown; maxTokens?: unknown }>,
  rows: readonly ModelEditRow[],
  details: Record<string, ModelDetail> | undefined | null,
): AvailableModelRow[] {
  var out: AvailableModelRow[] = []
  var seen: AnyRecord = {}
  var rowIds: AnyRecord = {}
  for (var i = 0; i < rows.length; i += 1) rowIds[rows[i].id] = true
  for (var m = 0; m < models.length; m += 1) {
    var model = models[m]
    if (model === null || typeof model !== 'object') continue
    var id = typeof model.id === 'string' ? model.id : ''
    if (id === '' || seen[id] === true) continue
    seen[id] = true
    var defaults = resolveAddDefaults(rows, id, details)
    var ctx = typeof model.contextWindow === 'number' && model.contextWindow > 0 ? String(model.contextWindow) : defaults.ctx
    var max = typeof model.maxTokens === 'number' && model.maxTokens > 0 ? String(model.maxTokens) : defaults.max
    var vision = false
    var reasoning = false
    if (details !== null && details !== undefined) {
      for (var dk in details) {
        var d = details[dk]
        if (d === null || d === undefined || d.id !== id || d.source !== 'pi-ai') continue
        if (d.vision === true) vision = true
        if (d.reasoning === true) reasoning = true
      }
    }
    out.push({ id: id, exists: rowIds[id] === true, ctx: ctx, max: max, vision: vision, reasoning: reasoning })
  }
  return out
}

/** 面板过滤：大小写不敏感的子串匹配（空串 = 全量）。 */
export function filterAvailableModels(list: readonly AvailableModelRow[], query: string): AvailableModelRow[] {
  var q = String(query ?? '').trim().toLowerCase()
  var out: AvailableModelRow[] = []
  for (var i = 0; i < list.length; i += 1) {
    if (q === '' || list[i].id.toLowerCase().indexOf(q) !== -1) out.push(list[i])
  }
  return out
}

/**
 * 「添加所选」：把勾选的面板行追加成编辑器行——与「添加模型」表单（addFromForm）
 * 严格同构（added/enabled/inPiAi=false/known=false），因此自动获得 ✕ 删除与
 * 行内编辑面板（改 ID/参数/能力/思考档位）。已在行集的 id 跳过（面板虽已禁选，
 * 这里再兜一层）。只改草稿，点「保存」才落盘。
 */
export function addRowsFromAvailable(rows: readonly ModelEditRow[], picked: readonly AvailableModelRow[]): ModelEditRow[] {
  var out: ModelEditRow[] = []
  for (var i = 0; i < rows.length; i += 1) out.push(rows[i])
  var rowIds: AnyRecord = {}
  for (var r = 0; r < rows.length; r += 1) rowIds[rows[r].id] = true
  for (var p = 0; p < picked.length; p += 1) {
    var item = picked[p]
    if (item === null || typeof item !== 'object') continue
    if (typeof item.id !== 'string' || item.id === '' || rowIds[item.id] === true) continue
    rowIds[item.id] = true
    out.push({
      id: item.id,
      name: item.id,
      enabled: true,
      contextWindow: item.ctx,
      maxTokens: item.max,
      vision: item.vision === true,
      video: false,
      known: false,
      inPiAi: false,
      knownContextWindow: undefined,
      knownMaxTokens: undefined,
      knownReasoning: false,
      originVision: item.vision === true,
      originVideo: false,
      declared: undefined,
      added: true,
      reasoning: item.reasoning === true,
    })
  }
  return out
}

/**
 * 逐模型清单编辑器（本地版新增，实现 issue #1）。
 *
 * 官方 Models 页被本插件禁用（cordis.patch.yml），而它独有的「逐模型清单编辑」没有替代，
 * 于是「只想留 DeepSeek 三个模型里的一个」这类需求在界面上无处可做。这里补上：
 * 勾选 / 取消 / ✕ / 添加模型都只改草稿，点「保存」→ 写 settings 的 `llm-pi-ai.providers.<id>.models`（与官方 Models 页同一条写路径，
 * 官方 adapter 的 resolveRouteModels 认这个键，`models` 非空就替换整份服务目录）。
 *
 * 语义（回归草稿制）：
 *   勾选 / 取消 / ✕ / 添加模型 —— 都只改草稿，不落盘；
 *   保存 —— 把草稿里勾上的行一次性写 settings 的 `llm-pi-ai.providers.<id>.models`（与官方 Models 页同一条写路径），
 *       目录里没有的自定义 ID 也要带上下文/最大输出（官方 strict 校验会拒），表单留空会按已知模型最大值自动补默认（resolveAddDefaults），填了按填的；
 *   ✕ —— 只在「添加模型」加进来的行上（本会话新加的 + 路由声明里已有的条目），目录候选行不配 ✕；
 *   还原清单按钮已删（用户要求）——要回到跟随目录需手改 settings.yaml 删掉 models 键。
 */
function ModelListEditor(props: {
  account: PlanAccount
  catalog: CatalogModel[]
  details: Record<string, ModelDetail> | undefined | null
  onSaved: (message: string, models: DeclaredModel[]) => void
  onClose: () => void
}) {
  // 探针仪表（ui-harness 专用）：window.__lpDebug=true 时把编辑器入参摘要挂到
  // window.__lpEditorProbe。harness 的 react 垫片 useState 不随重挂重置（状态层
  // 行为与真机 React 分叉），幽灵行这类「重挂重建行集」的回归探针只能断言状态层
  // 后置条件——没有这扇窗探针看不见 detailsById。生产环境不开 __lpDebug，零开销。
  if (typeof window !== 'undefined' && (window as unknown as AnyRecord).__lpDebug === true) {
    ;(window as unknown as AnyRecord).__lpEditorProbe = {
      accountId: props.account.id,
      declaredIds: Array.isArray(props.account.models) ? props.account.models.map(function (m: DeclaredModel) { return m.id }).join(',') : '?',
      catalogIds: props.catalog.map(function (m: CatalogModel) { return m.id }).join(','),
      routeDetailKeys: Object.keys(props.details ?? {}).filter(function (k: string) { return k.indexOf(props.account.id + '/') === 0 }).join(','),
      detailTotal: Object.keys(props.details ?? {}).length,
    }
  }
  var account = props.account
  // 行集「草稿制渲染」（用户 10-10 报的 #1/#2）：没动过草稿时每次渲染都从当前
  // props 重算——保存后 plan / 目录 / 详情三层异步刷新陆续落地，行集跟着自动修正
  //（加的模型补上勾选、删的模型消失）；用户一动手（勾选 / ✕ / 行内编辑 / 添加）
  // 转草稿冻结，不被异步刷新打断。此前「挂载时算一次」的实现里，编辑器抢在刷新
  // 落地前打开就会把陈旧行集粘住：保存的模型显示未勾选、删除的模型仍在清单。
  var draftState = react.useState(null)
  var draft = draftState[0] as ModelEditRow[] | null
  var setDraft = draftState[1] as (next: ModelEditRow[]) => void
  var rows = draft === null ? buildEditRows(account, props.catalog, props.details, hostCatalogOf(), hostProtocolsOf()) : draft
  var busyState = react.useState(false)
  var busy = busyState[0] as boolean
  var setBusy = busyState[1] as (next: boolean) => void
  var errorState = react.useState(null)
  var error = errorState[0] as string | null
  var setError = errorState[1] as (next: string | null) => void
  var enabledCount = rows.filter(function (r) { return r.enabled === true }).length
  // 「添加模型」表单（仿添加供应商：点按钮浮出填写面板，各参数一次填全）。
  // testModel = 「测试」按钮的状态（像添加供应商一样，保存前先验证端点真的供这个模型）
  var testModelState = react.useState({ phase: 'idle', message: '' })
  var testModel = testModelState[0] as { phase: string; message: string }
  var setTestModel = testModelState[1] as (next: { phase: string; message: string }) => void
  var formState = react.useState(function () { return { open: false, id: '', name: '', ctx: '', max: '', vision: false, video: false, reasoning: false } })
  var form = formState[0] as { open: boolean; id: string; name: string; ctx: string; max: string; vision: boolean; video: boolean; reasoning: boolean }
  var setForm = formState[1] as (updater: (prev: typeof form) => typeof form) => void
  var emptyForm = function () { return { open: false, id: '', name: '', ctx: '', max: '', vision: false, video: false, reasoning: false } }
  // 「可用模型」面板：phase idle=收起 run=拉取中 ok=拿到清单 fail=失败。
  // 每次打开都实时拉（清单很小、端点侧会变）；picked 按模型 id 记勾选，query 是过滤框。
  type AvailPanelState = { open: boolean; phase: string; error: string; models: Array<{ id: string; contextWindow?: number; maxTokens?: number }>; picked: AnyRecord; query: string }
  var availState = react.useState({ open: false, phase: 'idle', error: '', models: [], picked: {}, query: '' })
  var avail = availState[0] as AvailPanelState
  var setAvail = availState[1] as (next: AvailPanelState | ((prev: AvailPanelState) => AvailPanelState)) => void
  var emptyAvail = function (): AvailPanelState { return { open: false, phase: 'idle', error: '', models: [], picked: {}, query: '' } }

  /**
   * 表单校验失败：写进表单自己的消息槽（原位替换之前的测试结果，同一行同一样式），
   * 不落编辑器底部的小字行——与行内编辑面板的 panelTest 同一套范式（用户 10-10 批注）。
   */
  function formFail(message: string) {
    setTestModel({ phase: 'fail', message: '✗ ' + message })
    scrollTestResultIntoView()
  }

  function patch(id: string, next: AnyRecord) {
    setDraft(rows.map(function (row) {
      return row.id === id ? withKeys(row as unknown as AnyRecord, next) as unknown as ModelEditRow : row
    }))
  }
  function remove(id: string) {
    setDraft(rows.filter(function (row) { return row.id !== id }))
  }
  /** 表单「添加」：校验通过就追加一行自定义条目（默认勾上，保存后才生效）。
   *  上下文/最大输出留空 = 自动按清单里已知模型的最大值填默认（没有已知值则回退保守值），
   *  填进行里随时可改；填了但不是正整数才拦。 */
  function addFromForm() {
    var id = form.id.trim()
    if (id === '') { formFail('先填模型 ID'); return }
    var exists = false
    for (var i = 0; i < rows.length; i += 1) if (rows[i].id === id) exists = true
    if (exists) { formFail('「' + id + '」已经在清单里了'); return }
    if (lookupDetail(props.details, account.id, id) !== undefined) { formFail('「' + id + '」已在 pi-ai 目录里，直接在清单里勾选即可'); return }
    var defaults = resolveAddDefaults(rows, id, props.details)
    var ctxRaw = form.ctx.trim() === '' ? defaults.ctx : form.ctx.trim()
    var maxRaw = form.max.trim() === '' ? defaults.max : form.max.trim()
    var ctxNum = Number(ctxRaw)
    if (!isFinite(ctxNum) || Math.floor(ctxNum) !== ctxNum || ctxNum <= 0) { formFail('上下文窗口要填正整数'); return }
    var maxNum = Number(maxRaw)
    if (!isFinite(maxNum) || Math.floor(maxNum) !== maxNum || maxNum <= 0) { formFail('最大输出要填正整数'); return }
    var name = form.name.trim()
    setDraft(rows.concat([{
      id: id,
      name: name !== '' ? name : id,
      enabled: true,
      contextWindow: String(ctxNum),
      maxTokens: String(maxNum),
      vision: form.vision === true,
      video: form.video === true,
      known: false,
      inPiAi: false,
      knownContextWindow: undefined,
      knownMaxTokens: undefined,
      knownReasoning: false,
      originVision: form.vision === true,
      originVideo: form.video === true,
      declared: undefined,
      added: true,
      reasoning: form.reasoning === true,
    }]))
    setForm(emptyForm)
    setError(null)
    // 测试消息一并重置：表单关了消息行会跟着消失，但不重置的话下次开表单会闪回旧报错
    setTestModel({ phase: 'idle', message: '' })
  }

  /**
   * 「测试」：像添加供应商的测试一样，保存前先验证端点真的在供这个模型。
   * 走插件宿主的 /provider/test-model——宿主用凭据仓库里的 key 请求端点的模型清单，
   * key 不出宿主；浏览器只拿到「端点共 N 个模型，含不含这个 id」。
   */
  function testAddModel() {
    var id = form.id.trim()
    if (id === '') { formFail('先填模型 ID'); return }
    testModelConn(id, setTestModel)
  }

  /**
   * 「测试」的公共实现：走插件宿主的 /provider/test-model——宿主用凭据仓库里的 key
   * 向这个模型 id 真发一条 1 token 的最小对话请求（实连验证，不是查清单），
   * key 不出宿主；浏览器拿到「通没通 + 耗时」或 HTTP 状态与响应片段。
   * 添加模型表单与行内编辑面板共用（回调各自落自己的状态）。
   */
  function testModelConn(id: string, set: (next: { phase: string; message: string }) => void) {
    set({ phase: 'run', message: t('prov.testing') })
    scrollTestResultIntoView()
    postJson('/provider/test-model', { providerId: account.id, modelId: id })
      .then(function (res) {
        if (res === null || res === undefined || res.ok !== true) {
          set({ phase: 'fail', message: '✗ ' + String((res && res.error) || '未知错误') })
          scrollTestResultIntoView()
          return
        }
        // 清单校验模式（探测被 400 拒的网关退回 GET /models）：如实标注不是实连
        if (res.mode === 'list') {
          set({
            phase: res.served === true ? 'ok' : 'fail',
            message: (res.served === true ? '✓ ' : '✗ ') + tf(res.served === true ? 'prov.listYes' : 'prov.listNo', { total: String(res.total ?? ''), id: id }),
          })
          scrollTestResultIntoView()
          return
        }
        set({
          phase: 'ok',
          // latency 缺席 = 宿主还在跑旧版探测（版本错位窗口）：如实只报连通，不渲染「· ms」
          message: '✓ ' + tf('prov.pingOk', { id: id })
            + (typeof res.latencyMs === 'number' ? ' · ' + String(res.latencyMs) + 'ms' : ''),
        })
        scrollTestResultIntoView()
      })
      .catch(function (cause) {
        set({ phase: 'fail', message: '✗ ' + String(cause && cause.message ? cause.message : cause) })
        scrollTestResultIntoView()
      })
  }

  /**
   * 「可用模型」面板的动作：打开即拉（POST /provider/available-models，key 不出宿主）。
   * 凭据没配置也拉——本地网关的 /models 常常不鉴权；网关要 key 会回 401，如实展示。
   */
  function openAvail() {
    setError(null)
    // 三个编辑面互斥（用户 11-16 批注「互斥是双向的」）：打开一个收掉另外两个——
    // 「添加模型」表单与行内编辑面板（连它的测试结果一起收）
    setForm(emptyForm)
    setTestModel({ phase: 'idle', message: '' })
    setEditId(null)
    setPanelTest({ phase: 'idle', message: '' })
    setAvail({ open: true, phase: 'run', error: '', models: [], picked: {}, query: '' })
    postJson('/provider/available-models', { providerId: account.id })
      .then(function (res: AnyRecord) {
        if (res === null || res === undefined || res.ok !== true) {
          setAvail(function (prev) { return withKeys(prev as unknown as AnyRecord, { phase: 'fail', error: String((res && res.error) || '未知错误') }) as typeof prev })
          return
        }
        setAvail(function (prev) { return withKeys(prev as unknown as AnyRecord, { phase: 'ok', models: Array.isArray(res['models']) ? res['models'] : [], picked: {} }) as typeof prev })
      })
      .catch(function (cause: unknown) {
        setAvail(function (prev) { return withKeys(prev as unknown as AnyRecord, { phase: 'fail', error: String(cause && (cause as AnyRecord).message ? (cause as AnyRecord).message : cause) }) as typeof prev })
      })
  }

  /** 「添加所选」：勾选的面板行 → 草稿行（与「添加模型」表单同构，仍需点「保存」落盘）。 */
  function addPicked() {
    var panelRows_ = availableModelRows(avail.models, rows, props.details)
    var pickedRows: AvailableModelRow[] = []
    for (var i = 0; i < panelRows_.length; i += 1) {
      if (panelRows_[i].exists === true || avail.picked[panelRows_[i].id] !== true) continue
      pickedRows.push(panelRows_[i])
    }
    if (pickedRows.length === 0) return
    setDraft(addRowsFromAvailable(rows, pickedRows))
    setError(null)
    setAvail(emptyAvail())
  }

  /**
   * 测试结果渲染在编辑面板最底部，模型清单容器有滚动条——结果一出就把这行
   * 滚进可视区（block:'nearest' 只滚必要的距离），不用再手动拖滚动条。
   * 状态更新后 DOM 才有这行，所以等一帧再找。
   */
  function scrollTestResultIntoView() {
    setTimeout(function () {
      var el = document.querySelector('.pv_meTestLine')
      if (el !== null && el !== undefined && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest' })
      }
    }, 80)
  }

  /**
   * 给定行列表 → settings 的 models 数组；形状不合法时返回 undefined 并写好错误提示。
   * 清单做「新增 / 移除 / 行内编辑」：声明过的条目以声明原文为底（行内编辑过的参数覆盖回条目，
   * 其余手写字段（reasoningEfforts / compat）原样保留）；目录收录的条目只写 {id}；
   * 自定义条目上下文 / 最大输出必填。纯逻辑在模块级 {@link payloadFromRows}（可单测），
   * 这里只注入本组件上下文。
   */
  function payloadFrom(list: ModelEditRow[]): DeclaredModel[] | undefined {
    return payloadFromRows(list, { details: props.details, providerId: account.id }, setError)
  }

  function payload(): DeclaredModel[] | undefined {
    return payloadFrom(rows)
  }

  /**
   * 勾选 / 取消只改草稿：点「保存」时把「勾选后的清单」一次性写进 settings.yaml。
   * （曾经做过「勾选即时落盘」，用户要求改回草稿制——见「保存」按钮。）
   */
  function toggleDraft(row: ModelEditRow, checked: boolean) {
    if (busy === true) return
    setDraft(rows.map(function (r) {
      return r.id === row.id ? withKeys(r as unknown as AnyRecord, { enabled: checked }) as unknown as ModelEditRow : r
    }))
  }

  /** 一键全选 / 全不选（表头复选框）。 */
  function toggleAll(enabled: boolean) {
    if (busy === true) return
    setDraft(rows.map(function (r) {
      return r.enabled === enabled ? r : withKeys(r as unknown as AnyRecord, { enabled: enabled }) as unknown as ModelEditRow
    }))
  }

  function submit(models: DeclaredModel[], done: string) {
    // 宿主解析协议是 `request.api ?? base?.api ?? routeApi`：路由**显式写了 api** 时目录外模型
    // 也拿得到协议（baseUrl 走 provider 级目录），保存能过——那时只该标徽章，不该拦
    // （用户 11-30 批注：选了 chat 协议后仍禁止保存是错的）。只有没写 api 才拦。
    // 单协议家不拦：宿主用唯一协议兜底，自定义模型能正常存。
    var routeApiMissing = typeof account.api !== 'string' || account.api === ''
    var unknownModels = routeApiMissing && isMultiProtocolHost(account.id, hostProtocolsOf())
      ? modelsNotInHostCatalog(
          account.id,
          models.map(function (m: DeclaredModel) { return m.id }),
          hostCatalogOf(),
        )
      : []
    if (unknownModels.length > 0) {
      setError(tf('prov.modelNotInHost', { ids: unknownModels.join('、') }))
      return
    }
    setBusy(true)
    setError(null)
    postJson('/provider/set-models', { providerId: account.id, models: models })
      .then(function (res) {
        if (res === null || res === undefined || res.ok !== true) {
          setError('保存失败：' + String((res && res.error) || '未知错误'))
          return
        }
        // 带上刚保存的清单：父层据此本地立即覆盖详情/目录（用户批注：保存后
        // 重新展开要立刻见新值，不等异步刷新回包）
        props.onSaved(done, models)
        props.onClose()
      })
      .catch(function (cause) {
        setError('保存失败：' + String(cause && cause.message ? cause.message : cause))
      })
      .then(function () { setBusy(false) })
  }

  /** 行内编辑：点击「目录外」模型的 ID 展开，一次只展开一行（编辑只改草稿，保存才落盘）。 */
  var editIdState = react.useState(null)
  var editId = editIdState[0] as string | null
  var setEditId = editIdState[1]
  // 面板「测试」按钮的状态（与添加模型表单同款：验证端点真的供这个模型）
  var panelTestState = react.useState({ phase: 'idle', message: '' })
  var panelTest = panelTestState[0] as { phase: string; message: string }
  var setPanelTest = panelTestState[1]
  /** 行内编辑面板：目录外条目的参数编辑（显示名 / 上下文 / 最大输出 / 能力）。改动只进草稿。 */
  /**
   * 思考档位 chips（行内面板用）：7 个规范档，一行多个自动换行（用户批注：不要别名输入、
   * 不要注释文字）。勾选 = 提供该档（线值恒等写入）；off = 关闭思考（线值 null = 不发送参数）。
   */
  function effortPoolChips(draft: Record<string, string>, onDraft: (next: Record<string, string>) => void) {
    var chips = []
    for (var i = 0; i < EFFORT_LEVELS.length; i += 1) {
      var level = EFFORT_LEVELS[i]
      var selected = draft[level] !== undefined
      chips.push(react.createElement('label', {
        key: level,
        className: 'pv_meCap pv_meEffChip' + (selected ? ' pv_meEffOn' : ' pv_capOff'),
        title: level === 'off' ? '关闭思考：请求不带思考参数' : '提供「' + level + '」思考档',
      }, react.createElement('input', {
        type: 'checkbox',
        checked: selected,
        onChange: (function (level: string) {
          return function (event: FieldEvent) {
            var next = { ...draft }
            if (event.target.checked === true) next[level] = level === 'off' ? '' : level
            else delete next[level]
            onDraft(next)
          }
        })(level),
      }), level))
    }
    return chips
  }

  function rowEditPanel(row: ModelEditRow) {
    function panelField(label: string, value: string, onInput: (next: string) => void, key: string, placeholder?: string) {
      return react.createElement('div', { className: 'pv_line pv_row', key: key },
        react.createElement('span', null, label),
        react.createElement('input', {
          className: 'pv_field',
          type: 'text',
          value: value,
          placeholder: placeholder,
          onChange: function (event: FieldEvent) { onInput(event.target.value) },
        }),
      )
    }
    function capToggle(labelText: string, field: string, on: boolean, tip: string, onClass: string) {
      return react.createElement('label', {
        key: field,
        className: 'pv_meCap' + (on ? ' ' + onClass : ' pv_capOff'),
        title: tip,
      }, react.createElement('input', {
        type: 'checkbox',
        checked: on,
        onChange: function (event: FieldEvent) { patch(row.id, { [field]: event.target.checked === true, edited: true }) },
      }), labelText)
    }
    return react.createElement(
      'div',
      { className: 'pv_meEditPanel', key: 'panel-' + row.id },
      react.createElement('div', { className: 'pv_meFormTitle' }, '编辑模型参数（点「保存」落盘）'),
      // 模型 ID 也可改（用户批注）：ID 是草稿行的键，改名 = patch 覆盖 id 字段 + editId 跟随，
      // 保存时 set-models 写的就是新键。查重范围含目录内条目，避免保存后被官方校验整体打回。
      panelField('模型 ID', row.id, function (next) {
        var trimmed = next.trim()
        if (trimmed === '' || trimmed === row.id) return
        var clash = rows.some(function (other) { return other !== row && other.id === trimmed })
        if (clash) {
          setPanelTest({ phase: 'fail', message: '✗ 模型 ID「' + trimmed + '」已存在（含目录内条目），换个名字' })
          return
        }
        patch(row.id, { id: trimmed, edited: true })
        setEditId(trimmed)
      }, 'p-id'),
      panelField('显示名', row.name !== row.id ? row.name : '', function (next) {
        var trimmed = next.trim()
        patch(row.id, { name: trimmed !== '' ? trimmed : row.id, edited: true })
      }, 'p-name', '留空则同模型 ID'),
      panelField('上下文窗口', row.contextWindow, function (next) {
        patch(row.id, { contextWindow: next, edited: true })
      }, 'p-ctx', '如 1000000'),
      panelField('最大输出', row.maxTokens, function (next) {
        patch(row.id, { maxTokens: next, edited: true })
      }, 'p-max', '如 384000'),
      react.createElement('div', { className: 'pv_line pv_row', key: 'p-caps' },
        react.createElement('span', null, '能力'),
        react.createElement('span', { className: 'pv_mePanelCaps' },
          capToggle('视觉', 'vision', row.vision === true, '支持图片输入（写进模型的 input 模态）', 'pv_capVision'),
          // 推理勾选态 = 生效状态（knownReasoning 来自目录/声明详情，reasoning 来自本会话
          // 的改动）——只看后者会让声明了 reasoningEfforts 的行在面板里显示成未勾（用户报）
          react.createElement('label', {
            className: 'pv_meCap' + (row.reasoning === true || row.knownReasoning === true ? ' pv_capReason' : ' pv_capOff'),
            title: '支持思维链；勾选后可自定义思考档位（写进声明条目的 reasoningEfforts）',
          }, react.createElement('input', {
            type: 'checkbox',
            checked: row.reasoning === true || row.knownReasoning === true,
            onChange: function (event: FieldEvent) {
              var checked = event.target.checked === true
              var nextPatch: AnyRecord = { reasoning: checked, edited: true }
              // 勾上推理就按「声明原文 > 兄弟模型 > 默认」物化一份档位草稿：官方 resolver 对
              // 目录外条目省略 reasoningEfforts 按非推理物化——只勾 reasoning 不写档位等于白勾
              if (checked === true && row.effortsDraft === undefined) {
                nextPatch.effortsDraft = prefillEffortsOf(row.declared, props.details, account.id, row.id)
              }
              patch(row.id, nextPatch)
            },
          }), '推理'),
        ),
      ),
      // 思考档位块：与「能力」行同构（标签列对齐，用户批注）；勾选 = 提供该档，无线值别名
      row.reasoning === true || row.knownReasoning === true
        ? react.createElement('div', { className: 'pv_line pv_row', key: 'p-eff' },
            react.createElement('span', { title: 'reasoningEfforts：写入声明条目的思考档位表；off = 关闭思考（不发送参数）；至少勾一个非 off 档位' }, '思考档位'),
            react.createElement('div', { className: 'pv_meEffPool' }, effortPoolChips(
              row.effortsDraft ?? prefillEffortsOf(row.declared, props.details, account.id, row.id),
              function (next: Record<string, string>) { patch(row.id, { effortsDraft: next, edited: true }) },
            )),
          )
        : null,
      react.createElement('div', { className: 'pv_meActs', key: 'p-acts' },
        react.createElement('button', {
          type: 'button',
          className: 'pv_action',
          style: { marginLeft: '0' },
          disabled: busy || panelTest.phase === 'run',
          title: '实连验证：用凭据仓库里的 key 向这个模型发一条 1 token 的最小请求（key 不出宿主）',
          onClick: function () { testModelConn(row.id, setPanelTest) },
        }, panelTest.phase === 'run' ? '测试中…' : '测试'),
        react.createElement('button', {
          type: 'button',
          className: 'pv_action',
          style: { marginLeft: '0' },
          onClick: function () {
            setEditId(null)
            setPanelTest({ phase: 'idle', message: '' })
          },
        }, '完成'),
      ),
      panelTest.message === ''
        ? null
        : react.createElement('div', { className: 'pv_line pv_meTestLine' + (panelTest.phase === 'fail' ? ' plan_badText' : ''), key: 'p-test' }, panelTest.message),
    )
  }
  var rows_ = []
  for (var r = 0; r < rows.length; r += 1) {
    var rowItem = rows[r]
    rows_.push(modelEditRow(rowItem, patch, remove, toggleDraft, busy, editId === rowItem.id, function (id: string) {
      var opening = editId !== id
      setEditId(function (prev: string | null) { return prev === id ? null : id })
      // 切换展开行时把上一行的测试结果一并收掉
      setPanelTest({ phase: 'idle', message: '' })
      // 展开行内编辑面板时收起两个浮出面板（「添加模型」表单 / 「可用模型」）：
      // 三个编辑面互斥且**双向**——开另两个时也会收掉这里（用户 11-16 批注）
      if (opening) {
        setForm(emptyForm)
        setAvail(emptyAvail())
      }
    }))
    if (editId === rowItem.id && rowItem.inPiAi !== true) rows_.push(rowEditPanel(rowItem))
  }

  // 列头（模型 ID / 能力 / 上下文 / 最大输出）与数据行共用同一套网格列宽，逐列严格对齐。
  // 表头的复选框 = 一键全选 / 全不选。
  var allEnabled = rows.length > 0
  for (var ar = 0; ar < rows.length; ar += 1) {
    if (rows[ar].enabled !== true) { allEnabled = false; break }
  }
  var colHead = react.createElement(
    'div',
    { className: 'pv_meHeadRow', key: 'colhead' },
    react.createElement('span', { key: 'h-check' },
      react.createElement('input', {
        type: 'checkbox',
        className: 'pv_meCheck',
        checked: allEnabled,
        disabled: busy,
        title: allEnabled ? '全不选' : '全选',
        onChange: function () { toggleAll(allEnabled !== true) },
      }),
    ),
    react.createElement('span', { key: 'h-id', style: { fontFamily: 'inherit' } }, t('prov.modelId')),
    react.createElement('span', { key: 'h-caps' }, t('prov.caps')),
    react.createElement('span', { key: 'h-ctx' }, t('prov.ctx')),
    react.createElement('span', { key: 'h-max' }, t('cap.maxTokens')),
    react.createElement('span', { key: 'h-del' }),
  )

  // 「添加模型」表单：仿添加供应商面板——标签在左、输入在右，同一套 pv_line/pv_row 行样式
  function formRow(label: string, control: unknown, key: string) {
    return react.createElement('div', { className: 'pv_line pv_row', key: key }, react.createElement('span', null, label), control)
  }
  function formField(placeholder: string, value: string, key: string, numeric?: boolean) {
    return react.createElement('input', {
      className: 'pv_field',
      type: 'text',
      inputMode: numeric === true ? 'numeric' : 'text',
      placeholder: placeholder,
      value: value,
      onChange: function (event: FieldEvent) {
        var next = event.target.value
        setForm(function (prev) { return withKeys(prev as unknown as AnyRecord, { [key]: next }) as typeof prev })
      },
    })
  }
  var formEl = form.open !== true ? null : react.createElement(
    'div',
    { className: 'pv_meForm' },
    react.createElement('div', { className: 'pv_meFormTitle' }, '新增自定义模型（点「保存」落盘）'),
    formRow('模型 ID', formField('目录里没有的自定义 ID', form.id, 'id'), 'f-id'),
    formRow('显示名', formField('留空则同模型 ID', form.name, 'name'), 'f-name'),
    formRow('上下文窗口', formField('留空自动按已知模型填', form.ctx, 'ctx', true), 'f-ctx'),
    formRow('最大输出', formField('留空自动按已知模型填', form.max, 'max', true), 'f-max'),
    react.createElement('div', { className: 'pv_line pv_row', key: 'f-caps' },
      react.createElement('span', null, '能力'),
      react.createElement('span', { className: 'pv_meFormCaps' },
        react.createElement('label', {
          className: 'pv_meCap' + (form.vision ? ' pv_capVision' : ' pv_capOff'),
          title: '声明支持图片输入（写进模型的 input 模态）',
        }, react.createElement('input', {
          type: 'checkbox',
          checked: form.vision,
          onChange: function (event: FieldEvent) {
            var next = event.target.checked === true
            setForm(function (prev) { return withKeys(prev as unknown as AnyRecord, { vision: next }) as typeof prev })
          },
        }), '视觉'),
        // 视频不在可选能力里：官方校验的 input 模态只有 text/image，写 video 会被整单拒绝
        react.createElement('label', {
          className: 'pv_meCap' + (form.reasoning ? ' pv_capReason' : ' pv_capOff'),
          title: '声明支持思维链；保存后在行内编辑面板可自定义思考档位（reasoningEfforts）',
        }, react.createElement('input', {
          type: 'checkbox',
          checked: form.reasoning,
          onChange: function (event: FieldEvent) {
            var next = event.target.checked === true
            setForm(function (prev) { return withKeys(prev as unknown as AnyRecord, { reasoning: next }) as typeof prev })
          },
        }), '推理'),
      ),
    ),
    // 思考档位不进添加表单（用户批注）：此时模型 id 草稿还没落，无法判定合法档位；
    // 添加后在行内编辑面板里设置（保存时会按兄弟/家族/全局自动物化一份）
    react.createElement('div', { className: 'pv_actRow', key: 'f-acts' },
      react.createElement('button', { type: 'button', className: 'pv_action', style: { marginLeft: '0' }, disabled: busy, onClick: addFromForm }, '添加'),
      react.createElement('button', {
        type: 'button',
        className: 'pv_action',
        style: { marginLeft: '0' },
        disabled: busy || testModel.phase === 'run',
        title: '验证端点真的在供这个模型（用凭据仓库里的 key 请求端点的模型清单，key 不出宿主）',
        onClick: testAddModel,
      }, testModel.phase === 'run' ? '测试中…' : '测试'),
      react.createElement('button', {
        type: 'button',
        className: 'pv_action',
        style: { marginLeft: 'auto' },
        disabled: busy,
        onClick: function () {
          setForm(emptyForm)
          setTestModel({ phase: 'idle', message: '' })
        },
      }, '取消'),
    ),
    testModel.message === ''
      ? null
      : react.createElement('div', { className: 'pv_line pv_meTestLine' + (testModel.phase === 'fail' ? ' plan_badText' : ''), key: 'f-test' }, testModel.message),
  )

  // 「可用模型」面板：拉取 → 过滤 → 勾选 → 添加所选。行集每次渲染都从 avail.models 与
  // 当前草稿重算（exists 跟着草稿走：刚添加的 id 立即变「已在清单」）。
  // 行渲染提成函数：onChange 闭包捕获**参数**（每次调用独立绑定），不能捕获循环里的
  // var（所有行会共享最后一个 item——本文件历史代码就靠函数参数隔离每行状态）。
  function availRowNode(item: AvailableModelRow): unknown {
    var off = item.exists === true
    return react.createElement(
      'div',
      { className: 'pv_availRow' + (off ? ' pv_availRowOff' : ''), key: item.id },
      react.createElement('input', {
        type: 'checkbox',
        className: 'pv_meCheck',
        checked: off ? false : avail.picked[item.id] === true,
        disabled: busy || off,
        title: off ? '这条已经在清单里' : '勾选后点「添加所选」加入草稿',
        onChange: function (event: FieldEvent) {
          var next = event.target.checked === true
          setAvail(function (prev) { return withKeys(prev as unknown as AnyRecord, { picked: withKeys(prev.picked as AnyRecord, { [item.id]: next }) }) as typeof prev })
        },
      }),
      react.createElement('span', { className: 'pv_availId', title: item.id }, item.id),
      react.createElement('span', { className: 'pv_availNum', title: '上下文窗口（预填值，添加后可改）' }, formatContext(parsePositiveInt(item.ctx)) ?? item.ctx),
      react.createElement('span', { className: 'pv_availNum', title: '最大输出（预填值，添加后可改）' }, formatContext(parsePositiveInt(item.max)) ?? item.max),
      react.createElement(
        'span',
        { className: 'pv_availTag' },
        off ? '已在清单' : '',
      ),
    )
  }
  var availEl = avail.open !== true ? null : (function () {
    var panelRows_ = availableModelRows(avail.models, rows, props.details)
    var filtered = filterAvailableModels(panelRows_, avail.query)
    // 全选只作用于「过滤后且不在清单里」的行；已勾选计数同口径
    var pickable = 0
    var pickedCount = 0
    var existsCount = 0
    for (var c = 0; c < panelRows_.length; c += 1) if (panelRows_[c].exists === true) existsCount += 1
    for (var i = 0; i < filtered.length; i += 1) {
      if (filtered[i].exists === true) continue
      pickable += 1
      if (avail.picked[filtered[i].id] === true) pickedCount += 1
    }
    var allPicked = pickable > 0 && pickedCount === pickable
    var listNodes: unknown[] = []
    for (var r = 0; r < filtered.length; r += 1) listNodes.push(availRowNode(filtered[r]))
    // 表头（全选 | 模型 ID | 上下文 | 最大输出 | 标记）：能力列不进面板（用户 11-16 批注
    // 「无需能力列」——预填逻辑照旧，添加后编辑器行里徽章照常带上）。逐列与 pv_availRow
    // 共用同一套网格列宽（写死在 styles.ts，两处必须同步改）。全选的语义仍是
    // 「过滤后可添加的行」——过滤框在上的独立一行，表头位置贴列表。
    var availHead = react.createElement(
      'div',
      { className: 'pv_availHead', key: 'head' },
      react.createElement('span', { key: 'h-check' },
        react.createElement('input', {
          type: 'checkbox',
          className: 'pv_meCheck',
          checked: allPicked,
          disabled: busy || pickable === 0,
          title: allPicked ? '全不选（过滤后可添加的）' : '全选（过滤后可添加的）',
          onChange: function () {
            setAvail(function (prev) {
              var nextPicked = withKeys(prev.picked as AnyRecord, {})
              for (var k = 0; k < filtered.length; k += 1) {
                if (filtered[k].exists === true) continue
                nextPicked = withKeys(nextPicked, { [filtered[k].id]: allPicked !== true })
              }
              return withKeys(prev as unknown as AnyRecord, { picked: nextPicked }) as typeof prev
            })
          },
        }),
      ),
      react.createElement('span', { key: 'h-id', style: { fontFamily: 'inherit' } }, t('prov.modelId')),
      react.createElement('span', { key: 'h-ctx' }, t('prov.ctx')),
      react.createElement('span', { key: 'h-max' }, t('cap.maxTokens')),
      react.createElement('span', { key: 'h-tag' }),
    )
    // 状态行**恒定挂载**（拉取中也占位一行空文本）：高度恒定，否则拉取中→就绪时多出这一行，
    // 面板整体仍会跳 18px（几何断言实测的差值）。
    var statusText = ''
    var statusBad = false
    if (avail.phase === 'fail') { statusText = '✗ ' + avail.error; statusBad = true }
    else if (avail.phase === 'ok' && panelRows_.length === 0) statusText = '端点没有返回任何模型'
    else if (avail.phase === 'ok') statusText = '端点共 ' + String(panelRows_.length) + ' 个模型，' + String(existsCount) + ' 个已在清单'
    var statusLine = react.createElement('div', { className: 'pv_availStatus' + (statusBad ? ' plan_badText' : ''), key: 'st' }, statusText)
    // 列表容器**恒挂载**（用户 11-16 报的点击闪烁）：此前只在 phase==='ok' 时挂载，
    // 点开面板先画「空壳」（矮），请求回来才长出列表容器（高），两次渲染之间面板整体
    // 长高一截、页面滚动条跟着重排 → 视觉闪烁。现在加载中/就绪共用同一个容器，
    // 高度由 CSS 的 min-height 钉死，数据回来只替换容器内内容，布局不动。
    // 失败态不给容器（没有内容可放），错误行单独一行如实展示。
    var listChildren: unknown = avail.phase === 'run'
      ? react.createElement('div', { className: 'pv_availLoading', key: 'loading' }, '正在从端点拉取…')
      : listNodes.length > 0
        ? [availHead].concat(listNodes)
        : react.createElement('div', { className: 'pv_availStatus', key: 'st-none' }, '没有匹配的模型')
    return react.createElement(
      'div',
      { className: 'pv_meForm pv_avail' },
      react.createElement('div', { className: 'pv_meFormTitle' }, '可用模型（从端点拉取，点「保存」落盘）'),
      react.createElement('div', { className: 'pv_availBar' },
        react.createElement('input', {
          className: 'pv_field',
          type: 'text',
          placeholder: '按模型 ID 过滤',
          value: avail.query,
          onChange: function (event: FieldEvent) {
            var next = event.target.value
            setAvail(function (prev) { return withKeys(prev as unknown as AnyRecord, { query: next }) as typeof prev })
          },
        }),
      ),
      avail.phase === 'fail'
        ? null
        : react.createElement('div', { className: 'pv_availList' }, listChildren),
      statusLine,
      react.createElement('div', { className: 'pv_meActs' },
        react.createElement('button', {
          type: 'button',
          className: 'pv_action',
          style: { marginLeft: '0' },
          disabled: busy || pickedCount === 0,
          title: '把勾选的模型加入草稿（与「添加模型」同款行，可再编辑参数 / ✕ 删除）',
          onClick: addPicked,
        }, '添加所选（' + String(pickedCount) + '）'),
        react.createElement('button', {
          type: 'button',
          className: 'pv_action',
          style: { marginLeft: 'auto' },
          disabled: busy,
          onClick: function () { setAvail(emptyAvail()) },
        }, '收起'),
      ),
    )
  })()

  // 未收录模型还勾着就禁用保存并常驻说明（用户 11-30 报：拦下后点保存毫无反应，看着像按钮坏了）。
  // 只在**路由没写 api** 时拦：写了 api 宿主就能物化目录外模型，这时只该标徽章、允许保存
  //（用户 11-30 批注）。单协议家同理不拦（宿主用唯一协议兜底）。
  var routeApiMissing = typeof account.api !== 'string' || account.api === ''
  var blockedIds = routeApiMissing && isMultiProtocolHost(account.id, hostProtocolsOf())
    ? modelsNotInHostCatalog(
        account.id,
        rows.filter(function (r: ModelEditRow) { return r.enabled === true }).map(function (r: ModelEditRow) { return r.id }),
        hostCatalogOf(),
      )
    : []
  var hostError = blockedIds.length === 0 ? null : tf('prov.modelNotInHost', { ids: blockedIds.join('、') })

  return react.createElement(
    'div',
    { className: 'pv_me' },
    react.createElement(
      'div',
      { className: 'pv_hint' },
      '当前已添加' + String(enabledCount) + '个模型',
    ),
    react.createElement('div', { className: 'pv_meList' }, [colHead].concat(rows_)),
    react.createElement(
      'div',
      { className: 'pv_meActs' },
      react.createElement('button', {
        type: 'button',
        className: 'pv_action',
        style: { marginLeft: '0' },
        disabled: busy,
        title: '新增目录里没有的自定义模型：填 ID / 上下文 / 最大输出等参数',
        onClick: function () {
          setError(null)
          // 三个编辑面互斥（用户 11-16 批注「互斥是双向的」）：开表单收可用模型面板
          // 与行内编辑面板（连它的测试结果一起收）
          setAvail(emptyAvail())
          setEditId(null)
          setPanelTest({ phase: 'idle', message: '' })
          setForm(function (prev) { return withKeys(prev as unknown as AnyRecord, { open: true }) as typeof prev })
        },
      }, '添加模型'),
      react.createElement('button', {
        type: 'button',
        className: 'pv_action',
        style: { marginLeft: '0' },
        disabled: busy,
        title: '从端点拉取可用模型清单（GET /models，凭据不出宿主），勾选快速添加到草稿',
        onClick: function () {
          if (avail.open === true) { setAvail(emptyAvail()); return }
          openAvail()
        },
      }, '可用模型'),
      react.createElement('button', {
        type: 'button',
        className: 'pv_action',
        style: { marginLeft: 'auto' },
        disabled: busy || blockedIds.length > 0,
        title: blockedIds.length > 0 ? t('prov.saveBlockedByHost') : '把草稿里的勾选与增删一次性写入 settings.yaml',
        onClick: function () {
          setError(null)
          var models = payload()
          if (models === undefined) return
          submit(models, '✓ ' + shortName(account) + ' 的模型清单已保存（' + String(models.length) + ' 个）')
        },
      }, busy ? '保存中…' : '保存'),
    ),
    formEl,
    availEl,
    (error !== null ? error : hostError) === null
      ? null
      : react.createElement('div', { className: 'plan_note plan_badText' }, error !== null ? error : hostError),
  )
}

/**
 * 删除 provider 的确认弹层（本地版新增，实现 issue #3）。
 *
 * 上游第一版是在 ✕ 旁边原地摊开「确认删除 / 取消」两个小按钮：位置就是刚点过的那个槽位，
 * 代价（清掉哪条配置、哪把密钥、影响谁）一句没说，误点一次就等于把一整家供应商拆掉。
 * 这里改成遮罩弹层：把要清的东西逐条列出来，危险按钮单独一个色，取消是默认落点。
 */
function DeleteProviderModal(props: {
  account: PlanAccount
  busy: boolean
  error: string | null
  onCancel: () => void
  onConfirm: () => void
  onExport: () => void
}) {
  var account = props.account
  var modelCount = Array.isArray(account.models) ? account.models.length : 0
  var keyRef = typeof account.apiKeyEnv === 'string' && account.apiKeyEnv !== '' ? String(account.apiKeyEnv) : undefined
  var facts = [
    { key: 'id', label: '路由 ID', value: String(account.id) },
    {
      key: 'cfg',
      label: '删除的配置',
      value: 'settings.yaml → llm-pi-ai.providers.' + String(account.id)
        + '（baseURL / 协议' + (modelCount > 0 ? ' / 模型清单 ' + String(modelCount) + ' 个' : '') + ' 一并删除）',
    },
    {
      key: 'key',
      label: '删除的密钥',
      value: keyRef === undefined ? '这条路由没有绑定凭据名' : keyRef + '（凭据仓库里的值一起清掉）',
    },
    {
      key: 'impact',
      label: '影响',
      value: '模型选择器里这家会消失；正在用 ' + shortName(account) + ' 的会话下次落到默认模型',
    },
  ]
  var rows = []
  for (var i = 0; i < facts.length; i += 1) {
    rows.push(react.createElement(
      'div',
      { className: 'pv_modalRow', key: facts[i].key },
      react.createElement('span', { className: 'pv_modalLabel' }, facts[i].label),
      react.createElement('span', { className: 'pv_modalValue' }, facts[i].value),
    ))
  }
  return react.createElement(
    'div',
    {
      className: 'pv_mask',
      onClick: function () { if (props.busy !== true) props.onCancel() },
    },
    react.createElement(
      'div',
      {
        className: 'pv_modal',
        onClick: function (event: MouseEvent) { if (typeof event.stopPropagation === 'function') event.stopPropagation() },
      },
      react.createElement('div', { className: 'pv_modalTitle' }, '删除 provider：' + shortName(account) + '？'),
      rows,
      react.createElement('div', { className: 'pv_modalWarn' }, '删除后需要重新填一遍密钥与端点才能恢复，不能撤销。'),
      props.error === null ? null : react.createElement('div', { className: 'plan_note plan_badText' }, props.error),
      react.createElement(
        'div',
        { className: 'pv_modalActs' },
        // 取消贴弹层内容左缘：pv_action 自带 margin-left:auto，会把取消顶离左边（与导出/删除均分空隙）
        react.createElement('button', { type: 'button', className: 'pv_action', style: { marginLeft: '0' }, disabled: props.busy, onClick: props.onCancel }, t('prov.cancel')),
        react.createElement('button', { type: 'button', className: 'pv_action', disabled: props.busy, onClick: props.onExport }, t('del.exportBtn')),
        react.createElement('button', {
          type: 'button',
          className: 'pv_delYes pv_dangerBtn',
          disabled: props.busy,
          onClick: props.onConfirm,
        }, props.busy === true ? '删除中…' : '删除这条路由'),
      ),
    ),
  )
}

/**
 * Provider 标签：CC Switch 式卡片。
 * 每个 provider 一张分割明显的卡片，头部一行直给最关键信息（coding plan 的
 * 5小时/订阅余量、API 的余额），点卡片展开看窗口进度与明细；有报警/错误的卡片
 * 默认展开。pi-ai 桥接沉底且默认折叠（次要信息）。
 */
export function ProviderSettingsSection() {
  var statusState = react.useState(null)
  var status = statusState[0]
  var setStatus = statusState[1]
  var planState = react.useState(null)
  var plan = planState[0]
  var setPlan = planState[1]
  // 用量快照（/plan/status，冷缓存要等上游配额接口）不再阻塞 provider 界面：
  // 名单先从本地路由表出（骨架卡），用量/告警/掩码等富字段到货后异步补齐（用户批注）
  var noteState = react.useState(null)
  var note = noteState[0]
  var setNote = noteState[1]
  var busyState = react.useState(false)
  var busy = busyState[0] as boolean
  var setBusy = busyState[1] as (next: boolean) => void
  var tabState = react.useState('providers')
  var tab = tabState[0]
  var setTab = tabState[1]
  var groupsState = react.useState([])
  var catalogGroups = groupsState[0]
  var setCatalogGroups = groupsState[1]
  var detailsState = react.useState({})
  var detailsById = detailsState[0]
  var setDetailsById = detailsState[1]
  var presetsState = react.useState([])
  var presets = presetsState[0]
  var setPresets = presetsState[1]
  // 逐模型清单编辑器：每张卡片一份编辑态（不预建——渲染到那张卡且有目录数据时才建，
  // 否则会把「目录还在加载」的空清单当成用户的编辑结果）。
  var modelEditorsState = react.useState({})
  var modelEditors = modelEditorsState[0]
  var setModelEditors = modelEditorsState[1]
  // 行级展开：key 是 `routeId:modelId`
  var editorOpenState = react.useState({})
  var editorOpen = editorOpenState[0]
  var setEditorOpen = editorOpenState[1]
  // 宿主下发的那份路由原文（含已声明的 models）：编辑要基于它，免得把手写字段丢掉
  var routesState = react.useState({})
  var routesById = routesState[0]
  var setRoutesById = routesState[1]
  var catTickState = react.useState(0)
  var setCatTick = catTickState[1]
  // 删除确认：目标账户 + 进行中 + 失败原因（弹层式二次确认，见 DeleteProviderModal；issue #3）
  var delState = react.useState(null)
  var delTarget = delState[0] as PlanAccount | null
  var setDelTarget = delState[1] as (next: PlanAccount | null) => void
  var delBusyState = react.useState(false)
  var delBusy = delBusyState[0] as boolean
  var setDelBusy = delBusyState[1] as (next: boolean) => void
  var delErrorState = react.useState(null)
  var delError = delErrorState[0] as string | null
  var setDelError = delErrorState[1] as (next: string | null) => void
  // 协议自绘下拉的开合（编辑面互斥 → 同时最多一个表单开着下拉）＋外点/Escape 关闭
  var apiSelOpenState = react.useState(null as string | null)
  var apiSelOpenId = apiSelOpenState[0]
  var setApiSelOpenId = apiSelOpenState[1]
  react.useEffect(
    function () {
      if (apiSelOpenId === null) return undefined
      function onDown(event: Event) {
        var target = event.target as AnyRecord | null
        if (target !== null && typeof target === 'object' && typeof target.closest === 'function' && target.closest('.pv_sel') !== null) return
        setApiSelOpenId(null)
      }
      function onKey(event: Event) { if ((event as KeyboardEvent).key === 'Escape') setApiSelOpenId(null) }
      document.addEventListener('pointerdown', onDown)
      document.addEventListener('keydown', onKey)
      return function () {
        document.removeEventListener('pointerdown', onDown)
        document.removeEventListener('keydown', onKey)
      }
    },
    [apiSelOpenId],
  )
  // 页面级后台刷新（进入页面 / 添加 / 保存后的 plan 快照重拉）：宿主实查各网关要几秒，
  // 期间卡片上的 ↻ 也旋转（用户批注）——与单卡手动刷新的 flag 合并判定
  var planRefreshingState = react.useState(false)
  var planRefreshing = planRefreshingState[0]
  var setPlanRefreshing = planRefreshingState[1]
  // 卡片里"补密钥"的输入草稿与保存中标记（都按 provider id 存）
  var keyDraftState = react.useState({})
  var keyDrafts = keyDraftState[0]
  var setKeyDrafts = keyDraftState[1]
  var savingKeyState = react.useState({})
  var queryCookieDraftState = react.useState({})
  var queryCookieDrafts = queryCookieDraftState[0]
  var setQueryCookieDrafts = queryCookieDraftState[1]
  var savingQueryCookieState = react.useState({})
  var savingQueryCookie = savingQueryCookieState[0]
  var setSavingQueryCookie = savingQueryCookieState[1]
  var queryCookieOpenIdState = react.useState(null as string | null)
  var queryCookieOpenId = queryCookieOpenIdState[0]
  var setQueryCookieOpenId = queryCookieOpenIdState[1]
  var savingKey = savingKeyState[0]
  var setSavingKey = savingKeyState[1]
  // 卡片级编辑（就地编辑，按 provider id 存）：
  //   editForms  —— 表单草稿（没改过的卡没有草稿，字段直接显示 route 快照值）
  //   editBusy   —— 正在保存（防连点）
  // 原值不再快照存储：随时从 routesById 现算（打开编辑模式的旧机制已删——字段就地可编辑，
  // 保存按钮只在有改动时出现）
  var editFormsState = react.useState({})
  var editForms = editFormsState[0]
  var setEditForms = editFormsState[1]
  var editBusyState = react.useState({})
  var editBusy = editBusyState[0]
  var setEditBusy = editBusyState[1]
  var toastState = react.useState(null)
  var toast = toastState[0]
  var setToast = toastState[1]
  var toastTimer: ReturnType<typeof setTimeout> | null = null
  // pi-ai 开关：busy = 已拨动、后台检查/下载还没收尾（轮询 /provider/status 中）。
  // 下载是异步的（几分钟量级），busy 期间每 2 秒拉一次 status，download 消失即收尾。
  var piAiBusyState = react.useState(false)
  var piAiBusy = piAiBusyState[0]
  var setPiAiBusy = piAiBusyState[1]
  // 相对时间每 30 秒跳一次，让「N 分钟前」自己往前走
  var nowTickState = react.useState(0)
  var setNowTick = nowTickState[1]
  react.useEffect(
    function () {
      var timer = setInterval(function () {
        setNowTick(function (n: number) { return n + 1 })
      }, 30000)
      return function () {
        clearInterval(timer)
      }
    },
    [],
  )
  // pi-ai 拨 ON 后的收尾轮询：终态（needsRestart / latestRejected / lastCheck）由
  // /provider/status 的 piAi 段给出，download 字段消失就是后台跑完了。
  react.useEffect(
    function () {
      if (piAiBusy !== true) return
      var timer = setInterval(function () {
        loadProviderStatus()
          .then(function (payload) {
            setStatus(payload)
            var piAi = payload !== null && payload !== undefined ? payload.piAi : undefined
            var downloading = piAi !== undefined && piAi !== null && piAi.download !== undefined && piAi.download !== null
            if (downloading !== true) setPiAiBusy(false)
          })
          .catch(function () {
            setPiAiBusy(false)
          })
      }, 2000)
      return function () {
        clearInterval(timer)
      }
    },
    [piAiBusy],
  )
  var openState = react.useState({})
  var openMap = openState[0]
  var setOpenMap = openState[1]

  var refresh = react.useCallback(function (force: boolean, done?: (payload: unknown) => void) {
    loadProviderStatus()
      .then(function (payload) {
        setStatus(payload)
        // routes 里带着每个 provider 已声明的 models 原文：逐模型编辑要基于它改，
        // 手写字段（reasoningEfforts / compat）才不会被界面写丢。
        var byId: AnyRecord = {}
        var list = payload !== null && payload !== undefined && Array.isArray(payload.routes) ? payload.routes : []
        for (var i = 0; i < list.length; i += 1) {
          var entry = list[i]
          if (entry !== null && typeof entry === 'object' && typeof entry.id === 'string') byId[entry.id] = entry
        }
        setRoutesById(byId)
      })
      .catch(function () {
        setStatus(statusUnavailable())
      })
    // plan 快照重拉期间「全部刷新」按钮旋转（缓存命中时只有几十毫秒，肉眼无感）
    setPlanRefreshing(true)
    loadPlanStatus(force)
      .then(function (payload) {
        setPlan(payload)
        setPlanRefreshing(false)
        // 「全部刷新」的完成提示（用户 11-25 再批注：写详细些，带家数与失败家数）
        if (typeof done === 'function') done(payload)
      })
      .catch(function (cause) {
        setPlanRefreshing(false)
        setNote(cause && cause.message ? String(cause.message) : String(cause))
        // 加载失败：provider 卡片（路由表骨架）仍在，只是没有用量富字段
      })
  }, [])

  // 卡片跟着共享额度快照走：座位那边的轮询、别的入口触发的重拉，都会经由这条广播到达这里。
  // 不订阅的话，卡片会停在"自己上次拉的"那一份上，跟触发器显示的数字不一致。
  react.useEffect(
    function () {
      return onPlanChange(function (payload) {
        setPlan(payload)
      })
    },
    [],
  )

  /** 覆盖某个 provider 的编辑态。 */
  function updateModelEditor(routeId: string, next: ModelEditorState) {
    setModelEditors(function (prev: AnyRecord) {
      return withKey(prev, routeId, next)
    })
  }

  /** 行级展开/收起（key = routeId:modelId）。 */
  function toggleEditorRow(key: string) {
    setEditorOpen(function (prev: AnyRecord) {
      return withKey(prev, key, prev[key] !== true)
    })
  }

  /**
   * 保存逐模型清单：只写 `providers.<id>.models` 这一个字段。
   *
   * 之所以只写这一个字段、而不是整段写 route：整段写会重复 issue #1 那个数据丢失洞
   * （手写的 compat / retryPolicy / headers 一起没）。`models` 非空即「整段替换目录」——
   * 所以勾掉一个模型 = 往数组里少写一条 = 不再提供它。
   */
  function saveModelList(account: PlanAccount, rows: readonly ModelEditorRow[]) {
    var error = validateModelRows(rows)
    if (error !== undefined) {
      setNote(error)
      return
    }
    var payload = modelListPayload(rows)
    if (payload.length === 0) {
      setNote('至少要留一个模型；一个都不留的话请用「恢复目录默认」')
      return
    }
    setNote('正在保存模型清单 …')
    apiCall('settings/mutate', {
      ns: 'llm-pi-ai',
      ops: [{ op: 'set', path: ['providers', account.id, 'models'], value: payload }],
    })
      .then(function () {
        setNote('已保存 ' + account.id + ' 的模型清单（' + String(payload.length) + ' 个模型）')
        updateModelEditor(account.id, { routeId: account.id, mode: 'custom', rows: [...rows], pendingId: '' })
        refresh(true)
      })
      .catch(function (cause) {
        setNote('保存失败：' + String(cause && cause.message ? cause.message : cause))
      })
  }

  /**
   * 恢复目录默认：把 `models` 整个删掉（unset）。
   *
   * 不写空数组——官方 `resolveRouteModels` 判的是 `configured.length > 0`，
   * 空数组等于没写，但留着个空数组会让用户以为「清单还在，只是空的」。删干净更好懂。
   */
  function resetModelList(account: PlanAccount) {
    setNote('正在恢复目录默认 …')
    apiCall('settings/mutate', {
      ns: 'llm-pi-ai',
      ops: [{ op: 'unset', path: ['providers', account.id, 'models'] }],
    })
      .then(function () {
        setNote('已恢复 ' + account.id + ' 的目录默认模型清单')
        // 编辑态整份丢掉，下次渲染按新状态重建（否则会停在旧清单上）
        setModelEditors(function (prev: AnyRecord) {
          var next = { ...prev }
          delete next[account.id]
          return next
        })
        refresh(true)
      })
      .catch(function (cause) {
        setNote('恢复失败：' + String(cause && cause.message ? cause.message : cause))
      })
  }

  react.useEffect(
    function () {
      refresh(false)
    },
    // refresh 是 useCallback([]) 的稳定实例：deps 写成 [] 语义等价，且不会在渲染
    // 垫片（ui-harness 的 mini-react 不做 memo）里每次渲染重跑、把刷新态搅成死循环
    [],
  )

  // 展开区要显示的模型列表：模型目录走官方同一条 RPC（catTick 触发重载，添加 provider 后用）
  react.useEffect(
    function () {
      var cancelled = false
      loadModelCatalog()
        .then(function (next) {
          if (!cancelled) setCatalogGroups(next.groups)
        })
        .catch(function () { /* 模型列表拿不到就留空，卡片头部信息不受影响 */ })
      return function () {
        cancelled = true
      }
    },
    [catTickState[0]],
  )

  // 可添加的供应商预设清单
  react.useEffect(
    function () {
      reloadPresets()
    },
    [],
  )

  // 预设清单重载（添加/删除后都要：勾选状态变化）
  function reloadPresets() {
    getJson('/provider/presets')
      .then(function (payload) {
        if (payload !== null && Array.isArray(payload.presets)) setPresets(payload.presets)
      })
      .catch(function () { /* 下次刷新会带上 */ })
  }

  // 添加 provider 成功后的收尾：强制刷余额（新 provider 不在缓存里）+ 预设 + 模型目录。
  // 结果文案由这里 toast——添加面板成功后立即收起（用户批注），自己的提示行没处站。
  function onProviderAdded(message?: string) {
    refresh(true)
    setCatTick(function (t: number) { return t + 1 })
    reloadPresets()
    if (message !== undefined && message !== '') showToast(message, true)
  }

  // 删除 provider 的收尾：不打上游（余量没变），只本地移除 + 重载预设/目录。
  // 本组件的 plan 状态由 onPlanChange 那条广播更新，这里不用再自己算一遍。
  function onProviderRemoved(account: PlanAccount) {
    dropPlanAccount(account.id)
    setCatTick(function (t: number) { return t + 1 })
    reloadPresets()
  }

  // 模型详情（悬浮卡元数据）：来自生效 pi-ai 包的数据文件
  react.useEffect(
    function () {
      var cancelled = false
      loadModelDetailMap()
        .then(function (map) {
          if (!cancelled) setDetailsById(map)
        })
        .catch(function () { /* 详情拿不到就只显示目录基础信息 */ })
      return function () {
        cancelled = true
      }
    },
    [],
  )

  // 刷新全部 provider 的余量（头部「刷新全部」按钮，用户 11-25 需求：原先每卡一颗 ↻，
  // 现统一成一次批量查询）。宿主 /plan/status?refresh=1 本来就是「实查全部账户」语义，
  // 比循环 N 次单家请求稳；等待时按钮旋转，完成弹一条提示（2.6 秒后自动消失）。
  function refreshAll() {
    if (planRefreshing === true) return
    refresh(true, function (payload: unknown) { showToast(refreshAllSummary(payload), true) })
  }
  function showToast(text: string, ok: boolean) {
    setToast({ text: text, ok: ok })
    if (toastTimer !== null) clearTimeout(toastTimer)
    toastTimer = setTimeout(function () {
      setToast(null)
      toastTimer = null
    }, 2600)
  }
  function refreshSummary(account: PlanAccount) {
    var percent = worstPercent(account)
    if (percent !== undefined) return tf('toast.refreshSummaryPct', { percent: percent })
    var total = balanceTotalOf(account)
    if (total !== undefined) return tf('toast.refreshSummaryBalance', { value: total })
    return ''
  }

  /**
   * 卡片里直接补密钥：路由已经在了（插件自己的 config 就声明了 deepseek），缺的只是凭据。
   * 存进官方同一个凭据仓库（credentials/set，与添加面板同一条 RPC），随后立刻实测一次余量。
   */
  function saveKey(account: PlanAccount) {
    var ref = account.apiKeyEnv === undefined ? '' : String(account.apiKeyEnv)
    var draft = keyDrafts[account.id]
    var value = draft === undefined ? '' : String(draft).trim()
    if (ref === '') {
      showToast('✗ ' + tf('toast.noCredentialRef', { name: shortName(account) }), false)
      return
    }
    if (value === '') {
      showToast('✗ ' + tf('toast.emptyKey', { name: shortName(account) }), false)
      return
    }
    setSavingKey(function (prev: AnyRecord) { return withKey(prev, account.id, true) })
    apiCall('credentials/set', { ref: ref, value: value })
      .then(function () {
        setKeyDrafts(function (prev: AnyRecord) { return withKey(prev, account.id, '') })
        return postJson('/provider/refresh', { providerId: account.id })
      })
      .then(function (res) {
        if (res !== null && res !== undefined && res.account !== undefined) mergePlanAccount(res.account)
        var failure = refreshFailure(res)
        if (failure === undefined) {
          showToast('✓ ' + tf('toast.keySaved', { name: shortName(account), summary: refreshSummary(res.account) }), true)
        } else {
          showToast('✓ ' + tf('toast.keySavedNoQuota', { reason: failure }), false)
        }
        // 预设清单里这一家的「缺密钥」标记要跟着消失
        reloadPresets()
      })
      .catch(function (cause) {
        var message = String(cause && cause.message ? cause.message : cause)
        // 配置已经在了、只存凭据也可能失败：分开报，免得用户以为整家都没配上
        showToast('✗ ' + tf('toast.keySaveFailed', { reason: message }), false)
      })
      .then(function () {
        setSavingKey(function (prev: AnyRecord) { return withKey(prev, account.id, false) })
      })
  }


  /** 查询配置（Step Plan 控制台 cookie）：写 CONSOLE_COOKIE 凭据 + 立刻实测一次余量。 */
  function saveQueryCookie(account: PlanAccount) {
    var ref = account.consoleCookieRef === undefined ? '' : String(account.consoleCookieRef)
    var value = queryCookieDrafts[account.id] === undefined ? '' : String(queryCookieDrafts[account.id]).trim()
    if (ref === '') {
      showToast('✗ 找不到 CONSOLE_COOKIE 凭据名', false)
      return
    }
    if (value === '') {
      showToast('✗ 请先粘贴 Cookie 再保存', false)
      return
    }
    setSavingQueryCookie(function (prev: AnyRecord) { return withKey(prev, account.id, true) })
    apiCall('credentials/set', { ref: ref, value: value })
      .then(function () {
        setQueryCookieDrafts(function (prev: AnyRecord) { return withKey(prev, account.id, '') })
        return postJson('/provider/refresh', { providerId: account.id })
      })
      .then(function (res) {
        if (res !== null && res !== undefined && res.account !== undefined) mergePlanAccount(res.account)
        var failure = refreshFailure(res)
        if (failure === undefined) {
          showToast('✓ 查询配置已保存（Step Plan 点数已可查）', true)
        } else {
          showToast('✓ 查询配置已保存，但余额刷新失败：' + failure, false)
        }
      })
      .catch(function (cause) {
        showToast('✗ 保存失败：' + String(cause && cause.message ? cause.message : cause), false)
      })
      .then(function () {
        setSavingQueryCookie(function (prev: AnyRecord) { return withKey(prev, account.id, false) })
      })
  }
  /**
   * 删除前把这条 route 的配置导出成 YAML 文本（issue #3 期望 4）。
   *
   * 删除是「清路由 + 清凭据」且不可撤销，手写的 `models` / `compat` / `retryPolicy` 一起没。
   * 界面上给一份能直接贴回 `settings.yaml` 的原文，是这里唯一成本够低、又真能救回配置的办法。
   * 密钥**不导出**：值在浏览器端拿不到（宿主只下发掩码），导出凭据名让用户知道该重填哪一个。
   */
  function exportRoute(account: PlanAccount) {
    // 删除前把这条 route 的配置导出成 YAML（issue #3 期望 4）。密钥不导出：
    // 值在浏览器端拿不到（宿主只下发掩码），导出凭据名让用户知道该重填哪一个。
    var text = routeYamlOf(account)
    var clipboard = navigator !== undefined && navigator !== null ? navigator.clipboard : undefined
    if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
      setNote(t('del.exportNoClipboard'))
      return
    }
    clipboard.writeText(text).then(
      function () { setNote(t('del.exported')) },
      function (cause) {
        setNote(tf('del.exportFailed', { reason: cause && cause.message ? cause.message : cause }))
      },
    )
  }

  // 删除 provider（✕ → 弹层二次确认 → 这里）：配置与密钥一起清掉
  function removeProvider(account: PlanAccount) {
    setDelBusy(true)
    setDelError(null)
    postJson('/provider/remove', { providerId: account.id })
      .then(function (res) {
        if (res === null || res === undefined || res.ok !== true) {
          setDelError('删除失败：' + String((res && res.error) || '未知错误'))

          return
        }
        setDelTarget(null)
        onProviderRemoved(account)
      })
      .catch(function (cause) {
        setDelError('删除失败：' + String(cause && cause.message ? cause.message : cause))
      })
      .then(function () {
        setDelBusy(false)
      })
  }

  // 「启用最新版 pi-ai」开关。ON = 写偏好 + 后台检查/下载（异步，轮询等收尾）；
  // OFF = 写偏好，重启后回退 DSH 自带（已下载文件保留）。终态文案由 piAiUpstreamText
  // 给（纯函数），这里只负责发起与轮询。
  // 下载态**不上框外 note**（用户批注）：进行中只看开关行右侧的「正在下载上游pi-ai...」，
  // note 区只留给失败与拨 OFF 的同步结论。
  function togglePiAi(next: boolean) {
    setPiAiBusy(true)
    // 拨 ON 清掉上一次拨 OFF 留下的同步结论（用户批注 09-24：OFF→ON 后旧 log 不该残留，
    // ON 的进行中/终态都走开关行右侧文字）；拨 OFF 先给进行中提示，结论由响应给出
    setNote(next === true ? null : '正在切换到 DSH 自带版本 ...')
    postJson('/provider/pi-ai', { enabled: next })
      .then(function (result) {
        if (next !== true) {
          // 拨 OFF：结论响应里就带了（needsRestart = 当前正跑自有版，重启才回退）
          setNote(
            result !== null && result !== undefined && result.needsRestart === true
              ? '即将启用官方自带pi-ai，重启 dsh 后生效'
              : '已在使用 DSH 自带的 pi-ai',
          )
          setPiAiBusy(false)
          refresh(false)
          return
        }
        // 拨 ON：下载异步跑（可能几分钟），保持 busy 轮询；下载中/终态只显示在开关行
        // （piAiUpstreamText：正在下载 → 待重启/无法启用/已是最新），note 不插话
      })
      .catch(function (cause) {
        setNote('开关失败：' + String(cause && cause.message ? cause.message : cause))
        setPiAiBusy(false)
      })
  }

  /** 改一个编辑字段（草稿留在本地，按「保存修改」才写盘）。 */
  function setEditField(id: string, field: keyof ProviderEditForm, value: string) {
    setEditForms(function (prev: AnyRecord) {
      // 草稿从 route 快照补全四字段再改（不从 {} 起步）——partial 草稿会让校验与保存读到 undefined
      var base = (prev[id] !== undefined ? prev[id] : providerEditForm(routesById[id] !== undefined ? routesById[id] : {})) as unknown as Record<string, string>
      var next: AnyRecord = {}
      for (var key in base) next[key] = base[key]
      ;(next as Record<string, string>)[field] = value
      return withKey(prev, id, next as unknown as ProviderEditForm)
    })
  }

  /**
   * 保存编辑：**只写改动过的字段**（见 provider-edit.ts 的说明）。
   *
   * 与「添加供应商」那条路径的关键差别：这里**不要求重新测试、不要求重打 API key**。
   * 官方 Models 页被禁用后，改一个端点还得先过一遍连通性测试显然不合理；
   * 配置字段的写入本身不涉及凭据（key 走 credentials 通道，另有补录入口）。
   */
  function saveProviderEdit(account: PlanAccount) {
    var form = (editForms[account.id] !== undefined ? editForms[account.id] : {}) as ProviderEditForm
    var origin = providerEditForm(routesById[account.id] !== undefined ? routesById[account.id] : account)
    var bad = validateProviderEdit(form, origin)
    if (bad !== undefined) {
      setNote(t(bad))
      return
    }
    // 「跟随模型」口径与添加面板同一条（followCatalogPlan）：校验目录按家判定、单协议家
    // 放行（宿主 routeApi 兜底）、落不了地时按目录证据解析协议写入。模型全集取这条路由
    // **当前声明**的 models——显式协议会覆盖它们每一个，证据求交保证写下去个个都说得了
    // （用户 12-08 报：目录里明明有的模型被拦「目录外」、跟随模型保存不了）。
    var declaredIds: string[] = []
    if (Array.isArray(account.models)) {
      for (var declaredIndex = 0; declaredIndex < account.models.length; declaredIndex += 1) {
        var declaredRow = (account.models as unknown[])[declaredIndex]
        var declaredMid = typeof declaredRow === 'string'
          ? declaredRow
          : declaredRow !== null && typeof declaredRow === 'object'
            ? String((declaredRow as Record<string, unknown>)['id'] ?? '')
            : ''
        if (declaredMid !== '') declaredIds.push(declaredMid)
      }
    }
    var followPlan = followCatalogPlan(account.id, declaredIds, String(form.api ?? ''), hostCatalogOf(), hostProtocolsOf(), detailsById)
    if (followPlan.ok !== true) {
      var conflictText = tf('prov.apiRequiredForUnlisted', { ids: followPlan.conflict.join('、') })
      setNote(conflictText)
      showToast(conflictText, false)
      return
    }
    var saveForm: ProviderEditForm = form
    if (followPlan.resolvedApi !== undefined && String(form.api ?? '') === '') {
      saveForm = { ...form, api: followPlan.resolvedApi }
      var editPreset = presets.find(function (p: ProviderPreset) { return p.id === account.id })
      var followBase = String(form.baseURL ?? '').trim() === ''
        ? followPlan.resolvedBaseURL || (editPreset !== undefined ? baseURLForApi(editPreset, followPlan.resolvedApi) : '')
        : ''
      if (followBase !== '') saveForm.baseURL = followBase
      // 解析结果同步回编辑表单：草稿即所见，用户能直接看到写了什么、再改也方便
      setEditField(account.id, 'api', followPlan.resolvedApi)
      if (followBase !== '') setEditField(account.id, 'baseURL', followBase)
      setNote(tf('prov.followResolved', { api: providerApiLabel(followPlan.resolvedApi) }) + (followBase !== '' ? t('prov.followResolvedBase') : ''))
    }
    var ops = providerEditSaveOps(account.id, saveForm, origin)
    if (ops.length === 0) {
      setNote(t('edit.noChange'))
      return
    }
    setEditBusy(function (prev: AnyRecord) { return withKey(prev, account.id, true) })
    apiCall('settings/mutate', { ns: 'llm-pi-ai', ops: ops })
      .then(function () {
        // 成功不再写页面级提示（用户 11-30 批注：顶部那行「已更新 …」删掉）——
        // 草稿一丢、字段回落到刷新后的快照，本身就是保存成功的表现。
        setEditForms(function (prev: AnyRecord) {
          var next: AnyRecord = {}
          for (var key in prev) if (key !== account.id) next[key] = prev[key]
          return next
        })
        return postJson('/provider/refresh').catch(function () { /* 刷新失败不影响已保存的结果 */ })
      })
      .then(function () {
        refresh(true)
      })
      .catch(function (cause) {
        var reason = cause && cause.message ? cause.message : cause
        setNote(tf('toast.updateFailed', { reason: reason }))
        // 页面底部的 note 容易被当成「没反应」：同一句话再弹一次 toast（用户 11-30 报）
        showToast('✗ ' + tf('toast.updateFailed', { reason: reason }), false)
      })
      .then(function () {
        setEditBusy(function (prev: AnyRecord) { return withKey(prev, account.id, false) })
      })
  }

  /**
   * 折叠态记忆：没有默认展开态（用户 09-24 批注：错误卡不再自动展开，告警原文显示在收起态
   * 卡片上）。openMap 里 undefined / false 一律按收起算——告警不再影响开合，只有用户点过才算。
   */
  function isOpen(key: string) {
    return openMap[key] === true
  }
  /** 把所有 provider 卡片的顶层展开键显式压灭（exceptId 除外）。子键（:models 等）保留。 */
  function collapseAllProviderCards(exceptId?: string) {
    var list = plan !== null && Array.isArray(plan.accounts) ? plan.accounts : []
    var ids: string[] = []
    for (var i = 0; i < list.length; i += 1) {
      var entry = list[i]
      if (entry !== null && entry !== undefined && typeof entry.id === 'string' && entry.id !== exceptId) ids.push(entry.id)
    }
    if (ids.length === 0) return
    setOpenMap(function (prev: AnyRecord) {
      var next: AnyRecord = {}
      for (var key in prev) next[key] = prev[key]
      // 显式写 false：把「上一次展开过」的意图清掉，重新点开算新的用户意图
      for (var j = 0; j < ids.length; j += 1) next[ids[j]] = false
      return next
    })
  }

  // 添加面板开合受控（用户批注：编辑已有 provider 时添加面板也要自动收起）：
  // 打开面板 → 收起所有卡片；展开卡片 → 面板收起。编辑面永远只有一个。
  var addPanelOpenState = react.useState(false)
  var addPanelOpen = addPanelOpenState[0] as boolean
  var setAddPanelOpen = addPanelOpenState[1]
  function changeAddPanelOpen(next: boolean) {
    setAddPanelOpen(next)
    if (next === true) collapseAllProviderCards()
  }

  function toggle(key: string) {
    var opening = isOpen(key) !== true
    // 展开互斥（用户批注）：展开一张卡时把其它卡全部收起 + 关掉添加面板——
    // 同时只留一个 provider 编辑面
    if (opening) {
      collapseAllProviderCards(key)
      setAddPanelOpen(false)
    }
    setOpenMap(function (prev: AnyRecord) {
      return withKey(prev, key, opening)
    })
  }

  var bridge = status === null || status.bridge === undefined ? undefined : status.bridge
  var piAi = status === null || status.piAi === undefined ? undefined : status.piAi
  // 桥接明细：放在「pi-ai 桥接」二级标签页里展示。行的内容由 piAiBridgeRows 给（纯函数，离线可测）
  var bridgeRows = piAiBridgeRows(bridge, piAi)
  var bridgeLines = []
  for (var bi = 0; bi < bridgeRows.length; bi += 1) {
    var row = bridgeRows[bi]
    var children = [row.text]
    if (row.value !== undefined) {
      children.push(react.createElement(
        'span',
        { className: 'plan_tag pv_push', title: row.title === undefined ? '' : row.title, key: 'value' },
        row.value,
      ))
    }
    bridgeLines.push(react.createElement(
      'div',
      { className: 'pv_line' + (row.bad === true ? ' plan_badText' : row.warn === true ? ' plan_warnText' : ''), key: row.key },
      children,
    ))
  }
  // 「启用最新版 pi-ai」开关一行：左 label + toggle，右状态文字（纯函数给文案）。
  // OFF 且未下载时 piAiUpstreamText 返回 undefined——那一侧不渲染（用户批注：
  // 默认态无需复读「在用 DSH 自带」）。status 还在加载（null）时整行不渲染。
  if (status !== null) {
    var piAiRecord: AnyRecord = piAi === undefined || piAi === null ? {} : (piAi as AnyRecord)
    var piToggle = piAiToggleState(piAiRecord)
    var stateText = piAiUpstreamText(piAiRecord, bridge)
    var badTone = piAiRecord.latestRejected !== undefined && piAiRecord.latestRejected !== null
    var warnTone = badTone !== true && piAiRecord.needsRestart === true
    var toggleChildren = [
      react.createElement(
        'label',
        { className: 'pv_toggle', key: 'label', title: t('bridge.toggleTip') },
        react.createElement('input', {
          type: 'checkbox',
          className: 'pv_switch',
          key: 'input',
          checked: piToggle.enabled,
          // 灰态由服务端事实驱动：piAiBusy（本次拨动后的轮询窗口）+ piToggle.downloading
        // （download 还在跑——退出再进页面组件重挂载，piAiBusy 归零，但 download 不会撒谎）
        disabled: piAiBusy || piToggle.downloading,
          onChange: function (event: FieldEvent) {
            togglePiAi(event.target.checked === true)
          },
        }),
        react.createElement('span', { key: 'text' }, t('bridge.toggle')),
      ),
    ]
    if (stateText !== undefined && stateText !== '') {
      toggleChildren.push(
        react.createElement(
          'span',
          {
            className: 'pv_push' + (badTone === true ? ' plan_badText' : warnTone === true ? ' plan_warnText' : ''),
            key: 'state',
            title: stateText,
          },
          stateText,
        ),
      )
    }
    bridgeLines.push(
      react.createElement('div', { className: 'pv_line', key: 'toggle' }, toggleChildren),
    )
  }
  // pickerOnly 行（官方账号 deepseek-account）不在「模型服务」页出卡片（用户 09-27 批注）：
  // 它的余额只喂模型选择器 chip；登录态在官方账号页管理，这里没有可做的动作。
  var accounts = plan !== null && Array.isArray(plan.accounts)
    ? plan.accounts.filter(function (account: PlanAccount) {
        return !(account !== null && typeof account === 'object' && (account as unknown as AnyRecord).pickerOnly === true)
      })
    : (function () {
        // 用量快照没到（或失败）也先把 provider 露出来（用户批注）：名单回退到本地路由表，
        // 卡片先以骨架形态出现（名字/密钥目标有，用量 chips / 告警 / 掩码等富字段到货后补齐）
        var routes = status !== null && Array.isArray(status.routes) ? status.routes : []
        var skeleton: PlanAccount[] = []
        for (var ri = 0; ri < routes.length; ri += 1) {
          var route = routes[ri]
          if (route === null || typeof route !== 'object' || typeof route.id !== 'string') continue
          skeleton.push({
            id: route.id,
            displayName: typeof route.displayName === 'string' ? route.displayName : undefined,
            apiKeyEnv: typeof route.apiKeyEnv === 'string' ? route.apiKeyEnv : undefined,
          } as unknown as PlanAccount)
        }
        return skeleton
      })()
  var modelsByProvider: Record<string, CatalogModel[]> = {}
  // 探针仪表（ui-harness 专用，同 __lpEditorProbe 门）：保存链路的乐观更新诊断
  if (typeof window !== 'undefined' && (window as unknown as AnyRecord).__lpDebug === true) {
    ;(window as unknown as AnyRecord).__lpAccountsProbe = (plan !== null && Array.isArray(plan.accounts))
      ? plan.accounts.map(function (a: PlanAccount) { return a.id + ':' + (Array.isArray(a.models) ? a.models.map(function (m: DeclaredModel) { return m.id }).join('|') : '-') }).join(' ; ')
      : null
  }
  for (var gi = 0; gi < catalogGroups.length; gi += 1) {
    modelsByProvider[catalogGroups[gi].id] = catalogGroups[gi].models
  }
  var cards = []
  for (var i = 0; i < accounts.length; i += 1) {
    ;(function (account: PlanAccount) {
      var chips = headlineChips(account)
      // 告警卡不再自动展开（用户 09-24 批注）：默认恒收起。告警信息在 chips 行里
      // （headlineChips 统一产出），短标签常驻、全文 hover。
      var expanded = isOpen(account.id)
      // 这条路由对应的预设 + 协议选择形态（地址行与协议行共用）：
      // 协议只读（目录下单协议 / 数据未就绪）时，地址也由目录决定——只读显示实际端点
      //（用户 11-26 批注：地址要显示出来、框线和协议一样浅，不许自填）。
      var cardPreset: ProviderPreset | undefined
      for (var cp = 0; cp < presets.length; cp += 1) {
        if (presets[cp].id === account.id) { cardPreset = presets[cp]; break }
      }
      var cardChoice = apiChoiceOf(cardPreset)

      var chipEls = []
      for (var c = 0; c < chips.length; c += 1) chipEls.push(headlineChip(chips[c], c))

      var bodyRows = []
      if (expanded) {
        // 路由 ID：和「添加供应商」表单里的同一个值（settings 的 llm-pi-ai.providers 键）
        bodyRows.push(
          react.createElement(
            'div',
            { className: 'pv_line pv_row', key: 'id' },
            react.createElement('span', null, t('prov.routeId')),
            react.createElement('span', { className: 'pv_field' }, String(account.id)),
          ),
        )
        // —— provider 级配置就地可编辑（没有「编辑模式」、没有下方独立表单）——
        // 草稿没改过时字段直接显示 route 快照值；有改动才出现「保存修改 / 取消」。
        // 原值现算而不是用展示字段：展示值经过格式化（短名、掩码），写回会把展示形态存进配置。
        var editOrigin = providerEditForm(routesById[account.id] !== undefined ? routesById[account.id] : account)
        var editForm = (editForms[account.id] !== undefined ? editForms[account.id] : editOrigin) as ProviderEditForm
        var editDirty = isProviderEditDirty(editForm, editOrigin)
        var busyEdit = editBusy[account.id] === true
        // 目录外路由的「继承」（用户 11-30）：端点与某家目录端点完全相等（一对一）时，
        // 协议形态跟着那家走——zai-coding-cn-zzy 按 baseURL 继承 zai-coding-cn，显示要和它一样。
        // 宿主保存仍按 id 查目录，所以 api 必须显式写；这里只决定「怎么显示」。
        var inheritedBase = editForm.baseURL !== ''
          ? editForm.baseURL
          : (typeof account.baseUrl === 'string' ? account.baseUrl : '')
        var inheritedProvider = (cardPreset === undefined || cardPreset.custom === true)
          ? mappedCatalogProvider(detailsById, account.id, inheritedBase)
          : undefined
        var inheritedPreset: ProviderPreset | undefined
        if (inheritedProvider !== undefined) {
          for (var ip = 0; ip < presets.length; ip += 1) {
            if (presets[ip].id === inheritedProvider) { inheritedPreset = presets[ip]; break }
          }
        }
        var routePreset = inheritedPreset !== undefined ? inheritedPreset : cardPreset
        var routeChoice = inheritedPreset !== undefined ? apiChoiceOf(inheritedPreset) : cardChoice
        // 宿主目录里没有这个 id：即使继承了显示形态，也不能给「默认（跟随模型）」，
        // 因为写空 api 宿主会直接报 "route must name one"。
        var routeForeign = cardPreset === undefined || cardPreset.custom === true
        var routeInherited = inheritedPreset !== undefined
        // 显示名（卡片标题的文字）。路由 ID 是配置键，就地改名做不到，保持只读。
        bodyRows.push(
          react.createElement(
            'div',
            { className: 'pv_line pv_row', key: 'name' },
            react.createElement('span', null, t('edit.displayName')),
            react.createElement('input', {
              className: 'pv_field pv_key',
              type: 'text',
              value: editForm.displayName,
              placeholder: account.id,
              onChange: function (event: FieldEvent) { setEditField(account.id, 'displayName', event.target.value) },
            }),
          ),
        )
        // API 密钥行：始终可编辑——输入新值点「保存」= 写进凭据仓库（credentials/set），
        // 凭据名就是这条路由的 apiKeyEnv（如 OPENCODE_GO_API_KEY），值不落 settings.yaml。
        // 已配置的把掩码（宿主派生前3+后4，真值不出宿主）放在占位符里；留空提交不了 = 不动。
        // 官方 Models 页已被 cordis.patch.yml 禁用，这里是界面上改 key 的唯一入口。
        // 路由没绑凭据名时没有写入目标，只读提示。
        var keyRef = typeof account.apiKeyEnv === 'string' && account.apiKeyEnv !== '' ? String(account.apiKeyEnv) : undefined
        var keyDraft = keyDrafts[account.id] === undefined ? '' : String(keyDrafts[account.id])
        bodyRows.push(
          react.createElement(
            'div',
            { className: 'pv_line pv_row', key: 'key' },
            react.createElement('span', null, t('prov.apiKey')),
            keyRef === undefined
              ? react.createElement('span', { className: 'pv_field' }, tf('toast.noCredentialRef', { name: shortName(account) }))
              : react.createElement(
                  'span',
                  { className: 'pv_pick', style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flex: '1 1 auto' } },
                  react.createElement('input', {
                    className: 'pv_field pv_key',
                    style: { flex: '1 1 auto' },
                    type: 'password',
                    placeholder: account.keyHint !== undefined ? String(account.keyHint) : 'sk-…',
                    value: keyDraft,
                    disabled: savingKey[account.id] === true,
                    onChange: function (event: FieldEvent) {
                      var next = event.target.value
                      setKeyDrafts(function (prev: AnyRecord) { return withKey(prev, account.id, next) })
                    },
                  }),
                  react.createElement('button', {
                    type: 'button',
                    className: 'pv_action',
                    style: { marginLeft: '0', flex: '0 0 auto' },
                    disabled: savingKey[account.id] === true || keyDraft.trim() === '',
                    title: tf('prov.saveKeyTip', { ref: keyRef }),
                    onClick: function () { saveKey(account) },
                  }, savingKey[account.id] === true ? t('prov.saving') : t('prov.save')),
                ),
          ),
        )
        // API 地址：就地编辑；清空 = 移除这个键（回到官方默认端点）
        // 「查询配置」压掉 .pv_action 基类的 margin-left:auto：按钮紧贴输入框右缘（行距 10px），
        // 不顶行尾（用户 09-23 批注）。输入框保持自然宽度——把它 flex 撑满的话按钮只是被
        // 推到行尾旁边，"贴近"看着跟右对齐一模一样。
        bodyRows.push(
          react.createElement(
            'div',
            { className: 'pv_line pv_row', key: 'url' },
            react.createElement('span', null, t('prov.apiBase')),
            // 协议只读（目录下单协议 / 数据未就绪）→ 地址由目录决定：只读显示实际端点，
            // 框线与协议同款；多协议/目录外仍可手填（选协议会联动填端点）。
            (function () {
              if (routeChoice.mode !== 'readonly') {
                return react.createElement('input', {
                  className: 'pv_field pv_key',
                  type: 'text',
                  value: editForm.baseURL,
                  placeholder: t('edit.baseUrlPlaceholder'),
                  onChange: function (event: FieldEvent) { setEditField(account.id, 'baseURL', event.target.value) },
                })
              }
              var shownBase = editForm.baseURL !== ''
                ? editForm.baseURL
                : baseURLForApi(routePreset, routeChoice.apis.length === 1 ? routeChoice.apis[0] : '')
              return react.createElement(
                'span',
                {
                  className: 'pv_field pv_ro pv_urlRo',
                  title: shownBase === '' ? undefined : shownBase,
                },
                shownBase === '' ? t('prov.followCatalog') : shownBase,
              )
            })(),
            react.createElement('button', {
              type: 'button',
              className: 'pv_action',
              // 值列统一 240 后按钮紧跟地址框（用户 11-26 批注：与「发现模型」左对齐）
              style: { marginLeft: '0' },
              title: t('prov.queryConfigTip'),
              onClick: function () {
                if (account.queryConfigNeeded !== true) {
                  showToast(t('prov.noQueryConfigNeeded'), true)
                  return
                }
                setQueryCookieOpenId(queryCookieOpenId === account.id ? null : account.id)
              },
            }, t('prov.queryConfig')),
          ),
        )
        if (queryCookieOpenId === account.id) {
          bodyRows.push(
            react.createElement(
              'div',
              { className: 'pv_line pv_row', key: 'query-cookie' },
              react.createElement('span', null, t('prov.queryCookieLabel')),
              react.createElement('input', {
                className: 'pv_field pv_key',
                type: 'text',
                value: queryCookieDrafts[account.id] === undefined ? '' : String(queryCookieDrafts[account.id]),
                placeholder: t('prov.queryCookiePlaceholder'),
                onChange: function (event: FieldEvent) { setQueryCookieDrafts(function (prev: AnyRecord) { return withKey(prev, account.id, event.target.value) }) },
              }),
              react.createElement(
                'button',
                // 与「查询配置」同款：压掉 .pv_action 的 margin-left:auto，紧贴输入框右缘。
                // 输入框一律保持默认宽度（与显示名/密钥那几行齐宽，用户 09-23 批注：不许被
                // 单独拉长），两个按钮因此也天然落在同一竖线上——曾用 .pv_rowField 固定宽度
                // 强行对齐，结果把这两个框撑得比别的行宽 60px，已经撤掉。
                { type: 'button', className: 'pv_action', style: { marginLeft: '0' }, disabled: savingQueryCookie[account.id] === true, onClick: function () { saveQueryCookie(account) } },
                savingQueryCookie[account.id] === true ? t('prov.saving') : t('prov.save'),
              ),
            ),
            react.createElement('div', { className: 'plan_note pv_editHint', key: 'query-cookie-tip' }, t('prov.queryCookieTip')),
          )
        }
        // 协议：就地选择（自绘下拉，用户批注：原生弹层与页面视觉不协调）。
        // 选项按这家在目录里实际支持的协议给（宿主 supportedProtocols 求交）——路由级 api
        // 是覆盖语义，给全局表会让多协议家被静默重指成一种。
        // 「默认（跟随目录）」= 不写 api 键，由目录模型自己的协议决定（也是清掉老配置的入口：
        // 单协议家在这里保留下拉，正因为老路由可能已经写死了 api，用户要能清掉）。
        (function () {
          // 单协议家：只读显示那一种协议（「默认（跟随目录）」对它们才是误导项）。
          // 例外：当前值不在目录协议里（手写了特殊协议）时保留下拉，否则用户改不回来。
          // 目录外路由：没有继承到目录家时保留下拉（写空 api 宿主会报 route must name one）；
          // 继承到目录家时按那家的形态显示——单协议只读、多协议下拉（用户 11-30 批注）。
          var offCatalogApi = editForm.api !== '' && routeChoice.apis.indexOf(editForm.api) === -1
          if (routeChoice.mode === 'readonly' && offCatalogApi !== true && (routeForeign !== true || routeInherited === true)) {
            var readonlyProtocol = editForm.api !== ''
              ? providerApiLabel(editForm.api)
              : (routeChoice.apis.length === 1 ? providerApiLabel(routeChoice.apis[0]) : t('prov.followCatalog'))
            bodyRows.push(
              react.createElement(
                'div',
                { className: 'pv_line pv_row', key: 'api' },
                react.createElement('span', null, t('prov.protocol')),
                routeChoice.pending === true
                  ? react.createElement('span', { className: 'pv_field pv_ro pv_fitCell', title: t('prov.protocolPending') }, readonlyProtocol)
                  : react.createElement('span', { className: 'pv_field pv_ro pv_fitCell' }, readonlyProtocol),
              ),
            )
          } else {
            // 目录外（找不到预设 / custom 入口）→ 宿主那 4 种；
            // 目录内但目录数据缺失（老宿主没带 apiGroups）→ 只留当前值，不猜协议。
            var routeApis = routeChoice.apis.length > 0
              ? routeChoice.apis
              : (routeForeign ? PROVIDER_API_OPTIONS.slice() : [])
            var routeOptions: Array<{ value: string; label: string; title?: string }> = []
            // 「默认」只在目录可回退时给：目录外路由不写 api 宿主会报 route must name one
            // （用户 11-30 批注：自定义 provider 的协议不该出现「跟随模型」）
            if (routeChoice.allowDefault === true && routeForeign !== true) {
              routeOptions.push({ value: '', label: t('prov.followCatalog'), title: t('prov.followCatalogTip') })
            }
            routeOptions = routeOptions.concat(
              routeApis.map(function (option: string) {
                return { value: option, label: providerApiLabel(option) }
              }),
            )
            // 当前值不在选项里（老配置写了目录外的协议 / 目录数据还没到）：补一条，
            // 否则下拉触发器只能显示裸 api 串
            if (editForm.api !== '' && routeApis.indexOf(editForm.api) === -1) {
              routeOptions.push({ value: editForm.api, label: providerApiLabel(editForm.api) })
            }
            bodyRows.push(
              react.createElement(
                'div',
                { className: 'pv_line pv_row', key: 'api' },
                react.createElement('span', null, t('prov.protocol')),
                pvSelectView({
                  open: apiSelOpenId === account.id,
                  value: editForm.api,
                  // 文案走 providerApiLabel（用户 09-23 批注：provider 编辑页的协议文案与
                  // 添加面板对齐）——不再显示 openai-completions 这种原始串
                  options: routeOptions,
                  onToggle: function () { setApiSelOpenId(apiSelOpenId === account.id ? null : account.id) },
                  onPick: function (value: string) {
                    setApiSelOpenId(null)
                    setEditField(account.id, 'api', value)
                    // 协议和地址对应变化（用户 11-25 决定）：选协议填该协议的目录端点，
                    // 选默认清空（空 = 不写 baseURL = 跟随目录）。
                    setEditField(account.id, 'baseURL', baseURLForApi(routePreset, value))
                  },
                }),
              ),
            )
          }
        })()
        // 凭据名行已删（用户要求）：密钥的写入目标固定是这条路由的 apiKeyEnv，
        // 在「API 密钥」行输入新值即写入该凭据名，界面上不再允许改凭据名本身。
        // 有改动才出现操作区。提示独立成行、按钮行留呼吸距（用户报原来太挤）；
        // 取消右对齐、保存修改居左（用户要求）；字段不允许清空（显示名除外，留空沿用路由 ID）
        if (editDirty || busyEdit) {
          bodyRows.push(
            react.createElement('div', { className: 'plan_note pv_editHint', key: 'edit-hint' }, t('edit.dirtyHint')),
          )
          bodyRows.push(
            react.createElement(
              'div',
              { className: 'pv_editActs', key: 'edit-acts' },
              react.createElement(
                'button',
                {
                  type: 'button',
                  className: 'pv_action',
                  style: { marginLeft: '0' },
                  disabled: busyEdit || !editDirty,
                  onClick: function () { saveProviderEdit(account) },
                },
                busyEdit ? t('edit.saving') : t('edit.save'),
              ),
              react.createElement(
                'button',
                {
                  type: 'button',
                  className: 'pv_action',
                  // .pv_action 基类默认 margin-left:auto（顶右）；「取消」要贴着「保存修改」
                  // 排（用户批注），压掉 auto 后由 .pv_editActs 的 gap:8px 给间距
                  style: { marginLeft: '0' },
                  disabled: busyEdit,
                  onClick: function () {
                    // 取消 = 丢弃草稿，字段回落到 route 快照（操作区随之隐藏）；
                    // 草稿的校验报错一并清掉——报错是跟着草稿走的，草稿没了就该消失
                    setNote(null)
                    setEditForms(function (prev: AnyRecord) {
                      var next: AnyRecord = {}
                      for (var key in prev) if (key !== account.id) next[key] = prev[key]
                      return next
                    })
                  },
                },
                t('prov.cancel'),
              ),
            ),
          )
        }
        // 模型列表：目录（服务端）为骨架，pi-ai 详情补元数据；悬浮显示 Cherry 式详情卡
        //
        // 目录里没有这家时**回落到详情**：目录是「这条路由当前能路由到什么」的快照，
        // 没配密钥时往往是空的（issue #1 的场景就是「装完还没填 key」），而详情来自
        // pi-ai 的数据文件，没配 key 也在。没有这一步，逐模型编辑器在「刚装完、还没配 key」
        // 这个最常见的状态下根本不出现——而它恰恰是用户第一件想干的事。
        var models = modelsByProvider[account.id]
        if (models !== undefined && models.length === 0) {
          var fromDetails: CatalogModel[] = []
          for (var dk in detailsById) {
            var detail = detailsById[dk]
            if (detail === undefined || detail === null || detail.provider !== account.id) continue
            var detailId = typeof detail.id === 'string' && detail.id !== '' ? detail.id : dk.split('/').pop()
            if (detailId === undefined) continue
            fromDetails.push({ id: detailId, name: typeof detail.name === 'string' && detail.name !== '' ? detail.name : detailId })
          }
          if (fromDetails.length > 0) models = fromDetails
        }
        if (models === undefined) {
          bodyRows.push(react.createElement('div', { className: 'pv_line', key: 'm-load' }, t('prov.modelsLoading')))
        } else if (models.length === 0 && account.deletable !== true) {
          bodyRows.push(react.createElement('div', { className: 'pv_line', key: 'm-none' }, t('prov.noModels')))
        } else {
          // 模型区（带外框）独立折叠：卡片展开时默认收起，点「模型（N）」头展开。
          // 展开先看「当前清单」（只读，即 settings.yaml 生效的模型）；点「编辑模型」才进勾选编辑器。
          var modelsOpen = isOpen(account.id + ':models')
          var modelsEdit = isOpen(account.id + ':models-edit')
          // 折叠模型框时连同编辑态一起复位：下次展开总是先落在清单页
          function toggleModels() {
            setOpenMap(function (prev: AnyRecord) {
              var next = withKey(prev, account.id + ':models', !modelsOpen)
              return modelsOpen ? withKey(next, account.id + ':models-edit', false) : next
            })
          }
          var mBoxRows = []
          // 模型区头部（仿父卡片范式）：标题左；最右 Chevron 旋转切换
          var mTopChildren = [
            react.createElement(
              'button',
              {
                type: 'button',
                className: 'pv_mHead',
                key: 'm-head',
                onClick: toggleModels,
              },
              react.createElement('span', null, tf('prov.models', { count: models.length })),
            ),
          ]
          mTopChildren.push(
            react.createElement(
              'div',
              {
                className: 'pv_mCaretCol',
                key: 'm-caret',
                title: modelsOpen ? t('prov.collapse') : t('prov.expand'),
                onClick: toggleModels,
              },
              caretSvg(modelsOpen),
            ),
          )
          mBoxRows.push(react.createElement('div', { className: 'pv_mTop', key: 'm-top' }, mTopChildren))
          if (modelsOpen && account.deletable === true && modelsEdit === true) {
            // 编辑态（点「编辑模型」进入）：勾选 / 取消只改草稿，点「保存」才落盘；
            // 现有条目只读展示（不改字段）；自定义 ID 在「添加模型」表单里填参数。
            mBoxRows.push(react.createElement(ModelListEditor, {
              key: 'm-edit',
              account: account,
              catalog: models,
              details: detailsById,
              onSaved: function (message: string, models: DeclaredModel[]) {
                showToast(message, true)
                // 本地立即覆盖详情索引与目录条目（用户批注：保存后重新展开模型页要
                // 立刻见新值，不等异步刷新回包）。异步 reload 随后到达，自然对齐。
                // 详情按 qualified 键写（lookupDetail 先查它）；目录里不存在的 id 补进去。
                // source 只在无来源/已是 declared 时标记，绝不把 pi-ai/adapter 详情降级成 declared。
                setDetailsById(function (prev: AnyRecord) {
                  // 先剪再合（用户 10-10 报的幽灵行）：被删条目的路由名下 declared 系键
                  // 就地蒸发，否则重开编辑器被 own-details 分支重新加回行（重进卡片
                  // 重挂载重拉才消失）。adapter / pi-ai 系详情由剪除函数自己保住。
                  var keptIds: string[] = []
                  for (var k = 0; k < models.length; k += 1) keptIds.push(models[k].id)
                  var next: AnyRecord = pruneDeclaredDetails(
                    prev as unknown as Record<string, ModelDetail>,
                    account.id,
                    keptIds,
                  ) as unknown as AnyRecord
                  for (var i = 0; i < models.length; i += 1) {
                    var entry = models[i]
                    var qualified = detailKeyOf(account.id, entry.id)
                    var existing = next[qualified]
                    var merged: AnyRecord = existing !== undefined && existing !== null && typeof existing === 'object'
                      ? { ...(existing as AnyRecord) }
                      : { id: entry.id, provider: account.id }
                    if (entry.name !== undefined) merged.name = entry.name
                    if (entry.contextWindow !== undefined) merged.contextWindow = entry.contextWindow
                    if (entry.maxTokens !== undefined) merged.maxTokens = entry.maxTokens
                    if (Array.isArray(entry.input)) {
                      merged.input = entry.input
                      // 能力徽标读的是 vision/video 布尔，不是 input 数组——保存后就地按声明
                      // 重算（与宿主 withDeclaredModels 同语义）。详情索引只在页面挂载时拉一次
                      //（effect 依赖 []），漏了这两行，勾/取消勾选要整页刷新才显示（用户报）
                      merged.vision = entry.input.indexOf('image') !== -1
                      merged.video = entry.input.indexOf('video') !== -1
                    }
                    // reasoning 三态照声明：勾了 true、取消了也要写 false——只写 true 时
                    // 「取消勾选」保存后徽标永远不灭（详情索引不重拉，本地合并是唯一事实源）
                    if (entry.reasoning !== undefined) merged.reasoning = entry.reasoning === true
                    var existingSource = (existing as AnyRecord | undefined)?.source
                    if (existingSource === undefined || existingSource === 'declared') merged.source = 'declared'
                    next[qualified] = merged as unknown as ModelDetail
                  }
                  return next
                })
                setCatalogGroups(function (prevGroups: AnyRecord[]) {
                  return prevGroups.map(function (group: AnyRecord) {
                    if (group.id !== account.id) return group
                    var catalogModels = Array.isArray(group.models) ? group.models : []
                    var merged: AnyRecord[] = []
                    for (var i = 0; i < models.length; i += 1) {
                      var entry = models[i]
                      var existing: AnyRecord | undefined
                      for (var j = 0; j < catalogModels.length; j += 1) {
                        if (catalogModels[j].id === entry.id) { existing = catalogModels[j] as AnyRecord; break }
                      }
                      merged.push({
                        id: entry.id,
                        name: entry.name !== undefined ? entry.name : (existing !== undefined ? existing.name : entry.id),
                        contextWindow: entry.contextWindow !== undefined ? entry.contextWindow : (existing !== undefined ? existing.contextWindow : undefined),
                      })
                    }
                    return { id: group.id, name: group.name, models: merged } as AnyRecord
                  })
                })
                // plan 快照同步乐观更新（用户 10-12 报）：保存后立即把新清单写进本地
                // plan——编辑器重开不必等宿主秒级慢刷新（/plan/status 强制刷新要实查
                // 全部配额接口）。此前只有 details/目录做了本地覆盖，declared 等慢刷新，
                // 竞速窗口内重开就会短暂显示陈旧形态（加的未勾选 / 删的仍在）再自动纠正；
                // 乐观更新后三层本地状态即时一致，慢刷新到达只是确认同值。
                setPlan(function (prev: AnyRecord) {
                  if (prev === null || prev === undefined || !Array.isArray(prev.accounts)) return prev
                  return {
                    ...prev,
                    accounts: prev.accounts.map(function (row: AnyRecord) {
                      return row.id === account.id ? { ...row, models: models } : row
                    }),
                  }
                })
                // 清单变了：重拉余额/路由元信息 + 模型目录 + 预设
                onProviderAdded()
              },
              onClose: function () {
                // 保存后折叠清单框并退出编辑态：下次展开先回到清单页
                setOpenMap(function (prev: AnyRecord) {
                  var next = withKey(prev, account.id + ':models', false)
                  return withKey(next, account.id + ':models-edit', false)
                })
              },
            }))
          } else if (modelsOpen) {
            // 清单页：目录（服务端）为骨架的当前生效模型，悬浮显示 Cherry 式详情卡
            var mListRows = []
            // 列标题：与模型行同一套列宽类，保证严格对齐
            mListRows.push(
              react.createElement(
                'div',
                { className: 'pv_mHeadRow', key: 'm-colhead' },
                react.createElement('span', { className: 'pv_mId', style: { fontFamily: 'inherit' } }, t('prov.modelId')),
                react.createElement('span', { className: 'pv_mCaps' }, t('prov.caps')),
                react.createElement('span', { className: 'pv_mCtx' }, t('prov.ctx')),
                react.createElement('span', { className: 'pv_mMax' }, t('cap.maxTokens')),
              ),
            )
            for (var m = 0; m < models.length; m += 1) {
              mListRows.push(modelRow(models[m], account, detailsById))
            }
            // 列表区：分割线上边缘贯穿模型框
            mBoxRows.push(react.createElement('div', { className: 'pv_mList', key: 'm-list' }, mListRows))
            if (account.deletable === true) {
              // 可编辑路由：清单页给「编辑模型」入口，点击整框切换到勾选编辑器
              mBoxRows.push(
                react.createElement(
                  'div',
                  { className: 'pv_mEditRow', key: 'm-edit-row' },
                  react.createElement('button', {
                    type: 'button',
                    className: 'pv_action',
                    style: { marginLeft: '0' },
                    title: '打开逐模型清单编辑：勾选 / 添加 / 删除，点「保存」后写进 settings.yaml',
                    onClick: function () {
                      setOpenMap(function (prev: AnyRecord) { return withKey(prev, account.id + ':models-edit', true) })
                    },
                  }, '编辑模型'),
                ),
              )
            }
          }
          bodyRows.push(react.createElement('div', { className: 'pv_mBox', key: 'mbox' }, mBoxRows))
        }
        // 告警不再在展开体平铺（用户 09-24 晚批注「统一处理」）：err/warn/note 三类一律
        // 走 headlineChips 的短标签 chip + hover 全文（err→查询失败 / warn→凭据告警 /
        // note→账户不可用），收起态与展开态看到的都是同一行 chips。
      }

      var linkUrl = typeof account.websiteUrl === 'string' && account.websiteUrl !== ''
        ? account.websiteUrl
        : (typeof account.baseUrl === 'string' && account.baseUrl !== '' ? account.baseUrl : undefined)

      cards.push(
        react.createElement(
          'div',
          { className: 'pv_pc' + (expanded ? ' pv_pcOpen' : ''), key: account.id },
          react.createElement(
            'div',
            { className: 'pv_pcTop' },
            react.createElement(
              'div',
              { className: 'pv_pcMain' },
            // 第一行：绿点 + 名称 + 等级 + 网页图标——对齐官方插件卡头部
            react.createElement(
              'div',
              {
                className: 'pv_pcHead',
                role: 'button',
                tabIndex: 0,
                'aria-expanded': expanded ? 'true' : 'false',
                onClick: function () { toggle(account.id) },
                onKeyDown: function (ev: KeyboardEvent) {
                  if (ev && (ev.key === 'Enter' || ev.key === ' ')) {
                    if (typeof ev.preventDefault === 'function') ev.preventDefault()
                    toggle(account.id)
                  }
                },
              },
              react.createElement(
                'span',
                { className: 'pv_pcLead' },
                react.createElement(
                  'span',
                  { className: 'pv_pcLeadRow' },
                  react.createElement('span', { className: dotClass(account) }),
                  react.createElement('span', { className: 'pv_pcName' }, shortName(account)),
                  linkUrl === undefined
                    ? null
                    : react.createElement('a', {
                        className: 'pv_pcWeb',
                        href: linkUrl,
                        target: '_blank',
                        rel: 'noreferrer',
                        title: tf('prov.openSite', { url: linkTextOf(linkUrl) }),
                        onClick: function (event: MouseEvent) {
                          if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
                        },
                      }, '↗'),
                ),
              ),
            ),
            // 第二行：余量摘要左对齐；右侧 刷新时间｜刷新｜删除
            react.createElement(
              'div',
              { className: 'pv_pcMeta' },
              chipEls,
              react.createElement(
                'span',
                { className: 'pv_metaActs' },
                account.fetchedAt === undefined
                  ? null
                  : react.createElement(
                      'span',
                      { className: 'pv_fresh', title: tf('prov.lastRefresh', { time: String(account.fetchedAt).slice(11, 19) }) },
                      '◷ ' + relativeTime(account.fetchedAt),
                    ),
                account.deletable === true
                  ? react.createElement(
                      'button',
                      {
                        type: 'button',
                        className: 'pv_iconBtn',
                        title: '删除这个 provider（会先弹出确认，列清要删的配置与密钥）',
                        onClick: function () {
                          setDelError(null)
                          setDelTarget(account)
                        },
                      },
                      '✕',
                    )
                  : null,
              ),
            ),
            ),
            // 箭头列：只在「标题+余量」区域垂直居中（分割线上方），点击展开/收起
            react.createElement(
              'div',
              {
                className: 'pv_pcCaretCol',
                title: expanded ? t('prov.collapse') : t('prov.expand'),
                onClick: function () { toggle(account.id) },
              },
              caretSvg(expanded),
            ),
          ),
          // 告警已全部 chip 化（用户 09-24 晚批注「统一处理」）：短标签在 pv_pcMeta 的
          // chips 行里，全文只在 title hover——没有独立的告警行槽位了。
          // 展开体：分割线上边缘贯穿整卡
          expanded ? react.createElement('div', { className: 'pv_pcBody' }, bodyRows) : null,
        ),
      )
    })(accounts[i])
  }
  if (cards.length === 0) {
    cards.push(
      react.createElement('div', { className: 'pv_line', key: '__none' }, String(plan !== null && plan.error !== undefined ? plan.error : t('prov.none'))),
    )
  }

  // 页内二级标签：Provider（配置的 provider 卡片）/ pi-ai 桥接
  var tabProviders = react.createElement(
    'button',
    { type: 'button', className: 'pv_tab' + (tab === 'providers' ? ' pv_tabOn' : ''), onClick: function () { setNote(null); setTab('providers') } },
    t('tabProviders'),
  )
  var tabBridge = react.createElement(
    'button',
    { type: 'button', className: 'pv_tab' + (tab === 'bridge' ? ' pv_tabOn' : ''), onClick: function () { setNote(null); setTab('bridge') } },
    t('bridge.tab'),
  )
  return react.createElement(
    'div',
    { className: 'pv_stack' },
    react.createElement('div', { className: 'pv_tabs' }, tabProviders, tabBridge),
    // 提示行放在标签栏正下方，两个标签页都看得见。此前它的唯一渲染位在桥接页 body 里：
    // 服务商页的校验失败/保存结果/导出结果全都「点了没反应」，还会漏到桥接页冒出一句没来由的话
    !note ? null : react.createElement('div', { className: 'plan_note pv_pageNote' }, note),
    // 三个分支各带不同 key：React 真实环境里条件分支两边同为 div 时会复用同一个 DOM 节点、
    // 只改 className——pv_pc 的 transition:border-color .16s 会在已有节点上触发，边框色从
    // 初始 currentColor（近黑）过渡到浅灰，肉眼就是「边框先变黑 ~0.2s 再恢复」的闪烁
    // （本地版 issue：桥接页边框变黑）。不同 key 强制卸载重建，新节点带最终 class 插入，
    // transition 不会在插入帧触发，首帧即浅灰。
    tab === 'bridge'
      ? react.createElement(
          'div',
          { className: 'pv_pc', key: 'pane-bridge' },
          react.createElement('div', { className: 'pv_pcBody', style: { borderTop: '0', padding: '10px 18px', justifyContent: 'center' } },
            bridgeLines,
            // status 还在加载时给一行占位：卡壳常在、内容原位填充，避免「空框先出现、数据到了内容再蹦出来」的闪烁
            status === null
              ? react.createElement('div', { className: 'pv_line', key: 'loading' },
                  react.createElement('span', { className: 'pv_spin' }, '↻'),
                  react.createElement('span', null, t('bridge.loading')),
                )
              : null),
        )
      : // 用量快照不再阻塞界面（用户批注）：provider 界面立即渲染——名单先从本地路由表
        // 出骨架卡，用量 chips / 告警 / 掩码等富字段等 /plan/status 到货后异步补齐
        react.createElement(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '10px' }, key: 'pane-providers' },
            // 工具行：添加 provider（收起态全宽虚线按钮）｜刷新全部（用户 11-25 需求：
            // 原先每卡一颗 ↻，现统一成一次批量实查——/plan/status?refresh=1 宿主实查
            // 全部账户。添加面板展开时它自带整卡，刷新按钮让位隐藏）
            react.createElement(
              'div',
              { className: 'pv_tools', key: 'tools' },
              react.createElement('div', { className: 'pv_toolsMain' },
                react.createElement(AddProviderPanel, {
                  presets: presets,
                  open: addPanelOpen,
                  onAdded: onProviderAdded,
                  // 打开添加面板时收起所有已展开的 provider 卡（编辑面互斥，用户批注）
                  onOpenChange: changeAddPanelOpen,
                  details: detailsById,
                }),
              ),
              addPanelOpen
                ? null
                : react.createElement(
                    'button',
                    {
                      type: 'button',
                      className: 'pv_refreshAll',
                      disabled: planRefreshing === true,
                      title: planRefreshing === true ? t('prov.refreshing') : t('prov.refreshAllTip'),
                      onClick: function () { refreshAll() },
                    },
                    react.createElement('span', { className: 'pv_rfIcon' + (planRefreshing === true ? ' pv_spin' : '') }, '↻'),
                    ' ' + t('prov.refreshAll'),
                  ),
            ),
            cards,
          ),
    toast === null
      ? null
      : react.createElement(
          'div',
          { className: 'pv_toast ' + (toast.ok === true ? 'pv_toastOk' : 'pv_toastFail') },
          toast.text,
        ),
    // 删除确认弹层（本地版 issue #3）：遮罩 + 代价清单 + 危险按钮
    delTarget === null
      ? null
      : react.createElement(DeleteProviderModal, {
          account: delTarget,
          busy: delBusy,
          error: delError,
          onExport: function () { if (delTarget !== null) exportRoute(delTarget) },
          onCancel: function () {
            if (delBusy === true) return
            setDelTarget(null)
            setDelError(null)
          },
          onConfirm: function () { if (delTarget !== null) removeProvider(delTarget) },
        }),
  )
}
