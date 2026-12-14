// 目录 RPC 的方法名与回退链（对应 src/client/data.ts 的 loadModelCatalog）。
//
// 0.3.0 起官方把目录查询从 `sessionController` 的 `session/modelCatalog` 挪到
// `modelController` 的 `models/catalog`；旧内核只有旧名。客户端两种内核都要能用：
//   1. 新内核：只打 `/api/models/catalog`，解码 `{ groups, default }`；
//   2. 旧内核：第一个请求 404（connection 回纯文本 "not found"），自动退回
//      `session/modelCatalog`，并把方法名记住——第二次调用不再白打一次错请求。
//
// 走 lib/client.js（浏览器端单文件产物），用假 fetch + 假 __ModuleLoader__；
// 每次 loadClient 重新求值整份 bundle，模块级状态（catalogMethod）因此是干净的。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = readFileSync(join(root, 'lib', 'client.js'), 'utf8')

let failures = 0
function check(name, cond, extra) {
  console.log((cond ? '  ok ' : 'FAIL ') + name + (cond === true || extra === undefined ? '' : `  ← ${extra}`))
  if (!cond) failures += 1
}

const CATALOG = { groups: [{ id: 'opencode-go', name: 'OpenCode Go', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', reasoning: { efforts: [{ id: 'max' }], defaultEffort: 'max' } }] }], default: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' } }
const ENVELOPE = JSON.stringify({ type: 'server-response', result: { ok: true, value: CATALOG } })

/** 重新求值 lib/client.js，返回它的导出表。fetchImpl 会被 data 层当作全局 fetch。 */
function loadClient(fetchImpl) {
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
    fetchImpl,
    () => 0,
  )
  return captured.factory((name) => (name === 'react' ? reactStub : {}))
}

function jsonResponse(body) {
  return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }))
}

// ---- 1. 新内核：只打 models/catalog ----
{
  const urls = []
  const lib = loadClient((url) => {
    urls.push(String(url))
    return jsonResponse(ENVELOPE)
  })
  const catalog = await lib.loadModelCatalog()
  check('新内核只打 /api/models/catalog', JSON.stringify(urls) === JSON.stringify(['/api/models/catalog']), JSON.stringify(urls))
  check('新内核目录分组解码正确', catalog.groups.length === 1 && catalog.groups[0].id === 'opencode-go', JSON.stringify(catalog.groups))
  check('新内核模型与推理档位解码正确', catalog.groups[0].models[0].id === 'deepseek-v4.1-flash' && catalog.groups[0].models[0].reasoning.efforts[0] === 'max')
  check('新内核 default 解码正确', catalog.default.provider === 'opencode-go' && catalog.default.model === 'deepseek-v4.1-flash')
}

// ---- 2. 旧内核：404 "not found" → 退回 session/modelCatalog ----
{
  const urls = []
  const lib = loadClient((url) => {
    urls.push(String(url))
    if (String(url) === '/api/models/catalog') return Promise.resolve(new Response('not found', { status: 404 }))
    return jsonResponse(ENVELOPE)
  })
  const catalog = await lib.loadModelCatalog()
  check('旧内核先试新名再退旧名', JSON.stringify(urls) === JSON.stringify(['/api/models/catalog', '/api/session/modelCatalog']), JSON.stringify(urls))
  check('旧内核目录仍然解得出来', catalog.groups[0].id === 'opencode-go')
  urls.length = 0
  const again = await lib.loadModelCatalog()
  check('回退后记住旧名，第二次不再试探', JSON.stringify(urls) === JSON.stringify(['/api/session/modelCatalog']), JSON.stringify(urls))
  check('第二次结果一致', again.groups[0].models[0].id === 'deepseek-v4.1-flash')
}

// ---- 3. 两条都失败：报目录错误，不静默空目录 ----
{
  const lib = loadClient((url) => {
    if (String(url) === '/api/models/catalog') return Promise.resolve(new Response('not found', { status: 404 }))
    return jsonResponse(JSON.stringify({ type: 'server-response', result: { ok: false, error: { code: 'gateway/not-found', message: 'unknown method' } } }))
  })
  let message
  try {
    await lib.loadModelCatalog()
  } catch (error) {
    message = error instanceof Error ? error.message : String(error)
  }
  check('两条方法都失败时抛错（不返回空目录）', typeof message === 'string' && message.includes('gateway/not-found'), message)
}

console.log(failures === 0 ? '\n目录 RPC 测试全部通过' : `\n${failures} 个失败`)
process.exit(failures === 0 ? 0 : 1)
