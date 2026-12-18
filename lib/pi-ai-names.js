import { activePiAiRoot } from "./bridge.js";
import { createRequire } from "node:module";
import { readdirSync } from "node:fs";
import { join } from "node:path";
//#region src/pi-ai-names.ts
/**
* pi-ai 注册表元信息读取：provider id → pi-ai 自己的 name / 官方默认端点 baseUrl / 缺省协议。
*
* 原则是「元信息一律用 pi-ai 的，我们不另起」：调 pi-ai 包导出的 *Provider() 工厂
* 拿数据，和 pi-ai 自己展示/内部用的是同一个数据源。同步实现（createRequire，
* dsh 跑在 Node 22+，require(esm) 可用），带按根目录缓存——updater 换版本后根目录
* 变化，缓存自然失效。显式传 root（测试用）时同样按根隔离。
*/
/** 按根目录缓存：name / baseUrl / api 一趟工厂调用全拿，names 视图就地派生。 */
let cache;
function readMetas(root) {
	if (root === void 0) return /* @__PURE__ */ new Map();
	if (cache !== void 0 && cache.root === root) return cache.metas;
	const metas = /* @__PURE__ */ new Map();
	const dir = join(root, "dist", "providers");
	let files;
	try {
		files = readdirSync(dir);
	} catch {
		return /* @__PURE__ */ new Map();
	}
	const require = createRequire(join(root, "package.json"));
	for (const file of files) {
		if (!file.endsWith(".js") || file.endsWith(".models.js") || file === "all.js") continue;
		const id = file.slice(0, -3);
		try {
			const mod = require(join(dir, file));
			const factory = Object.values(mod).find((value) => typeof value === "function" && /Provider$/.test(value.name));
			if (factory === void 0) continue;
			const provider = factory();
			const name = typeof provider["name"] === "string" && provider["name"] !== "" ? provider["name"] : void 0;
			const baseUrl = typeof provider["baseUrl"] === "string" && provider["baseUrl"] !== "" ? provider["baseUrl"] : void 0;
			let api;
			const models = [];
			try {
				const listed = typeof provider["getModels"] === "function" ? provider["getModels"]() : void 0;
				if (Array.isArray(listed)) for (const rawModel of listed) {
					if (rawModel === null || typeof rawModel !== "object") continue;
					const entry = rawModel;
					const modelId = typeof entry["id"] === "string" && entry["id"] !== "" ? entry["id"] : void 0;
					const modelApi = typeof entry["api"] === "string" && entry["api"] !== "" ? entry["api"] : void 0;
					const modelBaseUrl = typeof entry["baseUrl"] === "string" && entry["baseUrl"] !== "" ? entry["baseUrl"] : void 0;
					if (modelId !== void 0) models.push({
						id: modelId,
						api: modelApi,
						baseUrl: modelBaseUrl
					});
					if (api === void 0 && modelApi !== void 0) api = modelApi;
				}
			} catch {}
			metas.set(id, {
				name,
				baseUrl,
				api,
				models
			});
		} catch {}
	}
	cache = {
		root,
		metas
	};
	return metas;
}
/** pi-ai 注册表全量 id → 元信息。读不到时返回空 Map（调用方自行兜底）。 */
function piAiMetas(root) {
	return readMetas(root ?? activePiAiRoot());
}
/** 单个 provider 的 pi-ai 注册名，读不到返回 undefined。 */
function piAiName(id, root) {
	return piAiMetas(root ?? activePiAiRoot()).get(id)?.name;
}
/** 单个 provider 的官方默认端点元信息；目录里没有这个 id 返回 undefined（不硬猜）。 */
function piAiProviderEndpoint(id, root) {
	const meta = piAiMetas(root ?? activePiAiRoot()).get(id);
	return meta === void 0 ? void 0 : {
		baseUrl: meta.baseUrl,
		api: meta.api
	};
}
/** 路由声明的模型 id（`models: [{ id }]`）；没声明或读不出返回 undefined（= 服务目录全量）。 */
function declaredModelIds(route) {
	if (!Array.isArray(route.models) || route.models.length === 0) return void 0;
	const ids = [];
	for (const raw of route.models) {
		if (raw === null || typeof raw !== "object") continue;
		const id = raw["id"];
		if (typeof id === "string" && id !== "") ids.push(id);
	}
	return ids.length > 0 ? ids : void 0;
}
function trimBase(value) {
	return value.replace(/\/+$/, "");
}
/** 协议族：只看清单路径与鉴权形状；openai-completions/responses 共用同一份 GET /models。 */
function endpointFamily(api) {
	if (api === "anthropic-messages") return "anthropic";
	if (api === "google-generative-ai") return "google";
	if (api === "openai-completions" || api === "openai-responses") return "openai";
	return api;
}
/** 路由没写 api 时用哪个协议做单端点解析：声明的模型证据 → 工厂缺省协议。 */
function defaultApiFor(meta, route) {
	if (typeof route.api === "string" && route.api !== "") return route.api;
	if (meta === void 0) return void 0;
	const declared = declaredModelIds(route);
	if (declared !== void 0) for (const id of declared) {
		const api = meta.models.find((model) => model.id === id)?.api;
		if (api !== void 0) return api;
	}
	return meta.api;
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
function resolveRouteEndpoints(route, root) {
	const meta = piAiMetas(root ?? activePiAiRoot()).get(route.id);
	const explicitBase = typeof route.baseURL === "string" && route.baseURL !== "" ? trimBase(route.baseURL) : "";
	const explicitApi = typeof route.api === "string" && route.api !== "" ? route.api : void 0;
	if (explicitBase !== "") {
		const api = explicitApi ?? defaultApiFor(meta, route);
		return [{
			base: explicitBase,
			isAnthropic: api === "anthropic-messages",
			api
		}];
	}
	if (meta === void 0) return [];
	const declared = declaredModelIds(route);
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	const add = (api, rawBase) => {
		if (api === void 0 || api === "" || rawBase === void 0 || rawBase === "") return;
		const base = trimBase(rawBase);
		const key = endpointFamily(api) + " " + base;
		if (seen.has(key)) return;
		seen.add(key);
		out.push({
			base,
			isAnthropic: api === "anthropic-messages",
			api
		});
	};
	for (const model of meta.models) {
		if (declared !== void 0 && !declared.includes(model.id)) continue;
		add(explicitApi ?? model.api ?? meta.api, model.baseUrl ?? meta.baseUrl);
	}
	if (out.length === 0) add(explicitApi ?? meta.api, meta.baseUrl);
	return out;
}
/**
* 「测试」端点解析（/provider/test-model 用）：
*   - 路由显式写了 baseURL：照用它（只去尾斜杠），协议按显式 api / 该模型目录协议；
*   - 没写 baseURL：先按测试的那个模型在目录里的条目继承端点（模型自带 baseUrl/api），
*     再回退 pi-ai 工厂的官方默认端点；两者都没有才返回 undefined，调用方如实回报；
*   - 不传 modelId 时取 {@link resolveRouteEndpoints} 继承到的第一条端点。
*/
function resolveTestEndpoint(route, root, modelId) {
	const meta = piAiMetas(root ?? activePiAiRoot()).get(route.id);
	const explicitBase = typeof route.baseURL === "string" && route.baseURL !== "" ? trimBase(route.baseURL) : "";
	const explicitApi = typeof route.api === "string" && route.api !== "" ? route.api : void 0;
	const model = modelId !== void 0 && modelId !== "" && meta !== void 0 ? meta.models.find((entry) => entry.id === modelId) : void 0;
	if (explicitBase !== "") {
		const api = explicitApi ?? model?.api ?? defaultApiFor(meta, route);
		return {
			base: explicitBase,
			isAnthropic: api === "anthropic-messages",
			api
		};
	}
	if (meta === void 0) return void 0;
	if (model !== void 0) {
		const api = explicitApi ?? model.api ?? meta.api;
		const base = model.baseUrl ?? meta.baseUrl;
		if (api !== void 0 && api !== "" && base !== void 0 && base !== "") return {
			base: trimBase(base),
			isAnthropic: api === "anthropic-messages",
			api
		};
	}
	return resolveRouteEndpoints(route, root)[0];
}
//#endregion
export { piAiMetas, piAiName, piAiProviderEndpoint, resolveRouteEndpoints, resolveTestEndpoint };
