/**
 * BiliRoamingX-Ext Web — MV3 Background Service Worker
 *
 * Central privileged coordinator:
 * - Settings persistence & backup/restore (chrome.storage.local)
 * - DNR rules sync (disable_avif, disallow_collect_privacy_info)
 * - Optional chrome.proxy PAC sync (area_pac_enabled, default OFF)
 * - Monthly 5 B-coin Auto-Charge + VIP Coupon Auto-Receiver (startup + daily alarm)
 * - CORS-free AI API client (Subtitle Translation, AI SponsorBlock, AI Video Filter)
 * - Microsoft / Google subtitle translators + OpenCC Traditional->Simplified
 * - Re:BilibiliSponsorBlock primary/backup client + server health check
 * - UPOS speed test engine
 * - Aria2/Motrix JSON-RPC push
 * - Share URL purification (b23.tv resolution)
 * - Anonymous comment censorship checker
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
import type { BgRequest, BgResponse, DebugLogEntry } from "../shared/messages.js";
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  RoamingSettings,
  STORAGE_KEY_SETTINGS,
} from "../shared/settings.js";

const ALARM_DAILY_TASKS = "brx_daily_vip_tasks";
const DNR_RULE_PRIVACY_1 = 9101;
const DNR_RULE_PRIVACY_2 = 9102;
const DNR_RULE_DISABLE_AVIF = 9103;
const DNR_RULE_SW_API_HEADERS = 9104;
const DNR_RULE_SW_CDN_HEADERS = 9105;
const MAX_DEBUG_LOGS = 400;

const debugLogs: DebugLogEntry[] = [];
let cachedSettings: RoamingSettings | null = null;
let sbAnonymousUserId = "";

function appendLog(level: "info" | "warn" | "error", tag: string, message: string): void {
  debugLogs.push({ ts: Date.now(), level, tag, message });
  if (debugLogs.length > MAX_DEBUG_LOGS) {
    debugLogs.splice(0, debugLogs.length - MAX_DEBUG_LOGS);
  }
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
  try {
    const extDomain = chrome.runtime.id;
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
  } catch (err) {
    appendLog("warn", "DNR", `更新网络规则失败: ${String(err)}`);
  }

  // 2. Optional PAC proxy sync (only touches chrome.proxy when user turns on area_pac_enabled)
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

async function runAutoCharge(manual: boolean): Promise<{ ok: boolean; charged: boolean; message: string }> {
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

// =========================================================================
// Lifecycle hooks (install / startup / daily alarm)
// =========================================================================
chrome.runtime.onInstalled.addListener(async () => {
  const settings = await loadSettings();
  await syncBrowserRules(settings);
  chrome.alarms.create(ALARM_DAILY_TASKS, { delayInMinutes: 0.2, periodInMinutes: 360 });
  appendLog("info", "Init", "哔哩漫游X 扩展版已初始化");
});

chrome.runtime.onStartup.addListener(async () => {
  const settings = await loadSettings();
  await syncBrowserRules(settings);
  chrome.alarms.create(ALARM_DAILY_TASKS, { delayInMinutes: 0.1, periodInMinutes: 360 });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_DAILY_TASKS) {
    runScheduledVipTasks().catch((err) => appendLog("error", "Alarm", String(err)));
  }
});

// =========================================================================
// RPC Dispatcher
// =========================================================================
async function handleMessage(msg: BgRequest): Promise<BgResponse> {
  try {
    switch (msg.type) {
      case "GET_SETTINGS": {
        return { ok: true, data: await loadSettings() };
      }
      case "SAVE_SETTINGS": {
        const cur = await loadSettings();
        const updated = await saveSettings({ ...cur, ...msg.patch });
        return { ok: true, data: updated };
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
        const parsed = JSON.parse(msg.json) as { settings?: Partial<RoamingSettings> } & Partial<RoamingSettings>;
        const rawSettings = parsed.settings ?? parsed;
        const updated = await saveSettings(normalizeSettings(rawSettings));
        return { ok: true, data: updated };
      }
      case "GET_LOGS": {
        return { ok: true, data: [...debugLogs] };
      }
      case "CLEAR_LOGS": {
        debugLogs.length = 0;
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
          appendLog("info", "SponsorBlock", `命中 ${result.segments.length} 段 (${result.source}) for ${msg.bvid}`);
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
        clearAiSbCache();
        return { ok: true, data: { size: 0 } };
      }
      case "AI_SB_CACHE_SIZE": {
        return { ok: true, data: { size: getAiSbCacheSize() } };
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
          return { ok: true, data: { sample: out[0], provider: aiCfg.providerName, model: aiCfg.model } };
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
        const settings = await loadSettings();
        const res = await pushToAria2JsonRpc({
          rpcUrl: settings.external_downloader_aria2_rpc,
          secret: settings.external_downloader_aria2_secret,
          targetUrl: msg.url,
          filename: msg.filename,
          referer: msg.referer ?? "https://www.bilibili.com/",
          headers: msg.headers,
        });
        appendLog(res.ok ? "info" : "warn", "Downloader", res.message);
        return { ok: res.ok, data: res, error: res.ok ? undefined : res.message };
      }

      // ---- Area Unlock ----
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

      // ---- Share Purify & Comment Checker ----
      case "PURIFY_SHARE_URL": {
        const settings = await loadSettings();
        const clean = await purifyShareUrl(msg.url, settings.enable_av);
        return { ok: true, data: { url: clean } };
      }
      case "COMMENT_CHECK_POSTED": {
        const quickState = await probeCommentVisibility({
          oid: msg.oid,
          rpid: msg.rpid,
          typeCode: msg.typeCode,
        });
        const quickReport = formatCommentAuditMessage(quickState, true, msg.message);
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

chrome.runtime.onMessage.addListener((message: BgRequest, _sender, sendResponse) => {
  handleMessage(message).then(sendResponse);
  return true; // keep channel open for async response
});

// Ensure SW DNR rules (Referer/Origin for Bilibili API & CDN) are active on every SW wakeup/reload
void loadSettings().then((s) => syncBrowserRules(s));
