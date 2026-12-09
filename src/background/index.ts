/**
 * BiliRoamingX-Ext Web — MV3 Background Service Worker
 *
 * Central privileged coordinator:
 * - Sender authorization (extension pages vs bilibili.com content scripts)
 * - Settings persistence & backup/restore (chrome.storage.local)
 * - DNR rules sync (disable_avif, disallow_collect_privacy_info)
 * - Optional chrome.proxy PAC sync (area_pac_enabled, default OFF)
 * - Monthly 5 B-coin Auto-Charge (with concurrency mutex) + VIP Coupon Auto-Receiver
 * - CORS-free AI API client (Subtitle Translation, AI SponsorBlock, AI Video Filter)
 * - Microsoft / Google subtitle translators + OpenCC Traditional->Simplified
 * - Re:BilibiliSponsorBlock primary/backup client + server health check
 * - UPOS speed test engine
 * - Aria2/Motrix JSON-RPC push (with strict Bilibili media URL & filename sanitization)
 * - Share URL purification (b23.tv resolution)
 * - Anonymous comment censorship checker (top-level + sub-reply)
 */

import {
  filterVideosWithAi,
  isAiConfigReady,
  resolveActiveAiConfig,
  translateSubtitlesWithAi,
} from "../core/ai-client.js";
import {
  clearAiSbCache,
  getAiSbCacheSize,
  testAiSponsorByBvid,
} from "../core/ai-sponsorblock.js";
import { applyAreaPacSettings, fetchViaAreaServer } from "../core/area-unlock.js";
import {
  autoReceiveVipCouponsAndExp,
  BiliAuthCookies,
  checkAndAutoCharge5BCoin,
  fetchUserNickname,
} from "../core/auto-charge.js";
import { formatCommentAuditMessage, probeCommentVisibility } from "../core/comment-checker.js";
import { pushToAria2JsonRpc } from "../core/downloader.js";
import { purifyShareUrl } from "../core/share-purify.js";
import {
  checkSponsorServerStatus,
  fetchSponsorSegments,
  voteSponsorSegment,
} from "../core/sponsorblock.js";
import {
  convertLinesT2Cn,
  translateWithGoogle,
  translateWithMicrosoft,
} from "../core/translators.js";
import { getUposSpeedTestSampleUrl, speedTestUposHost } from "../core/upos.js";
import { ALLOWED_ARIA2_MEDIA_HOST_SUFFIXES } from "../shared/constants.js";
import {
  type Aria2StreamItem,
  type BgRequest,
  type BgResponse,
  CONTENT_ALLOWED_RPC_TYPES,
  type DebugLogEntry,
  type ThHistoryEntry,
} from "../shared/messages.js";
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  RoamingSettings,
  sanitizeSettingsForPage,
  STORAGE_KEY_DEBUG_LOGS,
  STORAGE_KEY_SETTINGS,
  STORAGE_KEY_TH_HISTORY,
} from "../shared/settings.js";

const ALARM_DAILY_TASKS = "brx_daily_vip_tasks";
const DNR_RULE_PRIVACY_1 = 9101;
const DNR_RULE_PRIVACY_2 = 9102;
const DNR_RULE_DISABLE_AVIF = 9103;
const DNR_RULE_SW_API_HEADERS = 9104;
const DNR_RULE_SW_CDN_HEADERS = 9105;
const MAX_DEBUG_LOGS = 400;
const DEBUG_LOG_PERSIST_DEBOUNCE_MS = 400;
const MAX_TH_HISTORY_ENTRIES = 200;

const debugLogs: DebugLogEntry[] = [];
let debugLogsHydrated = false;
let debugLogsHydratePromise: Promise<void> | null = null;
let debugLogsClearedBeforeHydrate = false;
let debugLogPersistTimer: ReturnType<typeof setTimeout> | null = null;

let cachedSettings: RoamingSettings | null = null;
let sbAnonymousUserId = "";
let autoChargeInFlight: Promise<{ ok: boolean; charged: boolean; message: string }> | null = null;

function getDebugLogStorage(): chrome.storage.StorageArea | null {
  if (typeof chrome === "undefined" || !chrome.storage) return null;
  return chrome.storage.session ?? chrome.storage.local ?? null;
}

async function ensureDebugLogsHydrated(): Promise<void> {
  if (debugLogsHydrated) return;
  if (debugLogsHydratePromise) return debugLogsHydratePromise;
  debugLogsHydratePromise = (async () => {
    try {
      const area = getDebugLogStorage();
      if (!area) {
        debugLogsHydrated = true;
        return;
      }
      const res = await area.get(STORAGE_KEY_DEBUG_LOGS);
      if (debugLogsClearedBeforeHydrate) {
        debugLogsHydrated = true;
        return;
      }
      const stored = res?.[STORAGE_KEY_DEBUG_LOGS];
      if (Array.isArray(stored) && stored.length > 0) {
        const valid = stored.filter(
          (item): item is DebugLogEntry =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as DebugLogEntry).ts === "number" &&
            typeof (item as DebugLogEntry).message === "string"
        );
        if (valid.length > 0) {
          const combined = [...valid, ...debugLogs];
          debugLogs.splice(0, debugLogs.length, ...combined.slice(-MAX_DEBUG_LOGS));
        }
      }
      debugLogsHydrated = true;
    } catch {
      debugLogsHydrated = true;
    } finally {
      debugLogsHydratePromise = null;
    }
  })();
  return debugLogsHydratePromise;
}

function scheduleDebugLogsPersist(): void {
  const area = getDebugLogStorage();
  if (!area) return;
  if (debugLogPersistTimer !== null) {
    clearTimeout(debugLogPersistTimer);
  }
  debugLogPersistTimer = setTimeout(() => {
    debugLogPersistTimer = null;
    void ensureDebugLogsHydrated().then(() => {
      const target = getDebugLogStorage();
      if (!target) return;
      return target.set({ [STORAGE_KEY_DEBUG_LOGS]: debugLogs.slice(-MAX_DEBUG_LOGS) }).catch(() => {});
    });
  }, DEBUG_LOG_PERSIST_DEBOUNCE_MS);
}

function appendLog(level: "info" | "warn" | "error", tag: string, message: string): void {
  debugLogs.push({ ts: Date.now(), level, tag, message });
  if (debugLogs.length > MAX_DEBUG_LOGS) {
    debugLogs.splice(0, debugLogs.length - MAX_DEBUG_LOGS);
  }
  scheduleDebugLogsPersist();
}

async function loadSettings(): Promise<RoamingSettings> {
  if (cachedSettings) return cachedSettings;
  const res = await chrome.storage.local.get(STORAGE_KEY_SETTINGS);
  cachedSettings = normalizeSettings(res[STORAGE_KEY_SETTINGS] as Partial<RoamingSettings> | undefined);
  return cachedSettings;
}

async function saveSettings(next: RoamingSettings): Promise<RoamingSettings> {
  const normalized = normalizeSettings(next);
  cachedSettings = normalized;
  await chrome.storage.local.set({ [STORAGE_KEY_SETTINGS]: normalized });
  await syncBrowserRules(normalized);
  return normalized;
}

async function getSbUserId(): Promise<string> {
  if (sbAnonymousUserId) return sbAnonymousUserId;
  const key = "brx_sb_user_id";
  const stored = await chrome.storage.local.get(key);
  if (typeof stored[key] === "string" && stored[key].length >= 16) {
    sbAnonymousUserId = stored[key];
    return sbAnonymousUserId;
  }
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  sbAnonymousUserId = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  await chrome.storage.local.set({ [key]: sbAnonymousUserId });
  return sbAnonymousUserId;
}

async function readBiliCookies(): Promise<BiliAuthCookies | null> {
  try {
    const [sess, jct, uid] = await Promise.all([
      chrome.cookies.get({ url: "https://www.bilibili.com", name: "SESSDATA" }),
      chrome.cookies.get({ url: "https://www.bilibili.com", name: "bili_jct" }),
      chrome.cookies.get({ url: "https://www.bilibili.com", name: "DedeUserID" }),
    ]);
    const myUid = Number(uid?.value ?? 0);
    const sessdata = sess?.value ?? "";
    const csrf = jct?.value ?? "";
    if (!myUid || !sessdata || !csrf) return null;
    return { myUid, sessdata, csrf };
  } catch {
    return null;
  }
}

async function syncBrowserRules(settings: RoamingSettings): Promise<void> {
  // 1. DeclarativeNetRequest rules for SW Bilibili Referer/Origin, Privacy & Disable AVIF
  if (typeof chrome !== "undefined" && chrome.declarativeNetRequest?.updateDynamicRules) {
    try {
      const extDomain = chrome.runtime?.id;
      if (extDomain) {
        const addRules: chrome.declarativeNetRequest.Rule[] = [
          // Extension (Service Worker / Options / Popup) requests to Bilibili APIs & CDNs require
          // Bilibili Referer & Origin; otherwise bilivideo.com returns 403 on UPOS speed tests
          // and POST endpoints (AutoCharge / Coupon) reject chrome-extension:// Origin.
          {
            id: DNR_RULE_SW_API_HEADERS,
            priority: 2,
            action: {
              type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
              requestHeaders: [
                {
                  header: "Referer",
                  operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                  value: "https://www.bilibili.com/",
                },
                {
                  header: "Origin",
                  operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                  value: "https://www.bilibili.com",
                },
              ],
            },
            condition: {
              requestDomains: ["api.bilibili.com", "api.live.bilibili.com", "www.bilibili.com"],
              initiatorDomains: [extDomain],
              resourceTypes: [
                chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
                chrome.declarativeNetRequest.ResourceType.OTHER,
              ],
            },
          },
          {
            id: DNR_RULE_SW_CDN_HEADERS,
            priority: 2,
            action: {
              type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
              requestHeaders: [
                {
                  header: "Referer",
                  operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                  value: "https://www.bilibili.com/",
                },
                {
                  header: "Origin",
                  operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                  value: "https://www.bilibili.com",
                },
              ],
            },
            condition: {
              requestDomains: ["bilivideo.com", "bilivideo.cn", "akamaized.net", "hdslb.com"],
              initiatorDomains: [extDomain],
              resourceTypes: [
                chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
                chrome.declarativeNetRequest.ResourceType.OTHER,
                chrome.declarativeNetRequest.ResourceType.MEDIA,
              ],
            },
          },
        ];
        const removeRuleIds = [
          DNR_RULE_PRIVACY_1,
          DNR_RULE_PRIVACY_2,
          DNR_RULE_DISABLE_AVIF,
          DNR_RULE_SW_API_HEADERS,
          DNR_RULE_SW_CDN_HEADERS,
        ];

        if (settings.disallow_collect_privacy_info) {
          addRules.push(
            {
              id: DNR_RULE_PRIVACY_1,
              priority: 1,
              action: { type: chrome.declarativeNetRequest.RuleActionType.BLOCK },
              condition: {
                urlFilter: "||data.bilibili.com/log/",
                initiatorDomains: ["bilibili.com"],
              },
            },
            {
              id: DNR_RULE_PRIVACY_2,
              priority: 1,
              action: { type: chrome.declarativeNetRequest.RuleActionType.BLOCK },
              condition: {
                urlFilter: "||cm.bilibili.com/",
                initiatorDomains: ["bilibili.com"],
              },
            }
          );
        }

        if (settings.disable_avif) {
          addRules.push({
            id: DNR_RULE_DISABLE_AVIF,
            priority: 1,
            action: {
              type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
              requestHeaders: [
                {
                  header: "Accept",
                  operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                  value: "image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5",
                },
              ],
            },
            condition: {
              urlFilter: "||hdslb.com/",
              resourceTypes: [chrome.declarativeNetRequest.ResourceType.IMAGE],
            },
          });
        }

        await chrome.declarativeNetRequest.updateDynamicRules({
          removeRuleIds,
          addRules,
        });
      }
    } catch (err) {
      appendLog("warn", "DNR", `更新网络规则失败: ${String(err)}`);
    }
  }

  // 2. Optional PAC proxy sync (only touches chrome.proxy when user turns on area_pac_enabled)
  if (typeof chrome !== "undefined" && chrome.proxy?.settings) {
    try {
      if (settings.main_func && settings.area_pac_enabled) {
        const res = await applyAreaPacSettings(settings);
        appendLog("info", "AreaPAC", res.detail);
      } else {
        // Clear any PAC rule this extension previously installed
        await applyAreaPacSettings({ ...settings, area_pac_enabled: false });
      }
    } catch (err) {
      appendLog("warn", "AreaPAC", `PAC 更新失败: ${String(err)}`);
    }
  }
}

async function runAutoCharge(
  manual: boolean
): Promise<{ ok: boolean; charged: boolean; message: string }> {
  if (autoChargeInFlight) {
    return await autoChargeInFlight;
  }

  autoChargeInFlight = (async () => {
    const settings = await loadSettings();
    const auth = await readBiliCookies();
    const targetUid = Number(settings.ext_auto_charge_5b_uid || 0);

    const result = await checkAndAutoCharge5BCoin({
      enabled: settings.ext_auto_charge_5b_enabled,
      manual,
      targetUid,
      targetUname: settings.ext_auto_charge_5b_uname,
      auth,
      storage: {
        async isCycleDone(doneKey) {
          const res = await chrome.storage.local.get(doneKey);
          return Boolean(res[doneKey]);
        },
        async markCycleDone(doneKey) {
          await chrome.storage.local.set({ [doneKey]: true });
        },
        async saveLog(entry) {
          const cur = await loadSettings();
          cur.ext_auto_charge_5b_last_log = entry;
          await chrome.storage.local.set({ [STORAGE_KEY_SETTINGS]: cur });
        },
      },
    });
    appendLog("info", "AutoCharge", result.message);
    return result;
  })();

  try {
    return await autoChargeInFlight;
  } finally {
    autoChargeInFlight = null;
  }
}

async function runScheduledVipTasks(): Promise<void> {
  const settings = await loadSettings();
  const auth = await readBiliCookies();
  if (!auth) return;

  if (settings.auto_receive_coupon) {
    const rec = await autoReceiveVipCouponsAndExp(auth);
    appendLog("info", "Coupon", rec.summary);
  }
  if (settings.ext_auto_charge_5b_enabled && Number(settings.ext_auto_charge_5b_uid) > 0) {
    await runAutoCharge(false);
  }
}

function isAllowedAria2MediaUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_ARIA2_MEDIA_HOST_SUFFIXES.some(
      (suf) => host === suf.slice(1) || host.endsWith(suf)
    );
  } catch {
    return false;
  }
}

function sanitizeAria2Filename(rawName: unknown): string {
  const raw = typeof rawName === "string" ? rawName : "";
  const segments = raw.split(/[\\/]+/).filter((seg) => seg.length > 0);
  const lastSeg = segments.length > 0 ? segments[segments.length - 1] : "";
  const safe = lastSeg
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\.\./g, "")
    .replace(/[<>:"|?*]/g, "_")
    .replace(/^\.+/, "")
    .trim();
  return safe || "bilibili_stream.m4s";
}

// =========================================================================
// Sender Authorization
// =========================================================================
export function authorizeSender(
  msg: BgRequest,
  sender: chrome.runtime.MessageSender
): string | null {
  if (!sender || typeof sender !== "object" || !msg || typeof msg !== "object") {
    return "Forbidden: untrusted sender";
  }

  const runtimeId = typeof chrome !== "undefined" ? chrome.runtime?.id : undefined;
  const extOrigin = runtimeId
    ? `chrome-extension://${runtimeId}/`
    : sender.id
      ? `chrome-extension://${sender.id}/`
      : "";
  const sameExt = Boolean(sender.id && (!runtimeId || sender.id === runtimeId));
  const isExtensionPage = Boolean(
    sameExt && extOrigin && sender.url?.startsWith(extOrigin)
  );
  const isBiliTab = Boolean(
    sameExt &&
      sender.tab &&
      /^https?:\/\/([a-z0-9-]+\.)*bilibili\.com(\/|$)/i.test(sender.url ?? "")
  );

  if (isExtensionPage) {
    return null;
  }

  if (isBiliTab) {
    if (CONTENT_ALLOWED_RPC_TYPES.has(msg.type) || msg.type === "OPEN_OPTIONS") {
      return null;
    }
    return "Forbidden: privileged RPC";
  }

  return "Forbidden: untrusted sender";
}

// =========================================================================
// RPC Dispatcher
// =========================================================================
async function handleMessage(msg: BgRequest): Promise<BgResponse> {
  try {
    switch (msg.type) {
      case "GET_SETTINGS": {
        return { ok: true, data: await loadSettings() };
      }
      case "GET_PUBLIC_SETTINGS": {
        return { ok: true, data: sanitizeSettingsForPage(await loadSettings()) };
      }
      case "SAVE_SETTINGS": {
        const cur = await loadSettings();
        const updated = await saveSettings({ ...cur, ...msg.patch });
        return { ok: true, data: updated };
      }
      case "SAVE_PLAYER_PREF": {
        if (
          typeof msg.selected_playback_speed !== "number" ||
          !Number.isFinite(msg.selected_playback_speed)
        ) {
          return { ok: false, error: "无效的播放倍速参数" };
        }
        const clamped = Math.max(0.1, Math.min(16, msg.selected_playback_speed));
        const cur = await loadSettings();
        await saveSettings({ ...cur, selected_playback_speed: clamped });
        return { ok: true, data: { selected_playback_speed: clamped } };
      }
      case "REPLACE_SETTINGS": {
        const updated = await saveSettings(msg.settings);
        return { ok: true, data: updated };
      }
      case "RESET_SETTINGS": {
        const updated = await saveSettings(structuredClone(DEFAULT_SETTINGS));
        return { ok: true, data: updated };
      }
      case "EXPORT_BACKUP": {
        const cur = await loadSettings();
        return {
          ok: true,
          data: JSON.stringify(
            {
              app: "BiliRoamingX-Ext-Web",
              version: "1.28.7",
              exportedAt: new Date().toISOString(),
              settings: cur,
            },
            null,
            2
          ),
        };
      }
      case "IMPORT_BACKUP": {
        const parsed = JSON.parse(msg.json) as {
          settings?: Partial<RoamingSettings>;
        } & Partial<RoamingSettings>;
        const rawSettings = parsed.settings ?? parsed;
        const updated = await saveSettings(normalizeSettings(rawSettings));
        return { ok: true, data: updated };
      }
      case "GET_LOGS": {
        await ensureDebugLogsHydrated();
        return { ok: true, data: [...debugLogs] };
      }
      case "CLEAR_LOGS": {
        debugLogsClearedBeforeHydrate = true;
        if (debugLogPersistTimer !== null) {
          clearTimeout(debugLogPersistTimer);
          debugLogPersistTimer = null;
        }
        await ensureDebugLogsHydrated();
        debugLogs.length = 0;
        const area = getDebugLogStorage();
        if (area) {
          await area.remove(STORAGE_KEY_DEBUG_LOGS).catch(() => {});
        }
        return { ok: true };
      }
      case "APPEND_LOG": {
        const cur = await loadSettings();
        if (cur.debug || msg.level === "error") {
          appendLog(msg.level, msg.tag, msg.message);
        }
        return { ok: true };
      }

      // ---- Subtitles ----
      case "SUBTITLE_T2CN": {
        return { ok: true, data: convertLinesT2Cn(msg.lines) };
      }
      case "SUBTITLE_TRANSLATE": {
        const settings = await loadSettings();
        const srv = settings.subtitle_translate_server;
        let translated: string[] = [];
        if (srv === "ai") {
          const aiCfg = resolveActiveAiConfig(settings.ai_provider_configs);
          if (!isAiConfigReady(aiCfg)) {
            return { ok: false, error: "请先在「AI 设置中心」填写 API 密钥与模型" };
          }
          translated = await translateSubtitlesWithAi({
            config: aiCfg,
            lines: msg.lines,
            userPrompt: settings.ai_subtitle_translation_prompt,
            videoTitle: msg.videoTitle,
            partTitle: msg.partTitle,
          });
        } else if (srv === "google") {
          translated = await translateWithGoogle(msg.lines);
        } else {
          translated = await translateWithMicrosoft(msg.lines);
        }
        if (!translated.length) {
          return { ok: false, error: `字幕翻译失败（服务商：${srv}）` };
        }
        return { ok: true, data: translated };
      }

      // ---- SponsorBlock & AI SponsorBlock ----
      case "SB_FETCH_SEGMENTS": {
        const settings = await loadSettings();
        const result = await fetchSponsorSegments({
          settings,
          bvid: msg.bvid,
          aid: msg.aid,
          cid: msg.cid,
          durationSec: msg.durationSec,
          videoTitle: msg.videoTitle,
          isPgc: msg.isPgc,
          subtitleTracks: msg.subtitleTracks,
          skipCache: msg.skipCache,
        });
        if (result.segments.length > 0) {
          appendLog(
            "info",
            "SponsorBlock",
            `命中 ${result.segments.length} 段 (${result.source}) for ${msg.bvid}`
          );
        }
        return { ok: true, data: result };
      }
      case "SB_VOTE": {
        const settings = await loadSettings();
        const userId = await getSbUserId();
        const res = await voteSponsorSegment({
          settings,
          uuid: msg.uuid,
          vote: msg.vote,
          category: msg.category,
          userId,
        });
        return { ok: res.ok, data: res, error: res.ok ? undefined : res.message };
      }
      case "SB_CHECK_SERVER_STATUS": {
        const st = await checkSponsorServerStatus(msg.serverUrl);
        return { ok: true, data: st };
      }
      case "AI_SB_TEST_BVID": {
        const settings = await loadSettings();
        const aiCfg = resolveActiveAiConfig(settings.ai_provider_configs);
        const res = await testAiSponsorByBvid({
          rawInput: msg.rawInput,
          config: aiCfg,
          categoriesCsv: settings.ext_ai_sb_categories,
        });
        return { ok: true, data: res };
      }
      case "AI_SB_CLEAR_CACHE": {
        await clearAiSbCache();
        return { ok: true, data: { size: 0 } };
      }
      case "AI_SB_CACHE_SIZE": {
        return { ok: true, data: { size: await getAiSbCacheSize() } };
      }
      case "AI_TEST_CONNECTION": {
        const settings = await loadSettings();
        const aiCfg = resolveActiveAiConfig(settings.ai_provider_configs);
        if (!isAiConfigReady(aiCfg)) {
          return { ok: false, error: "请先填写 Base URL、API Key 与模型名称" };
        }
        const out = await translateSubtitlesWithAi({
          config: aiCfg,
          lines: ["Hello world"],
          videoTitle: "Connection Test",
        });
        if (out.length > 0) {
          return {
            ok: true,
            data: { sample: out[0], provider: aiCfg.providerName, model: aiCfg.model },
          };
        }
        return { ok: false, error: "AI 接口未返回有效翻译结果" };
      }
      case "AI_VIDEO_FILTER": {
        const settings = await loadSettings();
        if (!settings.ai_video_filter_enabled || !settings.ai_video_filter_prompt.trim()) {
          return { ok: true, data: [] };
        }
        const aiCfg = resolveActiveAiConfig(settings.ai_provider_configs);
        if (!isAiConfigReady(aiCfg)) return { ok: true, data: [] };
        const blockIds = await filterVideosWithAi({
          config: aiCfg,
          prompt: settings.ai_video_filter_prompt,
          items: msg.items,
        });
        return { ok: true, data: blockIds };
      }

      // ---- Auto Charge & Coupons ----
      case "AUTO_CHARGE_RUN_NOW": {
        const res = await runAutoCharge(true);
        return { ok: res.ok, data: res, error: res.ok ? undefined : res.message };
      }
      case "AUTO_CHARGE_LOOKUP_USER": {
        const uid = Number(msg.uid);
        const name = await fetchUserNickname(uid);
        return { ok: true, data: { uid, name } };
      }
      case "AUTO_CHARGE_GET_SELF_UID": {
        const auth = await readBiliCookies();
        return { ok: true, data: { uid: auth?.myUid ?? 0 } };
      }
      case "COUPON_RECEIVE_NOW": {
        const auth = await readBiliCookies();
        const res = await autoReceiveVipCouponsAndExp(auth);
        appendLog("info", "Coupon", res.summary);
        return { ok: true, data: res };
      }

      // ---- UPOS Speed Test ----
      case "UPOS_GET_SAMPLE_URL": {
        const url = await getUposSpeedTestSampleUrl();
        return url ? { ok: true, data: { url } } : { ok: false, error: "获取测速样本流失败" };
      }
      case "UPOS_SPEED_TEST_SINGLE": {
        const sample = msg.sampleUrl || (await getUposSpeedTestSampleUrl());
        if (!sample) return { ok: false, error: "无法获取 B 站测速流" };
        const res = await speedTestUposHost(msg.host, sample);
        return { ok: true, data: res };
      }

      // ---- External Downloader (Aria2/Motrix JSON-RPC) ----
      case "EXTERNAL_DOWNLOAD_ARIA2": {
        const rawStreams: Aria2StreamItem[] =
          msg.streams ??
          (msg.url ? [{ url: msg.url, filename: msg.filename ?? "bilibili_stream.m4s" }] : []);
        if (
          !Array.isArray(rawStreams) ||
          rawStreams.length === 0 ||
          rawStreams.some((st) => !st || !isAllowedAria2MediaUrl(st.url))
        ) {
          return { ok: false, error: "拒绝推送非 B 站媒体直链地址" };
        }

        const settings = await loadSettings();
        const gids: string[] = [];
        const messages: string[] = [];
        for (const st of rawStreams) {
          const safeFilename = sanitizeAria2Filename(st.filename);
          const res = await pushToAria2JsonRpc({
            rpcUrl: settings.external_downloader_aria2_rpc,
            secret: settings.external_downloader_aria2_secret,
            targetUrl: st.url.trim(),
            filename: safeFilename,
            referer: msg.referer ?? "https://www.bilibili.com/",
            headers: msg.headers,
          });
          appendLog(res.ok ? "info" : "warn", "Downloader", res.message);
          if (!res.ok) {
            return { ok: false, data: { gids, message: res.message }, error: res.message };
          }
          if (res.gid) gids.push(res.gid);
          messages.push(res.message);
        }

        const combinedMsg =
          rawStreams.length === 1
            ? messages[0]
            : `已推送 ${rawStreams.length} 条流到 Aria2 / Motrix (GID: ${gids.join(", ") || "OK"})`;
        return {
          ok: true,
          data: { ok: true, gid: gids[0], gids, message: combinedMsg },
        };
      }

      // ---- Area Unlock & TH History ----
      case "AREA_UNLOCK_FETCH": {
        const settings = await loadSettings();
        const res = await fetchViaAreaServer({
          settings,
          endpoint: msg.endpoint,
          queryParams: msg.params,
          preferredAreas: msg.preferredAreas,
        });
        return { ok: res.ok, data: res, error: res.error };
      }
      case "AREA_PAC_APPLY": {
        const settings = await loadSettings();
        const res = await applyAreaPacSettings(settings);
        return { ok: true, data: res };
      }
      case "SAVE_TH_HISTORY": {
        const entry = msg.entry;
        if (!entry || typeof entry.epId !== "string" || !entry.epId.trim()) {
          return { ok: false, error: "无效的 epId" };
        }
        const epId = entry.epId.trim();
        const stored = await chrome.storage.local.get(STORAGE_KEY_TH_HISTORY);
        const rawMap =
          stored?.[STORAGE_KEY_TH_HISTORY] &&
          typeof stored[STORAGE_KEY_TH_HISTORY] === "object" &&
          !Array.isArray(stored[STORAGE_KEY_TH_HISTORY])
            ? (stored[STORAGE_KEY_TH_HISTORY] as Record<string, ThHistoryEntry>)
            : {};
        const nextEntry: ThHistoryEntry = {
          epId,
          seasonId: entry.seasonId,
          cid: entry.cid,
          progressSec: Number.isFinite(entry.progressSec) ? Math.max(0, entry.progressSec) : 0,
          title: entry.title,
          updatedAt: Date.now(),
        };
        const merged: Record<string, ThHistoryEntry> = { ...rawMap, [epId]: nextEntry };
        const entries = Object.entries(merged);
        let toSave: Record<string, ThHistoryEntry> = merged;
        if (entries.length > MAX_TH_HISTORY_ENTRIES) {
          toSave = {};
          const sorted = entries
            .sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0))
            .slice(0, MAX_TH_HISTORY_ENTRIES);
          for (const [k, v] of sorted) {
            toSave[k] = v;
          }
        }
        await chrome.storage.local.set({ [STORAGE_KEY_TH_HISTORY]: toSave });
        return { ok: true, data: nextEntry };
      }
      case "GET_TH_HISTORY": {
        const epId = typeof msg.epId === "string" ? msg.epId.trim() : "";
        if (!epId) return { ok: true, data: null };
        const stored = await chrome.storage.local.get(STORAGE_KEY_TH_HISTORY);
        const map = stored?.[STORAGE_KEY_TH_HISTORY] as Record<string, ThHistoryEntry> | undefined;
        return { ok: true, data: map?.[epId] ?? null };
      }

      // ---- Share Purify & Comment Checker ----
      case "PURIFY_SHARE_URL": {
        const settings = await loadSettings();
        const clean = await purifyShareUrl(msg.url, settings.enable_av);
        return { ok: true, data: { url: clean } };
      }
      case "COMMENT_CHECK_POSTED": {
        const quick = (msg.attempt ?? 1) <= 1;
        const quickState = await probeCommentVisibility({
          oid: msg.oid,
          rpid: msg.rpid,
          rootId: msg.rootId,
          typeCode: msg.typeCode,
        });
        const quickReport = formatCommentAuditMessage(quickState, quick, msg.message);
        if (quickState === "blocked" || quickState === "deleted") {
          return { ok: true, data: { done: true, report: quickReport } };
        }
        return {
          ok: true,
          data: { done: false, retryDelayMs: msg.hasPicture ? 15_000 : 8_000, report: quickReport },
        };
      }
      case "OPEN_OPTIONS": {
        const url = chrome.runtime.getURL(`options.html${msg.section ? `#${msg.section}` : ""}`);
        await chrome.tabs.create({ url });
        return { ok: true };
      }
      default:
        return { ok: false, error: "Unknown request type" };
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    appendLog("error", "RPC", `${msg.type} failed: ${errMsg}`);
    return { ok: false, error: errMsg };
  }
}

export async function handleMessageWithSender(
  msg: BgRequest,
  sender: chrome.runtime.MessageSender
): Promise<BgResponse> {
  const authError = authorizeSender(msg, sender);
  if (authError) {
    appendLog(
      "warn",
      "Auth",
      `${authError} (${(msg as { type?: string } | null)?.type ?? "unknown"})`
    );
    return { ok: false, error: authError };
  }
  return handleMessage(msg);
}

// =========================================================================
// Lifecycle hooks (install / startup / daily alarm / message listener)
// Guarded so importing this module in Vitest/Node never crashes.
// =========================================================================
if (typeof chrome !== "undefined" && chrome.runtime?.onInstalled) {
  chrome.runtime.onInstalled.addListener(async () => {
    await ensureDebugLogsHydrated();
    const settings = await loadSettings();
    await syncBrowserRules(settings);
    chrome.alarms?.create(ALARM_DAILY_TASKS, { delayInMinutes: 0.2, periodInMinutes: 360 });
    appendLog("info", "Init", "哔哩漫游X 扩展版已初始化");
  });
}

if (typeof chrome !== "undefined" && chrome.runtime?.onStartup) {
  chrome.runtime.onStartup.addListener(async () => {
    await ensureDebugLogsHydrated();
    const settings = await loadSettings();
    await syncBrowserRules(settings);
    chrome.alarms?.create(ALARM_DAILY_TASKS, { delayInMinutes: 0.1, periodInMinutes: 360 });
  });
}

if (typeof chrome !== "undefined" && chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM_DAILY_TASKS) {
      runScheduledVipTasks().catch((err) => appendLog("error", "Alarm", String(err)));
    }
  });
}

if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message: BgRequest, sender, sendResponse) => {
    handleMessageWithSender(message, sender).then(sendResponse);
    return true; // keep channel open for async response
  });
}

// Ensure SW DNR rules (Referer/Origin for Bilibili API & CDN) & debug logs hydrate on SW wakeup
if (typeof chrome !== "undefined" && chrome.storage?.local) {
  void ensureDebugLogsHydrated();
  void loadSettings().then((s) => syncBrowserRules(s));
}
