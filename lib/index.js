import { asRecord, readNumber, readString } from "./types.js";
import { fetchAvailableModels, fetchAvailableModelsFromEndpoints } from "./available-models.js";
import { activePiAiRoot, hostPiAiRoot, loadBridge, piAiNeedsRestart, readPiAiPreference, readVendorStatus, removeTree, safeInstalledVersions, safeRootDir, setPiAiPreference, vendorDir } from "./bridge.js";
import { configAccessKind, mergeBridgeProviders, readBaseProviders, readUserProviders, volatileProvidersConfig } from "./kernel-compat.js";
import { enrichModelDetails, loadModelDetails, withAdapterModels, withDeclaredModels } from "./model-details.js";
import { checkAndUpdate } from "./updater.js";
import { piAiProviderEndpoint, resolveRouteEndpoints, resolveTestEndpoint } from "./pi-ai-names.js";
import { labelOf, providerRoutes, websiteOf } from "./routes.js";
import { account } from "./adapters/shared.js";
import { findAdapter } from "./adapters/registry.js";
import { presetsWithMeta } from "./provider-presets.js";
import { findSharedCredentials } from "./credential-check.js";
import { OFFICIAL_ACCOUNT_ID, accountRowFromBalance } from "./official-account.js";
import Schema from "@deepseek-ai/schemastery";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
//#region src/index.ts
/**
* dsh-llm-provider 宿主端。
*
* 两件事：
*   1. LLM 桥接（src/bridge.ts + src/updater.ts）：把官方 llm-pi-ai 适配器跑在选中的
*      pi-ai 上——拨「启用最新版 pi-ai」开关时是安全区里下载的最新版（上游出新模型
*      不用等 dsh 发版），开关关闭（缺省）时是 DSH 自带那份。内置的
*      llm-pi-ai 行由 cordis.patch.yml 禁用，本插件完全接管（settings 的
*      llm-pi-ai 段、Web Models 设置页、模型选择器行为都不变）。
*   2. 计费接口（src/adapters/）：按 provider 查额度/余额，挂在
*      GET /plan/status；适配器各自独立文件，node lib/adapters/run.js 可单独跑测。
*
* 之所以用自建 HTTP 路由而不是官方的 Typert Remote：那套生成器是给 dsh 单体仓库写的
* （只认 <root>/packages/ 下的包、装饰器来源必须在已注册包里），单包插件走不通。
* 自建路由和 GUI 同源，浏览器端直接 fetch。
*
* **边界：插件启动不碰宿主的东西。** 对 dsh 安装目录、settings.yaml、credentials 一律
* 只读；写只发生在三处——插件自己的 vendor/ 目录（桥接副本）、安全区
* `$DSH_HOME/llm-provider-bridge/`（下载的 pi-ai，只在用户拨开关时），以及用户在界面上
* 显式操作时（添加/删除 provider、拨 pi-ai 开关）。
*/
/** 桥接装载在模块加载期完成（loader 要同步读 Config）。失败则退化为纯计费模式。 */
const bridge = loadBridge();
const name = "provider";
/** 本插件版本（读 package.json）：替插件调用官方 Remote 服务时充当 client 身份。 */
const PLUGIN_VERSION = (() => {
	try {
		return String(asRecord(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")))["version"] ?? "0.0.0");
	} catch {
		return "0.0.0";
	}
})();
const inject = ["llm", "webServer"];
const Config = bridge.ok ? bridge.plugin.Config : Schema.object({});
/**
* 保存校验是不是由**桥接副本**在做：plain 语义下 bridge.plugin.apply 成功接管了 llm-pi-ai，
* 严格校验用的目录就是桥接选中的那份 pi-ai（activePiAiRoot）；volatile（内核原生接管）与
* 桥接不可用时，校验归原生官方 llm-pi-ai，目录是宿主自带那份（hostPiAiRoot）。
* /provider/models 下发的 hostCatalog/hostProtocols 必须跟校验同源，否则客户端拿错目录
* 做保存前拦截（用户 12-08：目录里明明有的模型被拦「目录外」）。
*/
let bridgeApplied = false;
function apply(ctx, config) {
	/** 拿宿主服务：ctx.get(name) 与 ctx.name 两种写法都支持，这里统一。 */
	const service = (serviceName) => ctx.get?.(serviceName) ?? ctx[serviceName];
	const logger = typeof ctx.logger === "function" ? ctx.logger("provider") : void 0;
	const webServer = ctx["webServer"];
	const access = bridge.ok ? configAccessKind(bridge.plugin) : "unknown";
	if (bridge.ok) {
		if (access === "volatile") logger?.info?.("native llm-pi-ai handles adapter registration on this kernel; billing/management only");
		else if (access === "plain") try {
			bridge.plugin.apply(ctx, config);
			bridgeApplied = true;
		} catch (error) {
			bridgeApplied = false;
			logger?.warn?.(`llm bridge apply 失败，退化为纯计费模式：${error instanceof Error ? error.message : String(error)}`);
		}
		else logger?.warn?.("llm bridge 配置语义无法识别，跳过桥接（额度查询不受影响）");
		logger?.info?.(`llm bridge active on pi-ai ${bridge.piAiVersion}`);
		if (bridge.repairedFiles > 0) logger?.warn?.(`检测到插件管理的 pi-ai 缺文件，已用本地安全副本补回 ${bridge.repairedFiles} 个文件`);
	} else logger?.warn?.(`llm bridge 不可用，退化为纯计费模式：${bridge.error}`);
	async function resolveKey(apiKeyEnv) {
		if (typeof apiKeyEnv !== "string" || apiKeyEnv === "") return {
			key: void 0,
			configured: false,
			reason: "未配置 apiKeyEnv"
		};
		const credentials = service("credentials");
		if (credentials === void 0 || typeof credentials.resolve !== "function") return {
			key: void 0,
			configured: false,
			reason: "credentials 服务不可用"
		};
		try {
			const resolved = await credentials.resolve(apiKeyEnv);
			const key = typeof resolved === "string" ? resolved : readString(asRecord(resolved)["value"]);
			if (key === void 0) return {
				key: void 0,
				configured: false,
				reason: `${apiKeyEnv} 没有值`
			};
			return {
				key,
				configured: true,
				reason: void 0
			};
		} catch (error) {
			return {
				key: void 0,
				configured: false,
				reason: `${apiKeyEnv} 解析失败：${messageOf(error)}`
			};
		}
	}
	/**
	* 查一个 provider 路由的额度。
	* @param route - 来自 {@link providerRoutes}。
	* @param credentials - 收集 `{provider, ref, value}` 供凭据体检比对；值不外传。
	*/
	async function accountOf(route, credentials) {
		const providerId = route.id;
		const displayName = route.label ?? labelOf(providerId);
		const websiteUrl = websiteOf(providerId);
		const baseUrl = typeof route.baseURL === "string" && route.baseURL !== "" ? route.baseURL : void 0;
		const consoleCookieRef = providerId.toUpperCase().replace(/[^A-Z0-9]/g, "_") + "_CONSOLE_COOKIE";
		let consoleCookie;
		if (consoleCookieRef !== "" && consoleCookieRef !== route.apiKeyEnv) {
			const consoleResolved = await resolveKey(consoleCookieRef);
			if (consoleResolved.configured && consoleResolved.key !== void 0) consoleCookie = consoleResolved.key;
		}
		const adapter = findAdapter(providerId, baseUrl);
		const queryConfigNeeded = adapter?.queryConfigNeeded?.(baseUrl) === true;
		const routeMeta = {
			api: route.api,
			apiKeyEnv: route.apiKeyEnv,
			models: route.models,
			consoleCookieRef,
			consoleCookieConfigured: consoleCookie !== void 0,
			queryConfigNeeded
		};
		const credential = await resolveKey(route.apiKeyEnv);
		const keyHint = credential.configured ? maskKey(credential.key) : void 0;
		const fetchedAt = (/* @__PURE__ */ new Date()).toISOString();
		if (credential.configured && credential.key !== void 0) credentials.push({
			provider: providerId,
			ref: route.apiKeyEnv,
			value: credential.key
		});
		if (adapter === void 0) return {
			...routeMeta,
			id: providerId,
			displayName,
			kind: "unknown-provider",
			authConfigured: credential.configured,
			baseUrl,
			balances: [],
			windows: [],
			fetchedAt,
			websiteUrl,
			keyHint,
			deletable: route.source === "llm-pi-ai",
			note: "认不出这个 provider 的额度接口；在 src/adapters/ 加一个适配器并在 registry.ts 注册即可"
		};
		if (adapter.id === "qwen-unsupported") {
			const result = await adapter.query({
				id: providerId,
				displayName,
				key: void 0,
				baseUrl,
				extras: {}
			});
			if (result.websiteUrl === void 0) result.websiteUrl = websiteUrl;
			if (result.keyHint === void 0) result.keyHint = keyHint;
			if (result.deletable === void 0) result.deletable = route.source === "llm-pi-ai";
			result.membership = void 0;
			return {
				...routeMeta,
				...result
			};
		}
		if (!credential.configured) return {
			...routeMeta,
			id: providerId,
			displayName,
			kind: "quota",
			authConfigured: false,
			baseUrl,
			balances: [],
			windows: [],
			error: credential.reason,
			fetchedAt,
			websiteUrl,
			keyHint,
			deletable: route.source === "llm-pi-ai"
		};
		try {
			const result = await adapter.query({
				id: providerId,
				displayName,
				key: credential.key,
				baseUrl,
				extras: {
					consoleCookie,
					consoleCookieRef
				}
			});
			if (result.websiteUrl === void 0) result.websiteUrl = websiteUrl;
			if (result.keyHint === void 0) result.keyHint = keyHint;
			if (result.deletable === void 0) result.deletable = route.source === "llm-pi-ai";
			result.membership = void 0;
			return {
				...routeMeta,
				...result
			};
		} catch (error) {
			return {
				...routeMeta,
				id: providerId,
				displayName,
				kind: "quota",
				authConfigured: true,
				baseUrl,
				balances: [],
				windows: [],
				error: messageOf(error),
				fetchedAt,
				websiteUrl,
				keyHint,
				deletable: route.source === "llm-pi-ai"
			};
		}
	}
	/**
	* 官方账号（deepseek-account）的额度行。
	*
	* 和 pi-ai 路由的本质差别：这条路由没有 apiKeyEnv，凭据在内核账号平台的登录态
	* （grant）里，所以余额不走适配器层（resolveKey 必空），而是调 kernel 的
	* deepseekAccount 服务（dsh-deepseek-account-platform，account-controller 同源）的
	* getBalance。服务缺席（老内核 / 组件未装）、未登录 → undefined，快照里就没有这一行。
	*/
	async function officialAccountRow() {
		let platform;
		try {
			platform = service("deepseekAccount");
		} catch {
			return;
		}
		if (platform === void 0 || typeof platform.getBalance !== "function") return void 0;
		const fetchedAt = (/* @__PURE__ */ new Date()).toISOString();
		let usageUrl;
		try {
			const links = asRecord(asRecord(await platform.getState?.())["links"]);
			if (typeof links["usageUrl"] === "string") usageUrl = links["usageUrl"];
		} catch {}
		try {
			const client = {
				version: PLUGIN_VERSION,
				locale: "zh-CN",
				timezoneOffsetSeconds: (/* @__PURE__ */ new Date()).getTimezoneOffset() * 60
			};
			return accountRowFromBalance(await platform.getBalance(client), fetchedAt, usageUrl);
		} catch (error) {
			return account(OFFICIAL_ACCOUNT_ID, "DeepSeek Account", "quota", {
				error: messageOf(error),
				fetchedAt,
				websiteUrl: usageUrl,
				deletable: false,
				pickerOnly: true
			});
		}
	}
	/** 额度接口不该被菜单开关打成串流请求，60 秒内复用同一份结果。 */
	const CACHE_MS = 6e4;
	let cached;
	async function snapshot(force) {
		if (!force && cached !== void 0 && Date.now() - cached.at < CACHE_MS) return cached.value;
		const settings = service("settings");
		const llm = service("llm");
		const providers = [...providerRoutes(settings, llm).values()];
		const credentials = [];
		const settled = await Promise.all(providers.map((route) => accountOf(route, credentials)));
		const official = await officialAccountRow();
		if (providers.length === 0 && official === void 0) return {
			accounts: [],
			error: "没有发现可查额度的 provider：请在 $DSH_HOME/settings.yaml 的 llm-pi-ai.providers 里配置路由",
			fetchedAt: (/* @__PURE__ */ new Date()).toISOString()
		};
		const warnings = findSharedCredentials(credentials);
		const value = {
			accounts: [...settled, ...official === void 0 ? [] : [official]].map((account) => {
				const warning = warnings.find((entry) => entry.provider === account.id);
				return warning === void 0 ? account : {
					...account,
					credentialWarning: warning.message
				};
			}),
			fetchedAt: (/* @__PURE__ */ new Date()).toISOString()
		};
		cached = {
			at: Date.now(),
			value
		};
		return value;
	}
	const json = (res, code, payload) => {
		res.writeHead(code, {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store"
		});
		res.end(JSON.stringify(payload));
	};
	/**
	* 自建写路由的公共骨架：只收 POST、读 JSON body、按 providerId 找路由（找不到回 404），
	* handler 里抛出的错误统一回 500。refresh / remove / test 三个路由共用这一份。
	*/
	function writeRoute(handle, resolveSynthetic) {
		return (req, res) => {
			if (req.method !== "POST") {
				res.writeHead(405, { allow: "POST" });
				res.end();
				return;
			}
			let body = "";
			req.on("data", (chunk) => {
				body += String(chunk);
			});
			req.on("end", () => {
				(async () => {
					try {
						const parsed = asRecord(JSON.parse(body === "" ? "{}" : body));
						const providerId = parsed["providerId"];
						const routes = providerRoutes(service("settings"), service("llm"));
						const route = typeof providerId === "string" ? routes.get(providerId) : void 0;
						if (route === void 0) {
							const synthetic = resolveSynthetic !== void 0 && typeof providerId === "string" ? await resolveSynthetic(providerId) : void 0;
							if (synthetic === void 0) {
								json(res, 404, {
									ok: false,
									error: `没有发现这个 provider：${String(providerId)}`
								});
								return;
							}
							if (cached !== void 0) cached = {
								at: cached.at,
								value: {
									...cached.value,
									accounts: cached.value.accounts.map((entry) => entry.id === synthetic.id ? synthetic : entry)
								}
							};
							json(res, 200, {
								ok: synthetic.error === void 0 && synthetic.authConfigured !== false,
								account: synthetic
							});
							return;
						}
						await handle(route, parsed, res);
					} catch (error) {
						json(res, 500, {
							ok: false,
							error: messageOf(error)
						});
					}
				})();
			});
		};
	}
	/**
	* 读 POST 的 JSON body（空 body 当 `{}`）。解析失败 reject，调用方回 400。
	* 与 {@link writeRoute} 的区别：那条钉死了 providerId 语义，这是通用的。
	*/
	function readJsonBody(req) {
		return new Promise((resolve, reject) => {
			let body = "";
			req.on("data", (chunk) => {
				body += String(chunk);
			});
			req.on("end", () => {
				try {
					resolve(asRecord(JSON.parse(body === "" ? "{}" : body)));
				} catch (error) {
					reject(error instanceof Error ? error : new Error(String(error)));
				}
			});
		});
	}
	ctx.effect(() => webServer.register({
		kind: "exact",
		path: "/plan/status",
		handler: (req, res) => {
			(async () => {
				try {
					const force = typeof req.url === "string" && req.url.includes("refresh=1");
					json(res, 200, await snapshot(force));
				} catch (error) {
					logger?.warn?.(`plan status failed: ${messageOf(error)}`);
					json(res, 500, {
						accounts: [],
						error: messageOf(error)
					});
				}
			})();
		}
	}), "dsh-llm-provider: /plan/status route");
	ctx.effect(() => webServer.register({
		kind: "exact",
		path: "/provider/kernel-diag",
		handler: (_req, res) => {
			const settings = service("settings");
			const llm = service("llm");
			const keysOf = (value) => {
				const record = asRecord(value);
				return Object.keys(record);
			};
			const sectionRecord = (() => {
				try {
					return settings?.section?.("llm-pi-ai");
				} catch {
					return;
				}
			})();
			const getRecord = (() => {
				try {
					return settings?.get?.("llm-pi-ai");
				} catch {
					return;
				}
			})();
			/** 0.1.7+ 表单式读法：describe() 里 ns='llm-pi-ai' 那条的提供商 id 与层信息。 */
			const describeReport = (() => {
				if (typeof settings?.describe !== "function") return {
					available: false,
					providers: [],
					layers: []
				};
				try {
					const described = settings.describe({ redactSecrets: false });
					const form = (Array.isArray(described) ? described : []).map((row) => asRecord(row)).find((row) => row["ns"] === "llm-pi-ai");
					if (form === void 0) return {
						available: true,
						providers: [],
						layers: []
					};
					const layers = [];
					if (keysOf(asRecord(form["value"])["providers"]).length > 0) layers.push("value");
					if (keysOf(asRecord(form["user"])["providers"]).length > 0) layers.push("user");
					if (keysOf(asRecord(form["base"])["providers"]).length > 0) layers.push("base");
					return {
						available: true,
						providers: keysOf(asRecord(form["value"])["providers"]).length > 0 ? keysOf(asRecord(form["value"])["providers"]) : keysOf(asRecord(form["user"])["providers"]),
						layers
					};
				} catch (error) {
					return {
						available: true,
						providers: [],
						layers: [`throw:${messageOf(error)}`]
					};
				}
			})();
			let llmProviders = [];
			let llmConfigurable = [];
			try {
				llmProviders = (Array.isArray(llm?.listProviders?.()) ? llm.listProviders() : []).map((entry) => String(asRecord(entry)["id"]));
			} catch {}
			try {
				llmConfigurable = (Array.isArray(llm?.listConfigurableProviders?.()) ? llm.listConfigurableProviders() : []).map((entry) => String(asRecord(entry)["provider"]));
			} catch {}
			const effectiveRoutes = (() => {
				try {
					return [...providerRoutes(settings, llm).keys()];
				} catch {
					return [];
				}
			})();
			json(res, 200, {
				bridgeOk: bridge.ok,
				bridgeSource: bridge.ok ? bridge.piAiSource : void 0,
				configAccess: access,
				settings: {
					hasService: settings !== void 0,
					hasGet: typeof settings?.get === "function",
					hasSection: typeof settings?.section === "function",
					hasDescribe: typeof settings?.describe === "function",
					hasMutate: typeof settings?.mutate === "function",
					getYamlProviders: keysOf(asRecord(getRecord)["providers"]),
					sectionProviders: keysOf(asRecord(sectionRecord)["providers"]),
					describe: describeReport
				},
				effectiveRoutes,
				llm: {
					providers: llmProviders,
					configurable: llmConfigurable
				}
			});
		}
	}));
	/**
	* 正在进行的 pi-ai 下载（拨 ON 后异步跑）。进程内存态：重启即消失——而「待生效」的
	* 结论不依赖它：needsRestart 由 /provider/status 现场推导（见 {@link piAiNeedsRestart}），
	* 失败与未过检验落 status.json（latestRejected / lastCheck）。
	* /provider/status 的 piAi.download 报它，前端轮询着显示「下载中」。
	*/
	let piAiDownload;
	ctx.effect(() => webServer.register({
		kind: "exact",
		path: "/provider/status",
		handler: (_req, res) => {
			const { status: bridgeState } = readVendorState();
			const llm = service("llm");
			let declaredCount = -1;
			try {
				declaredCount = typeof llm?.listConfigurableProviders === "function" ? llm.listConfigurableProviders().length : -1;
			} catch {}
			let routes = [];
			try {
				routes = [...providerRoutes(service("settings"), llm).values()].map((route) => ({
					id: route.id,
					apiKeyEnv: route.apiKeyEnv ?? null,
					source: route.source,
					...route.label === void 0 || route.label === "" ? {} : { displayName: route.label },
					...route.api === void 0 || route.api === "" ? {} : { api: route.api },
					...route.baseURL === void 0 || route.baseURL === "" ? {} : { baseURL: route.baseURL },
					...route.models === void 0 || route.models.length === 0 ? {} : { models: route.models },
					...route.modelOverrides === void 0 || Object.keys(asRecord(route.modelOverrides)).length === 0 ? {} : { modelOverrides: route.modelOverrides }
				}));
			} catch {}
			const piAiPreference = readPiAiPreference(bridgeState);
			const safeVersions = safeInstalledVersions();
			json(res, 200, {
				bridge: bridge.ok ? {
					active: true,
					piAiVersion: bridge.piAiVersion,
					source: bridge.piAiSource,
					rejected: bridge.rejected,
					probeUnverified: bridge.probeUnverified,
					candidates: bridge.candidates
				} : {
					active: false,
					error: bridge.error,
					rejected: bridge.rejected,
					candidates: bridge.candidates
				},
				llmDirectorySize: declaredCount,
				routes,
				deepseekRouteMissing: bridge.ok && !routes.some((route) => route.id === "deepseek"),
				piAi: {
					preference: piAiPreference,
					safeVersions,
					needsRestart: piAiNeedsRestart(piAiPreference, safeVersions, bridge.ok ? bridge.piAiSource : void 0),
					latestVersion: readString(bridgeState["latestVersion"]),
					latestRejected: bridgeState["latestRejected"],
					lastCheck: bridgeState["lastCheck"],
					download: piAiDownload
				},
				testMode: process.env.DSH_PROVIDER_TEST === "1",
				localBuild: true,
				vendorPiAiVersions: installedPiAiVersions()
			});
		}
	}), "dsh-llm-provider: /provider/status route");
	/**
	* 发起一次 pi-ai 检查 + 下载（异步、幂等由 checkAndUpdate 内部保证）。
	*
	* 拨 ON 与启动补齐共用这一条：下载进行态记在内存里的 piAiDownload（/provider/status
	* 报给界面轮询），终态落 status.json（latestRejected / lastCheck）；「要不要重启」
	* 不由这里写——那是 status 路由按偏好与当前档位现场推的（piAiNeedsRestart）。
	* checkAndUpdate 内部已兜住全部错误，这里不再 try/catch。
	*/
	function beginPiAiDownload() {
		if (piAiDownload !== void 0) return;
		piAiDownload = {
			at: (/* @__PURE__ */ new Date()).toISOString(),
			version: void 0,
			lines: []
		};
		checkAndUpdate((line) => {
			if (piAiDownload !== void 0) piAiDownload.lines.push(line);
		}, bridge.ok ? bridge.piAiVersion : void 0).then((result) => {
			if (piAiDownload !== void 0) piAiDownload.version = result.latest ?? result.installed;
			piAiDownload = void 0;
		});
	}
	ctx.effect(() => webServer.register({
		kind: "exact",
		path: "/provider/pi-ai",
		handler: (req, res) => {
			if (req.method !== "POST") {
				res.writeHead(405, { allow: "POST" });
				res.end();
				return;
			}
			(async () => {
				let parsed;
				try {
					parsed = await readJsonBody(req);
				} catch (error) {
					json(res, 400, {
						ok: false,
						error: messageOf(error)
					});
					return;
				}
				const enabled = parsed["enabled"] === true;
				setPiAiPreference(enabled ? "latest" : "dsh");
				if (!enabled) {
					const onSafe = bridge.ok && bridge.piAiSource.startsWith("safe-");
					json(res, 200, {
						ok: true,
						enabled: false,
						needsRestart: onSafe,
						reason: onSafe ? "已拨到「DSH 自带」，重启 dsh 后生效（已下载的文件保留，可随时拨回）" : "已在使用 DSH 自带的 pi-ai",
						checkedAt: (/* @__PURE__ */ new Date()).toISOString()
					});
					return;
				}
				json(res, 200, {
					ok: true,
					enabled: true,
					started: true,
					checkedAt: (/* @__PURE__ */ new Date()).toISOString()
				});
				beginPiAiDownload();
			})();
		}
	}), "dsh-llm-provider: /provider/pi-ai route");
	let modelDetailsCache;
	const modelDetails = () => {
		if (modelDetailsCache === void 0 || Date.now() - modelDetailsCache.at > 6e4) modelDetailsCache = {
			at: Date.now(),
			value: loadModelDetails(activePiAiRoot())
		};
		return modelDetailsCache.value;
	};
	/**
	* 保存校验真正用的那份 pi-ai 目录的模型 id 集（provider → id[]），随 /provider/models 下发。
	*
	* 保存校验的归属跟内核/桥接形态走：桥接接管（plain）时是桥接副本 + 桥接选中的 pi-ai
	* （activePiAiRoot）；内核原生接管（volatile）或桥接不可用时是官方 llm-pi-ai + 宿主自带
	* 那份（hostPiAiRoot）。两份目录可能差几个版本——来源跟错，客户端就会按错目录做保存前
	* 拦截（目录里明明有的模型被拦「目录外」，用户 12-08）。
	* 界面上的候选来自 activePiAiRoot 的目录，这里这份不认识的 id 会存不进去；客户端拿它
	* 做保存前拦截，给出「未收录、不可用」的明确提示。
	* 定位不到校验用那份 pi-ai 时返回 undefined（客户端跳过校验，不误伤）。
	*/
	let hostCatalogCache;
	const hostCatalog = () => {
		if (hostCatalogCache !== void 0 && Date.now() - hostCatalogCache.at <= 6e4) return hostCatalogCache.value;
		let value;
		try {
			const root = bridgeApplied ? activePiAiRoot() : hostPiAiRoot();
			if (root !== void 0) {
				const catalog = {};
				const protocols = {};
				for (const detail of loadModelDetails(root)) {
					if (typeof detail.provider !== "string" || detail.provider === "") continue;
					if (typeof detail.id !== "string" || detail.id === "") continue;
					const ids = catalog[detail.provider] ?? [];
					ids.push(detail.id);
					catalog[detail.provider] = ids;
					const apis = protocols[detail.provider] ?? [];
					const api = typeof detail.api === "string" ? detail.api : "";
					if (api !== "" && apis.indexOf(api) === -1) apis.push(api);
					protocols[detail.provider] = apis;
				}
				value = {
					catalog,
					protocols
				};
			}
		} catch (error) {
			logger?.warn?.(`宿主 pi-ai 目录读取失败（跳过保存前校验）：${messageOf(error)}`);
			value = void 0;
		}
		hostCatalogCache = {
			at: Date.now(),
			value
		};
		return value;
	};
	ctx.effect(() => webServer.register({
		kind: "exact",
		path: "/provider/models",
		handler: (_req, res) => {
			(async () => {
				if (modelDetailsCache === void 0 || Date.now() - modelDetailsCache.at > 6e4) {
					let value;
					try {
						const llm = service("llm");
						const routes = [...providerRoutes(service("settings"), llm).values()];
						value = await enrichModelDetails(loadModelDetails(activePiAiRoot()), llm, routes.map((route) => route.id));
						try {
							const infos = await adapterModelInfos(logger, value);
							if (infos.length > 0) value = withAdapterModels(value, infos);
						} catch (innerError) {
							logger?.warn?.(`适配器能力探测失败（徽标会缺）：${messageOf(innerError)}`);
						}
						value = withDeclaredModels(value, routes);
					} catch (error) {
						logger?.warn?.(`模型详情增强失败：${messageOf(error)}`);
						value = loadModelDetails(activePiAiRoot());
					}
					modelDetailsCache = {
						at: Date.now(),
						value
					};
				}
				const hostInfo = hostCatalog();
				json(res, 200, {
					models: modelDetailsCache.value,
					fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
					hostCatalog: hostInfo === void 0 ? void 0 : hostInfo.catalog,
					hostProtocols: hostInfo === void 0 ? void 0 : hostInfo.protocols
				});
			})();
		}
	}), "dsh-llm-provider: /provider/models route");
	/**
	* 问一遍适配器：目录里那些**三处元数据都没有**的 provider（合成 provider 为主）自己怎么报能力。
	*
	* 只查 pi-ai 目录数据里没有的 provider——有目录的（deepseek/opencode-go/zai…）跳过，
	* 免得每次请求都把几十个 provider 全问一遍。每个调用都带超时，且总预算 12 秒：
	* 适配器的 listModels 可能拉远端，不能让它拖垮这条只服务界面的路由。
	*/
	async function adapterModelInfos(logger, knownBase) {
		const llm = service("llm");
		if (llm === void 0 || typeof llm.listProviders !== "function" || typeof llm.listModels !== "function") return [];
		const known = new Set((knownBase ?? modelDetails()).map((detail) => detail.provider));
		let providers = [];
		try {
			const listed = llm.listProviders();
			providers = Array.isArray(listed) ? listed : [];
		} catch {
			return [];
		}
		const deadline = Date.now() + 12e3;
		const infos = [];
		for (const raw of providers) {
			if (Date.now() > deadline) break;
			const providerId = readString(asRecord(raw)["id"]);
			if (providerId === void 0 || providerId === "" || known.has(providerId)) continue;
			let models = [];
			try {
				const listed = await promiseWithTimeout(llm.listModels(providerId), 4e3);
				models = Array.isArray(listed) ? listed : [];
			} catch (error) {
				logger?.info?.(`能力探测：${providerId} 的 listModels 没问出来（${messageOf(error)}）`);
				continue;
			}
			for (const rawModel of Array.isArray(models) ? models : []) {
				if (Date.now() > deadline) break;
				const modelId = readString(asRecord(rawModel)["id"]);
				if (modelId === void 0 || modelId === "") continue;
				let info = {};
				try {
					info = asRecord(await promiseWithTimeout(typeof llm.resolveModelInfo === "function" ? llm.resolveModelInfo(providerId, modelId) : Promise.resolve({}), 3e3));
				} catch {
					info = {};
				}
				const modalities = Array.isArray(info["inputModalities"]) ? info["inputModalities"].filter((value) => typeof value === "string") : [];
				const reasoning = asRecord(info["reasoning"]);
				const efforts = Array.isArray(reasoning["efforts"]) ? reasoning["efforts"] : [];
				infos.push({
					provider: providerId,
					id: modelId,
					name: readString(info["name"]) ?? readString(asRecord(rawModel)["name"]),
					inputModalities: modalities,
					contextWindow: readNumber(asRecord(info["context"])["contextWindow"]),
					maxTokens: readNumber(info["defaultMaxTokens"]),
					reasoning: info["reasoning"] !== void 0,
					thinkingLevels: efforts.map((effort) => readString(asRecord(effort)["id"])).filter((value) => value !== void 0)
				});
			}
		}
		return infos;
	}
	/**
	* 逐模型清单写入（本地版新增，实现 issue #1：在「模型服务」页直接配置模型）。
	*
	* 语义跟官方 Models 页一致——写 settings 的 `llm-pi-ai.providers.<id>.models`：
	*   - 数组：这条路由只服务列出来的模型（官方 adapter 的 resolveRouteModels 用它替换整个目录）；
	*   - null：删掉这个键，回到「跟着 pi-ai 目录走全量」。
	* 只做形状校验（id 非空且不重复、数值/模态合法），语义合法性交给官方 adapter 的 strict 校验——
	* 它拒绝时 mutate 会抛，这里原样把消息回报给界面。
	*/
	ctx.effect(() => webServer.register({
		kind: "exact",
		path: "/provider/set-models",
		handler: writeRoute(async (route, parsed, res) => {
			if (route.source !== "llm-pi-ai") {
				json(res, 400, {
					ok: false,
					error: "内置原生路由的模型清单不在这里改"
				});
				return;
			}
			const settings = service("settings");
			if (typeof settings?.mutate !== "function") throw new Error("settings 服务不可用");
			const raw = parsed["models"];
			if (raw === null || raw === void 0) {
				await settings.mutate("llm-pi-ai", [{
					op: "unset",
					path: [
						"providers",
						route.id,
						"models"
					]
				}]);
				cached = void 0;
				modelDetailsCache = void 0;
				json(res, 200, {
					ok: true,
					mode: "catalog",
					models: null
				});
				return;
			}
			const models = sanitizeDeclaredModels(raw);
			await settings.mutate("llm-pi-ai", [{
				op: "set",
				path: [
					"providers",
					route.id,
					"models"
				],
				value: models
			}]);
			cached = void 0;
			modelDetailsCache = void 0;
			logger?.info?.(`provider ${route.id} 的模型清单已更新：${models.length} 个`);
			json(res, 200, {
				ok: true,
				mode: "declared",
				models
			});
		})
	}), "dsh-llm-provider: /provider/set-models route");
	ctx.effect(() => webServer.register({
		kind: "exact",
		path: "/provider/test-model",
		handler: writeRoute(async (route, parsed, res) => {
			const modelId = typeof parsed["modelId"] === "string" ? parsed["modelId"].trim() : "";
			if (modelId === "") {
				json(res, 200, {
					ok: false,
					error: "缺少 modelId"
				});
				return;
			}
			const endpoint = resolveTestEndpoint(route, void 0, modelId);
			if (endpoint === void 0) {
				json(res, 200, {
					ok: false,
					error: "这条路由没有可请求的地址：未写 baseURL，目录里也没有它继承到的端点"
				});
				return;
			}
			const base = endpoint.base;
			const credential = await resolveKey(route.apiKeyEnv);
			if (!credential.configured || typeof credential.key !== "string" || credential.key === "") {
				json(res, 200, {
					ok: false,
					error: "凭据没有配置，无法测试"
				});
				return;
			}
			const isAnthropic = endpoint.isAnthropic;
			const url = isAnthropic ? base + "/v1/messages" : base + "/chat/completions";
			const headers = isAnthropic ? {
				"x-api-key": credential.key,
				"anthropic-version": "2023-06-01",
				"content-type": "application/json"
			} : {
				Authorization: "Bearer " + credential.key,
				"content-type": "application/json"
			};
			const body = JSON.stringify({
				model: modelId,
				max_tokens: 1,
				messages: [{
					role: "user",
					content: "ping"
				}]
			});
			const startedAt = Date.now();
			try {
				const response = await fetch(url, {
					method: "POST",
					headers,
					body,
					signal: AbortSignal.timeout(2e4)
				});
				const latencyMs = Date.now() - startedAt;
				const raw = await response.text();
				if (!response.ok) {
					const snippet = raw.replace(/\s+/g, " ").trim().slice(0, 160);
					if (response.status === 400) {
						const list = await probeModelList(endpoint, credential.key);
						if (list !== void 0) {
							const served = list.ids.includes(modelId);
							logger?.info?.(`test-model ${route.id}/${modelId}：探测被拒（HTTP 400），退回清单校验——${list.ids.length} 个模型，${served ? "包含" : "不包含"}该 id`);
							json(res, 200, {
								ok: true,
								mode: "list",
								served,
								total: list.ids.length
							});
							return;
						}
					}
					json(res, 200, {
						ok: false,
						error: `HTTP ${response.status}${snippet !== "" ? "：" + snippet : ""}`
					});
					return;
				}
				logger?.info?.(`test-model ${route.id}/${modelId}：连通正常，${latencyMs}ms`);
				json(res, 200, {
					ok: true,
					served: true,
					latencyMs
				});
			} catch (error) {
				json(res, 200, {
					ok: false,
					error: "端点请求失败：" + messageOf(error)
				});
			}
		})
	}), "dsh-llm-provider: /provider/test-model route");
	/** 模型清单探测（清单校验回退用）：委托 {@link fetchAvailableModels}（解析规则钉在那边），只要 id 列表；拿不到返回 undefined。 */
	async function probeModelList(endpoint, key) {
		const result = await fetchAvailableModels(endpoint, key);
		if (!result.ok) return void 0;
		return { ids: result.models.map((model) => model.id) };
	}
	ctx.effect(() => webServer.register({
		kind: "exact",
		path: "/provider/available-models",
		handler: writeRoute(async (route, _parsed, res) => {
			const endpoints = resolveRouteEndpoints(route);
			if (endpoints.length === 0) {
				json(res, 200, {
					ok: false,
					error: "这条路由没有可请求的地址：未写 baseURL，目录里也没有它继承到的端点"
				});
				return;
			}
			const credential = await resolveKey(route.apiKeyEnv);
			const key = credential.configured && typeof credential.key === "string" && credential.key !== "" ? credential.key : void 0;
			const result = await fetchAvailableModelsFromEndpoints(endpoints, key);
			if (!result.ok) {
				logger?.info?.(`available-models ${route.id}：${result.error}`);
				json(res, 200, {
					ok: false,
					error: result.error
				});
				return;
			}
			logger?.info?.(`available-models ${route.id}：${result.models.length} 个模型（继承端点 ${endpoints.length} 个）`);
			json(res, 200, {
				ok: true,
				models: result.models
			});
		})
	}), "dsh-llm-provider: /provider/available-models route");
	ctx.effect(() => webServer.register({
		kind: "exact",
		path: "/provider/presets",
		handler: (_req, res) => {
			(async () => {
				const configured = /* @__PURE__ */ new Set();
				const keyless = /* @__PURE__ */ new Set();
				try {
					const routes = providerRoutes(service("settings"), service("llm"));
					for (const route of routes.values()) {
						configured.add(route.id);
						if (!(await resolveKey(route.apiKeyEnv)).configured) keyless.add(route.id);
					}
				} catch {}
				json(res, 200, { presets: presetsWithMeta(configured, keyless) });
			})();
		}
	}), "dsh-llm-provider: /provider/presets route");
	ctx.effect(() => webServer.register({
		kind: "exact",
		path: "/provider/refresh",
		handler: writeRoute(async (route, _parsed, res) => {
			const account = await accountOf(route, []);
			if (cached !== void 0) cached = {
				at: cached.at,
				value: {
					...cached.value,
					accounts: cached.value.accounts.map((entry) => entry.id === account.id ? account : entry)
				}
			};
			json(res, 200, {
				ok: account.error === void 0 && account.authConfigured !== false,
				account
			});
		}, (providerId) => providerId === "deepseek-account" ? officialAccountRow() : Promise.resolve(void 0))
	}), "dsh-llm-provider: /provider/refresh route");
	ctx.effect(() => webServer.register({
		kind: "exact",
		path: "/provider/remove",
		handler: writeRoute(async (route, _parsed, res) => {
			if (route.source !== "llm-pi-ai") {
				json(res, 400, {
					ok: false,
					error: "内置原生路由不支持在这里删除"
				});
				return;
			}
			const settings = service("settings");
			if (typeof settings?.mutate !== "function") throw new Error("settings 服务不可用");
			await settings.mutate("llm-pi-ai", [{
				op: "unset",
				path: ["providers", route.id]
			}]);
			let keyCleared = true;
			try {
				const credentials = service("credentials");
				if (typeof route.apiKeyEnv === "string" && route.apiKeyEnv !== "" && typeof credentials?.unset === "function") await credentials.unset(route.apiKeyEnv);
			} catch (error) {
				keyCleared = false;
				logger?.warn?.(`删除 ${route.id} 后清理凭据 ${String(route.apiKeyEnv)} 失败：${messageOf(error)}`);
			}
			if (cached !== void 0) cached = {
				at: cached.at,
				value: {
					...cached.value,
					accounts: cached.value.accounts.filter((entry) => entry.id !== route.id)
				}
			};
			json(res, 200, {
				ok: true,
				keyCleared
			});
		})
	}), "dsh-llm-provider: /provider/remove route");
	ctx.effect(() => webServer.register({
		kind: "exact",
		path: "/provider/test",
		handler: writeRoute(async (route, _parsed, res) => {
			const account = await accountOf(route, []);
			const ok = account.error === void 0 && account.authConfigured !== false;
			json(res, 200, {
				ok,
				account
			});
		})
	}), "dsh-llm-provider: /provider/test route");
	removeTree(join(safeRootDir(), ".npm-cache"));
	const startupState = readVendorState().status;
	if (readPiAiPreference(startupState) === "latest") {
		const lastCheck = asRecord(startupState["lastCheck"]);
		const lastAt = readString(lastCheck["at"]);
		if (lastAt === void 0 || Date.now() - Date.parse(lastAt) > 6e4) {
			logger?.info?.("[pi-ai] 开关为 ON：启动即检查上游（本地无就绪副本则补下载）");
			beginPiAiDownload();
		} else logger?.info?.("[pi-ai] 开关为 ON，但上次检查在 60 秒内（防抖），跳过启动检查");
	}
	logger?.info?.("dsh-llm-provider active: GET /plan/status, GET /provider/status, POST /provider/pi-ai, POST /provider/available-models");
}
/**
* 读插件在 vendor/ 下的状态文件：`status.json`（桥接用哪份 pi-ai、体检结论）。
*
* 历史说明：这里曾经还读 `updater-state.json` 的 `lastCheck`（"上次检查上游的时间"）。
* 下载/更新入口关闭后那个文件不再被写，读取也就一并去掉了。
*/
function readVendorState() {
	return { status: readVendorStatus() };
}
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
/** key 的掩码提示：前 3 + **** + 后 4，够认出是哪一把，又不把值交出去。 */
function maskKey(key) {
	if (typeof key !== "string" || key === "") return void 0;
	if (key.length <= 7) return "****";
	return key.slice(0, 3) + "****" + key.slice(-4);
}
/** 合法模态（官方 adapter 的 declaredInput 只认这几样）。 */
const MODEL_INPUTS = [
	"text",
	"image",
	"video",
	"audio"
];
/**
* 给一个 Promise 加超时（适配器能力探测用）。
*
* 用户插件注册的适配器 `listModels()` 可能拉远端：这条路由只服务界面，宁可少几个徽标，
* 也不能让某个 provider 卡住整张详情表。超时按「失败」处理，调用方照常继续。
* @param value - 待等待的 Promise（或普通值）。
* @param ms - 超时毫秒数。
*/
function promiseWithTimeout(value, ms) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			reject(/* @__PURE__ */ new Error(`超时（${String(ms)}ms）`));
		}, ms);
		Promise.resolve(value).then((result) => {
			clearTimeout(timer);
			resolve(result);
		}, (error) => {
			clearTimeout(timer);
			reject(error instanceof Error ? error : new Error(String(error)));
		});
	});
}
/**
* 逐模型清单的形状校验（本地版 /provider/set-models 用）。
*
* 只挡「一定不合法」的：id 空/重复、contextWindow/maxTokens 不是正整数、input 里出现
* 不认识的模态。其余字段（reasoningEfforts / compat / api / baseURL）原样透传——
* 那是官方 adapter 的 strict 校验范围，它拒绝时 mutate 会抛，消息原样回给界面。
* @param raw - 请求体里的 models。
*/
function sanitizeDeclaredModels(raw) {
	if (!Array.isArray(raw)) throw new Error("models 必须是数组（传 null 表示删掉这个键、跟随 pi-ai 目录）");
	const seen = /* @__PURE__ */ new Set();
	const models = [];
	for (const item of raw) {
		const entry = asRecord(item);
		const id = readString(entry["id"]);
		if (id === void 0 || id.trim() === "") throw new Error("每个模型都要有非空的 id");
		if (seen.has(id)) throw new Error(`模型 ${id} 在清单里重复了`);
		seen.add(id);
		const next = {
			...entry,
			id
		};
		for (const key of ["contextWindow", "maxTokens"]) {
			const value = entry[key];
			if (value === void 0 || value === null || value === "") continue;
			const numeric = Number(value);
			if (!Number.isInteger(numeric) || numeric <= 0) throw new Error(`模型 ${id} 的 ${key} 必须是正整数`);
			next[key] = numeric;
		}
		const input = entry["input"];
		if (input !== void 0 && input !== null) {
			if (!Array.isArray(input) || input.some((value) => typeof value !== "string" || !MODEL_INPUTS.includes(value))) throw new Error(`模型 ${id} 的 input 只能是 ${MODEL_INPUTS.join(" / ")} 组成的数组`);
			next["input"] = input;
		}
		const name = readString(entry["name"]);
		if (name !== void 0) next["name"] = name;
		models.push(next);
	}
	if (models.length === 0) throw new Error("模型清单不能是空数组：要跟随 pi-ai 目录就传 null 清掉这个键");
	return models;
}
/** vendor/pi-ai 下已下载的版本目录（本地版应当恒为空——验证「不附带额外 pi-ai」用）。 */
function installedPiAiVersions() {
	try {
		return readdirSync(join(vendorDir, "pi-ai")).filter((name) => existsSync(join(vendorDir, "pi-ai", name, "package.json")));
	} catch {
		return [];
	}
}
//#endregion
export { Config, apply, inject, mergeBridgeProviders, name, piAiProviderEndpoint, readBaseProviders, readUserProviders, volatileProvidersConfig };
