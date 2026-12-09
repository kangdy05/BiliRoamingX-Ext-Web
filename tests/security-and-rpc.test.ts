import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BgRequest } from "../src/shared/messages.js";
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  sanitizeSettingsForPage,
  STORAGE_KEY_SETTINGS,
} from "../src/shared/settings.js";

describe("Security: sanitizeSettingsForPage Redaction", () => {
  it("strips all secrets, server URLs, proxies, and prompts while preserving boolean capability flags", () => {
    const dirty = normalizeSettings({
      ...DEFAULT_SETTINGS,
      ai_provider_configs: {
        selectedId: "deepseek",
        providers: [
          {
            id: "deepseek",
            name: "DeepSeek",
            baseUrl: "https://api.deepseek.com/v1",
            apiKey: "sk-live-secret-token-999",
            model: "deepseek-chat",
            responseFormat: "json_object",
          },
        ],
      },
      ai_subtitle_translation_prompt: "秘密翻译提示词",
      ai_video_filter_prompt: "屏蔽标题党和震惊体",
      external_downloader_aria2_rpc: "http://127.0.0.1:6800/jsonrpc",
      external_downloader_aria2_secret: "aria2-super-secret",
      cn_server: "https://cn.parser.example",
      hk_server: "https://hk.parser.example",
      tw_server: "https://tw.parser.example",
      th_server: "https://th.parser.example",
      area_pac_hk_proxy: "http://127.0.0.1:17891",
      area_pac_tw_proxy: "http://127.0.0.1:17892",
      area_pac_th_proxy: "http://127.0.0.1:17893",
      area_pac_cn_proxy: "http://127.0.0.1:17894",
      ext_auto_charge_5b_uid: "12345678",
      ext_auto_charge_5b_uname: "机密UP主",
      ext_auto_charge_5b_last_log: "charged order ORD-123",
    });

    const pub = sanitizeSettingsForPage(dirty) as unknown as Record<string, unknown>;
    const serialized = JSON.stringify(pub);

    expect("apiKey" in pub).toBe(false);
    expect("ai_provider_configs" in pub).toBe(false);
    expect("ai_subtitle_translation_prompt" in pub).toBe(false);
    expect("ai_video_filter_prompt" in pub).toBe(false);
    expect("external_downloader_aria2_rpc" in pub).toBe(false);
    expect("external_downloader_aria2_secret" in pub).toBe(false);
    expect("cn_server" in pub).toBe(false);
    expect("hk_server" in pub).toBe(false);
    expect("tw_server" in pub).toBe(false);
    expect("th_server" in pub).toBe(false);
    expect("area_pac_hk_proxy" in pub).toBe(false);
    expect("area_pac_tw_proxy" in pub).toBe(false);
    expect("area_pac_th_proxy" in pub).toBe(false);
    expect("area_pac_cn_proxy" in pub).toBe(false);
    expect("ext_auto_charge_5b_uid" in pub).toBe(false);
    expect("ext_auto_charge_5b_uname" in pub).toBe(false);
    expect("ext_auto_charge_5b_last_log" in pub).toBe(false);

    expect(serialized).not.toContain("apiKey");
    expect(serialized).not.toContain("sk-live-secret-token-999");
    expect(serialized).not.toContain("aria2-super-secret");
    expect(serialized).not.toContain("https://hk.parser.example");
    expect(serialized).not.toContain("127.0.0.1:17891");
    expect(serialized).not.toContain("屏蔽标题党和震惊体");

    expect(pub.has_ai_configured).toBe(true);
    expect(pub.has_ai_video_filter_prompt).toBe(true);
    expect(pub.has_area_servers).toBe(true);

    // Also verify false flags when unconfigured and true for local Ollama without API key
    const emptyPub = sanitizeSettingsForPage(DEFAULT_SETTINGS);
    expect(emptyPub.has_ai_configured).toBe(false);
    expect(emptyPub.has_ai_video_filter_prompt).toBe(false);
    expect(emptyPub.has_area_servers).toBe(false);

    const ollamaPub = sanitizeSettingsForPage({
      ...DEFAULT_SETTINGS,
      ai_provider_configs: {
        selectedId: "custom",
        providers: [
          {
            id: "custom",
            name: "Ollama",
            baseUrl: "http://127.0.0.1:11434/v1",
            apiKey: "",
            model: "qwen2.5:7b",
            responseFormat: "auto",
          },
        ],
      },
    });
    expect(ollamaPub.has_ai_configured).toBe(true);
  });
});

describe("Background RPC ACL, Aria2 Validation, Auto-Charge Mutex & TH History", () => {
  const EXT_ID = "brx-test-extension-id";
  const originalChrome = globalThis.chrome;
  const originalFetch = globalThis.fetch;

  let localStore: Map<string, unknown>;
  let sessionStore: Map<string, unknown>;
  let cookiesMap: Record<string, string>;
  let bgMod: typeof import("../src/background/index.js");

  const contentSender: chrome.runtime.MessageSender = {
    id: EXT_ID,
    url: "https://www.bilibili.com/video/BV17x411w7KC",
    tab: { id: 101 } as chrome.tabs.Tab,
  };

  const extOptionsSender: chrome.runtime.MessageSender = {
    id: EXT_ID,
    url: `chrome-extension://${EXT_ID}/options.html`,
  };

  function makeStorageArea(map: Map<string, unknown>): chrome.storage.StorageArea {
    return {
      get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
        if (keys == null) return Object.fromEntries(map);
        if (typeof keys === "string") {
          return map.has(keys) ? { [keys]: structuredClone(map.get(keys)) } : {};
        }
        if (Array.isArray(keys)) {
          const out: Record<string, unknown> = {};
          for (const k of keys) {
            if (map.has(k)) out[k] = structuredClone(map.get(k));
          }
          return out;
        }
        const out: Record<string, unknown> = {};
        for (const [k, defVal] of Object.entries(keys)) {
          out[k] = map.has(k) ? structuredClone(map.get(k)) : defVal;
        }
        return out;
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) {
          map.set(k, structuredClone(v));
        }
      }),
      remove: vi.fn(async (keys: string | string[]) => {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) map.delete(k);
      }),
    } as unknown as chrome.storage.StorageArea;
  }

  beforeEach(async () => {
    vi.resetModules();
    localStore = new Map();
    sessionStore = new Map();
    cookiesMap = {
      SESSDATA: "mock-sessdata",
      bili_jct: "mock-csrf",
      DedeUserID: "10086",
    };

    globalThis.chrome = {
      runtime: {
        id: EXT_ID,
        getURL: (p: string) => `chrome-extension://${EXT_ID}/${p}`,
        onInstalled: { addListener: vi.fn() },
        onStartup: { addListener: vi.fn() },
        onMessage: { addListener: vi.fn() },
      },
      storage: {
        local: makeStorageArea(localStore),
        session: makeStorageArea(sessionStore),
      },
      cookies: {
        get: vi.fn(async (details: { name: string }) =>
          cookiesMap[details.name] ? { value: cookiesMap[details.name] } : null
        ),
      },
      alarms: {
        create: vi.fn(),
        onAlarm: { addListener: vi.fn() },
      },
      declarativeNetRequest: {
        RuleActionType: { MODIFY_HEADERS: "modifyHeaders", BLOCK: "block" },
        HeaderOperation: { SET: "set" },
        ResourceType: { XMLHTTPREQUEST: "xmlhttprequest", OTHER: "other", MEDIA: "media", IMAGE: "image" },
        updateDynamicRules: vi.fn(async () => {}),
      },
      proxy: {
        settings: {
          clear: vi.fn((_opts, cb?: () => void) => cb?.()),
          set: vi.fn((_opts, cb?: () => void) => cb?.()),
        },
      },
      tabs: {
        create: vi.fn(async () => ({ id: 200 })),
      },
    } as unknown as typeof chrome;

    bgMod = await import("../src/background/index.js");
    // Allow initial loadSettings() / ensureDebugLogsHydrated() microtasks to settle
    await new Promise((r) => setTimeout(r, 0));
  });

  afterEach(async () => {
    await bgMod.handleMessageWithSender({ type: "CLEAR_LOGS" }, extOptionsSender);
    globalThis.fetch = originalFetch;
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome;
    } else {
      globalThis.chrome = originalChrome;
    }
  });

  it("rejects privileged RPCs from bilibili.com content-script senders and untrusted origins", async () => {
    const privilegedCases: BgRequest[] = [
      { type: "GET_SETTINGS" },
      { type: "SAVE_SETTINGS", patch: { debug: true } },
      { type: "REPLACE_SETTINGS", settings: DEFAULT_SETTINGS },
      { type: "IMPORT_BACKUP", json: JSON.stringify({ settings: DEFAULT_SETTINGS }) },
      { type: "EXPORT_BACKUP" },
      { type: "AREA_PAC_APPLY" },
      { type: "AUTO_CHARGE_RUN_NOW" },
    ];

    for (const req of privilegedCases) {
      expect(bgMod.authorizeSender(req, contentSender)).toBe("Forbidden: privileged RPC");
      const res = await bgMod.handleMessageWithSender(req, contentSender);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("Forbidden");
    }

    // Untrusted external origin is rejected even on content-allowed RPCs
    const evilSender: chrome.runtime.MessageSender = {
      id: EXT_ID,
      url: "https://evil.example.com/phish",
      tab: { id: 999 } as chrome.tabs.Tab,
    };
    expect(bgMod.authorizeSender({ type: "GET_PUBLIC_SETTINGS" }, evilSender)).toBe(
      "Forbidden: untrusted sender"
    );
    const evilRes = await bgMod.handleMessageWithSender({ type: "GET_PUBLIC_SETTINGS" }, evilSender);
    expect(evilRes.ok).toBe(false);
    expect(evilRes.error).toBe("Forbidden: untrusted sender");
  });

  it("allows GET_PUBLIC_SETTINGS (redacted) and SAVE_PLAYER_PREF (clamped to [0.1, 16]) from content-script sender", async () => {
    await bgMod.handleMessageWithSender(
      {
        type: "SAVE_SETTINGS",
        patch: {
          hk_server: "https://hk.secret.example",
          external_downloader_aria2_secret: "secret-aria2",
          ai_provider_configs: {
            selectedId: "deepseek",
            providers: [
              {
                id: "deepseek",
                name: "DeepSeek",
                baseUrl: "https://api.deepseek.com/v1",
                apiKey: "sk-hidden-key",
                model: "deepseek-chat",
                responseFormat: "json_object",
              },
            ],
          },
        },
      },
      extOptionsSender
    );

    const pubRes = await bgMod.handleMessageWithSender({ type: "GET_PUBLIC_SETTINGS" }, contentSender);
    expect(pubRes.ok).toBe(true);
    const pubData = pubRes.data as Record<string, unknown>;
    expect("apiKey" in pubData).toBe(false);
    expect("ai_provider_configs" in pubData).toBe(false);
    expect("external_downloader_aria2_secret" in pubData).toBe(false);
    expect("hk_server" in pubData).toBe(false);
    expect(pubData.has_ai_configured).toBe(true);
    expect(pubData.has_area_servers).toBe(true);

    const highRes = await bgMod.handleMessageWithSender(
      { type: "SAVE_PLAYER_PREF", selected_playback_speed: 42 },
      contentSender
    );
    expect(highRes.ok).toBe(true);
    expect((highRes.data as { selected_playback_speed: number }).selected_playback_speed).toBe(16);

    const lowRes = await bgMod.handleMessageWithSender(
      { type: "SAVE_PLAYER_PREF", selected_playback_speed: 0.01 },
      contentSender
    );
    expect(lowRes.ok).toBe(true);
    expect((lowRes.data as { selected_playback_speed: number }).selected_playback_speed).toBe(0.1);

    const invalidRes = await bgMod.handleMessageWithSender(
      { type: "SAVE_PLAYER_PREF", selected_playback_speed: Number.NaN },
      contentSender
    );
    expect(invalidRes.ok).toBe(false);
  });

  it("enforces EXTERNAL_DOWNLOAD_ARIA2 URL whitelist and sanitizes ../../ filename path traversal", async () => {
    const aria2Payloads: Array<{ params: unknown[] }> = [];
    globalThis.fetch = vi.fn(async (_url, init) => {
      aria2Payloads.push(JSON.parse(String(init?.body)) as { params: unknown[] });
      return new Response(JSON.stringify({ id: "1", result: "gid-safe-1" }), { status: 200 });
    }) as unknown as typeof fetch;

    const pageUrlRes = await bgMod.handleMessageWithSender(
      {
        type: "EXTERNAL_DOWNLOAD_ARIA2",
        url: "https://www.bilibili.com/video/BV17x411w7KC",
        filename: "video.m4s",
      },
      contentSender
    );
    expect(pageUrlRes.ok).toBe(false);
    expect(pageUrlRes.error).toContain("拒绝推送");

    const evilUrlRes = await bgMod.handleMessageWithSender(
      {
        type: "EXTERNAL_DOWNLOAD_ARIA2",
        url: "https://evil.example.com/payload.exe",
        filename: "payload.exe",
      },
      contentSender
    );
    expect(evilUrlRes.ok).toBe(false);
    expect(evilUrlRes.error).toContain("拒绝推送");
    expect(aria2Payloads).toHaveLength(0);

    const allowedRes = await bgMod.handleMessageWithSender(
      {
        type: "EXTERNAL_DOWNLOAD_ARIA2",
        url: "https://upos-sz-mirrorali.bilivideo.com/upgcxcode/v.m4s",
        filename: "../../evil.m4s",
      },
      contentSender
    );
    expect(allowedRes.ok).toBe(true);
    expect(aria2Payloads).toHaveLength(1);
    const rpcOptions = aria2Payloads[0].params[1] as { out?: string };
    expect(rpcOptions.out).toBe("evil.m4s");
    expect(rpcOptions.out).not.toContain("..");
    expect(rpcOptions.out).not.toContain("/");
    expect(rpcOptions.out).not.toContain("\\");
  });

  it("enforces concurrency mutex on simultaneous AUTO_CHARGE_RUN_NOW calls (at most 1 charge API call)", async () => {
    await bgMod.handleMessageWithSender(
      {
        type: "SAVE_SETTINGS",
        patch: {
          ext_auto_charge_5b_enabled: true,
          ext_auto_charge_5b_uid: "8888",
          ext_auto_charge_5b_uname: "测试UP",
        },
      },
      extOptionsSender
    );

    let elecPayCalls = 0;
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes("/privilege/my")) {
        await new Promise((r) => setTimeout(r, 25));
        return new Response(
          JSON.stringify({
            code: 0,
            data: { list: [{ type: 1, state: 1, period_end_unix: 1999999999 }] },
          })
        );
      }
      if (url.includes("/web-interface/nav")) {
        await new Promise((r) => setTimeout(r, 25));
        return new Response(
          JSON.stringify({
            code: 0,
            data: { isLogin: true, vipStatus: 1, vipType: 2, wallet: { coupon_balance: 5 } },
          })
        );
      }
      if (url.includes("/elec/pay/quick")) {
        elecPayCalls++;
        return new Response(
          JSON.stringify({ code: 0, data: { status: 4, order_no: "ORD-MUTEX-1" } })
        );
      }
      return new Response(JSON.stringify({ code: 0 }));
    }) as unknown as typeof fetch;

    const [r1, r2] = await Promise.all([
      bgMod.handleMessageWithSender({ type: "AUTO_CHARGE_RUN_NOW" }, extOptionsSender),
      bgMod.handleMessageWithSender({ type: "AUTO_CHARGE_RUN_NOW" }, extOptionsSender),
    ]);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(elecPayCalls).toBe(1);
    const saved = localStore.get(STORAGE_KEY_SETTINGS) as { ext_auto_charge_5b_last_log?: string };
    expect(saved.ext_auto_charge_5b_last_log).toContain("ORD-MUTEX-1");
  });

  it("roundtrips SAVE_TH_HISTORY and GET_TH_HISTORY cleanly", async () => {
    const saveRes = await bgMod.handleMessageWithSender(
      {
        type: "SAVE_TH_HISTORY",
        entry: {
          epId: "ep12345",
          seasonId: "ss999",
          cid: "777888",
          progressSec: 185,
          title: "东南亚限定番剧 第01话",
        },
      },
      contentSender
    );
    expect(saveRes.ok).toBe(true);

    const getRes = await bgMod.handleMessageWithSender(
      { type: "GET_TH_HISTORY", epId: "ep12345" },
      contentSender
    );
    expect(getRes.ok).toBe(true);
    expect(getRes.data).toMatchObject({
      epId: "ep12345",
      seasonId: "ss999",
      cid: "777888",
      progressSec: 185,
      title: "东南亚限定番剧 第01话",
    });
    expect(typeof (getRes.data as { updatedAt: number }).updatedAt).toBe("number");

    const missingRes = await bgMod.handleMessageWithSender(
      { type: "GET_TH_HISTORY", epId: "ep_nonexistent" },
      contentSender
    );
    expect(missingRes.ok).toBe(true);
    expect(missingRes.data).toBeNull();
  });
});
