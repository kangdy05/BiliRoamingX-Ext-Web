// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bv2av } from "../src/shared/bv-av.js";
import type { BgRequest, BgResponse, SponsorSegment } from "../src/shared/messages.js";
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  type RoamingSettings,
  STORAGE_KEY_SETTINGS,
} from "../src/shared/settings.js";

interface JsdomGlobal {
  jsdom?: {
    reconfigure: (opts: { url?: string }) => void;
  };
}

interface TrackedListener {
  target: EventTarget;
  type: string;
  listener: EventListenerOrEventListenerObject;
  options?: boolean | AddEventListenerOptions;
}

const flushTick = () => new Promise<void>((r) => setTimeout(r, 0));

describe("MAIN & ISOLATED World Injected Hooks (jsdom)", () => {
  const originalChrome = globalThis.chrome;
  const originalFetch = window.fetch;
  const originalPostMessage = window.postMessage;
  const originalMessageChannel = globalThis.MessageChannel;
  const originalPlay = HTMLMediaElement.prototype.play;

  let trackedListeners: TrackedListener[] = [];
  let createdPorts: MessagePort[] = [];
  let origWinAdd: typeof window.addEventListener;
  let origDocAdd: typeof document.addEventListener;

  function reconfigureUrl(url: string): void {
    (globalThis as JsdomGlobal).jsdom?.reconfigure({ url });
  }

  function installPostMessageAndPortTracking(): void {
    window.postMessage = ((
      message: unknown,
      _targetOrigin?: string | WindowPostMessageOptions,
      transfer?: Transferable[]
    ) => {
      const ports = Array.isArray(transfer)
        ? transfer.filter((t): t is MessagePort => t instanceof MessagePort)
        : [];
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: message,
            source: window,
            ports,
          })
        );
      });
    }) as typeof window.postMessage;

    const BaseMC = originalMessageChannel;
    globalThis.MessageChannel = class TrackedMessageChannel extends BaseMC {
      constructor() {
        super();
        createdPorts.push(this.port1, this.port2);
      }
    };
  }

  function mockChromeBridge(
    initialSettings: Partial<RoamingSettings>,
    onSendMessage?: (req: BgRequest) => Promise<BgResponse> | BgResponse
  ) {
    let currentSettings = normalizeSettings({ ...DEFAULT_SETTINGS, ...initialSettings });
    const storageListeners = new Set<
      (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
    >();

    const sendMessageSpy = vi.fn(async (req: BgRequest): Promise<BgResponse> => {
      if (onSendMessage) return await onSendMessage(req);
      return { ok: true };
    });

    globalThis.chrome = {
      runtime: {
        id: "test-ext-id",
        sendMessage: sendMessageSpy,
      },
      storage: {
        local: {
          get: vi.fn(async (key?: string) => {
            if (!key || key === STORAGE_KEY_SETTINGS) {
              return { [STORAGE_KEY_SETTINGS]: currentSettings };
            }
            return {};
          }),
          set: vi.fn(async () => {}),
        },
        onChanged: {
          addListener: vi.fn((fn) => {
            storageListeners.add(fn);
          }),
        },
      },
    } as unknown as typeof chrome;

    return {
      sendMessageSpy,
      pushSettingsUpdate(patch: Partial<RoamingSettings>) {
        const oldVal = currentSettings;
        currentSettings = normalizeSettings({ ...currentSettings, ...patch });
        for (const fn of storageListeners) {
          fn(
            {
              [STORAGE_KEY_SETTINGS]: { oldValue: oldVal, newValue: currentSettings },
            },
            "local"
          );
        }
      },
    };
  }

  async function bootConnectedBridge(
    initialSettings: Partial<RoamingSettings>,
    onSendMessage?: (req: BgRequest) => Promise<BgResponse> | BgResponse
  ) {
    const chromeMock = mockChromeBridge(initialSettings, onSendMessage);
    await import("../src/content/bridge.js");
    // Let initial unsolicited connectPort() and syncInitialSettings() settle
    await flushTick();
    await flushTick();

    const bridgeClient = await import("../src/injected/bridge-client.js");
    bridgeClient.initBridgeClient();

    for (let i = 0; i < 10; i++) {
      await flushTick();
      if (bridgeClient.isSettingsReady() && bridgeClient.getSettingsGeneration() > 0) break;
    }

    return { chromeMock, bridgeClient };
  }

  beforeEach(() => {
    vi.resetModules();
    reconfigureUrl("https://www.bilibili.com/video/BV17x411w7KC");
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    window.sessionStorage.clear();
    window.localStorage.clear();

    trackedListeners = [];
    createdPorts = [];
    origWinAdd = window.addEventListener.bind(window);
    origDocAdd = document.addEventListener.bind(document);

    window.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions
    ) => {
      trackedListeners.push({ target: window, type, listener, options });
      return origWinAdd(type, listener, options);
    }) as typeof window.addEventListener;

    document.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions
    ) => {
      trackedListeners.push({ target: document, type, listener, options });
      return origDocAdd(type, listener, options);
    }) as typeof document.addEventListener;

    HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve()) as unknown as () => Promise<void>;
    installPostMessageAndPortTracking();
  });

  afterEach(async () => {
    vi.clearAllTimers();
    vi.useRealTimers();

    try {
      const netHook = await import("../src/injected/net-hook.js");
      netHook.resetNetHookForTest();
    } catch {
      // ignore if not loaded
    }

    for (const entry of trackedListeners) {
      entry.target.removeEventListener(entry.type, entry.listener, entry.options);
    }
    trackedListeners = [];

    for (const p of createdPorts) {
      try {
        p.onmessage = null;
        p.close();
      } catch {
        // ignore
      }
    }
    createdPorts = [];

    window.addEventListener = origWinAdd;
    document.addEventListener = origDocAdd;
    window.fetch = originalFetch;
    window.postMessage = originalPostMessage;
    globalThis.MessageChannel = originalMessageChannel;
    HTMLMediaElement.prototype.play = originalPlay;

    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome;
    } else {
      globalThis.chrome = originalChrome;
    }
  });

  it("completes MessageChannel handshake, purges legacy cache, redacts sessionStorage, and ignores forged postMessage", async () => {
    window.sessionStorage.setItem("__brx_settings_cache_v1__", '{"apiKey":"legacy-leak"}');

    const { chromeMock, bridgeClient } = await bootConnectedBridge(
      {
        upos_host: "upos-sz-mirrorali.bilivideo.com",
        hk_server: "https://hk.secret.parser",
        external_downloader_aria2_secret: "aria2-secret-value",
        area_pac_hk_proxy: "http://127.0.0.1:17891",
        ai_provider_configs: {
          selectedId: "deepseek",
          providers: [
            {
              id: "deepseek",
              name: "DeepSeek",
              baseUrl: "https://api.deepseek.com/v1",
              apiKey: "sk-page-must-never-see",
              model: "deepseek-chat",
              responseFormat: "json_object",
            },
          ],
        },
      },
      async (req) => {
        if (req.type === "PURIFY_SHARE_URL") {
          return { ok: true, data: { url: "https://www.bilibili.com/video/BV17x411w7KC" } };
        }
        return { ok: true };
      }
    );

    expect(bridgeClient.isSettingsReady()).toBe(true);
    expect(bridgeClient.getSettings().upos_host).toBe("upos-sz-mirrorali.bilivideo.com");
    expect(bridgeClient.getSettings().has_ai_configured).toBe(true);
    expect(bridgeClient.getSettings().has_area_servers).toBe(true);

    // Legacy cache removed; new __brx_public_settings_v2__ contains zero secrets
    expect(window.sessionStorage.getItem("__brx_settings_cache_v1__")).toBeNull();
    const cachedRaw = window.sessionStorage.getItem("__brx_public_settings_v2__");
    expect(cachedRaw).not.toBeNull();
    expect(cachedRaw).not.toContain("sk-page-must-never-see");
    expect(cachedRaw).not.toContain("apiKey");
    expect(cachedRaw).not.toContain("ai_provider_configs");
    expect(cachedRaw).not.toContain("aria2-secret-value");
    expect(cachedRaw).not.toContain("hk.secret.parser");
    expect(cachedRaw).not.toContain("127.0.0.1:17891");

    // Legitimate callBg RPC works over sealed MessageChannel
    const rpcRes = await bridgeClient.callBg<{ url: string }>({
      type: "PURIFY_SHARE_URL",
      url: "https://www.bilibili.com/video/BV17x411w7KC?vd_source=track",
    });
    expect(rpcRes.ok).toBe(true);
    expect(chromeMock.sendMessageSpy).toHaveBeenCalledTimes(1);

    // Forged window.postMessage after handshake receives ZERO replies and never hits chrome.runtime
    const seenMessages: unknown[] = [];
    window.addEventListener("message", (ev) => {
      seenMessages.push(ev.data);
    });

    const origPost = originalPostMessage as (
      message: unknown,
      targetOrigin: string,
      transfer?: Transferable[]
    ) => void;
    origPost.call(window, { __brx_main_ping__: 1 }, "*");
    window.postMessage({ __brx_main_ping__: 1 }, "*");
    window.postMessage({ kind: "RPC_CALL", id: "evil1", req: { type: "GET_SETTINGS" } }, "*");
    await flushTick();
    await flushTick();

    // Only the two window.postMessage test inputs arrived (no __brx_port_init__, no RPC_REPLY)
    expect(seenMessages.some((m) => Boolean((m as { __brx_port_init__?: unknown })?.__brx_port_init__))).toBe(false);
    expect(seenMessages.some((m) => (m as { kind?: string })?.kind === "RPC_REPLY")).toBe(false);
    expect(chromeMock.sendMessageSpy).toHaveBeenCalledTimes(1);
  });

  it("net-hook intercepts /x/v2/subtitle/web/view XHR, traps window.__playinfo__ dual streams, and purifies __INITIAL_STATE__", async () => {
    const { bridgeClient } = await bootConnectedBridge({
      auto_generate_subtitle: true,
      subtitle_translate_server: "google",
      add_close_subtitle: true,
      customize_home_recommend: ["advertisement"],
      play_arc_conf: true,
      ext_strip_pcdn: true,
      ext_mt_multi_upos: true,
    });
    expect(bridgeClient.isSettingsReady()).toBe(true);

    window.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/x/v2/subtitle/web/view")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              aid: 170001,
              cid: 279786,
              subtitles: [
                {
                  id: 101,
                  lan: "en-US",
                  lan_doc: "英语",
                  subtitle_url: "//aisubtitle.hdslb.com/bfs/subtitle/en.json",
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;

    const { initNetHook } = await import("../src/injected/net-hook.js");
    const { runtimeState } = await import("../src/injected/runtime-state.js");
    initNetHook();

    // 1. /x/v2/subtitle/web/view via XHR
    const xhrPayload = await new Promise<{
      data: { subtitles: Array<{ lan: string; lan_doc: string; subtitle_url: string }> };
    }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", "https://api.bilibili.com/x/v2/subtitle/web/view?oid=279786&type=1");
      xhr.addEventListener("load", () => resolve(JSON.parse(xhr.responseText)));
      xhr.addEventListener("error", () => reject(new Error("XHR failed")));
      xhr.send();
    });

    expect(runtimeState.latestAid).toBe(170001);
    expect(runtimeState.latestCid).toBe(279786);
    expect(runtimeState.latestSubtitleTracks).toHaveLength(1);
    expect(runtimeState.latestSubtitleTracks[0].url).toBe(
      "https://aisubtitle.hdslb.com/bfs/subtitle/en.json"
    );
    expect(
      xhrPayload.data.subtitles.some(
        (t) =>
          t.lan === "zh-CN" &&
          t.subtitle_url.includes("brx_sub_op=translate") &&
          t.lan_doc.includes("谷歌翻译")
      )
    ).toBe(true);
    expect(xhrPayload.data.subtitles.some((t) => t.lan === "brx-close")).toBe(true);

    // 2. window.__playinfo__ dual video+audio capture + PCDN stripping
    const win = window as unknown as Record<string, unknown>;
    win.__playinfo__ = {
      code: 0,
      data: {
        dash: {
          video: [
            {
              baseUrl: "https://xy1.mcdn.bilivideo.cn:4483/upgcxcode/1/2/v.m4s?bw=128000",
              backupUrl: ["https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/1/2/v.m4s?bw=128000"],
            },
          ],
          audio: [
            {
              baseUrl: "https://upos-sz-mirrorali.bilivideo.com/upgcxcode/1/2/a.m4s?bw=64000",
              backupUrl: [],
            },
          ],
        },
      },
    };
    const pi = win.__playinfo__ as {
      data: { dash: { video: Array<{ baseUrl: string }>; audio: Array<{ baseUrl: string }> } };
    };
    expect(pi.data.dash.video[0].baseUrl).toContain("upos-sz-mirrorcos.bilivideo.com");
    expect(pi.data.dash.video[0].baseUrl).toContain("bw=1280000");
    expect(runtimeState.latestVideoStreamUrl).toBe(pi.data.dash.video[0].baseUrl);
    expect(runtimeState.latestAudioStreamUrl).toBe(pi.data.dash.audio[0].baseUrl);
    expect(runtimeState.latestPlayableStreamUrl).toBe(pi.data.dash.video[0].baseUrl);

    // 3. window.__INITIAL_STATE__ SSR purification (recommendData.item + play_arc_conf)
    win.__INITIAL_STATE__ = {
      recommendData: {
        item: [
          { is_ad: true, title: "商业广告卡片" },
          { bvid: "BV17x411w7KC", title: "优质内容", stat: { view: 50000 } },
        ],
      },
      videoData: {
        title: "测试视频标题",
        rights: { download: 0, no_reprint: 1 },
      },
    };
    const st = win.__INITIAL_STATE__ as {
      recommendData: { item: Array<{ bvid?: string }> };
      videoData: { rights: { download: number; no_reprint: number } };
    };
    expect(st.recommendData.item).toHaveLength(1);
    expect(st.recommendData.item[0].bvid).toBe("BV17x411w7KC");
    expect(st.videoData.rights.download).toBe(1);
    expect(st.videoData.rights.no_reprint).toBe(0);
    expect(runtimeState.latestVideoTitle).toBe("测试视频标题");
  });

  it("player-hook 1.2s tick preserves initial captures and handles ArrowRight short tap (+5s) vs long press + blur restore", async () => {
    await bootConnectedBridge({
      long_press_playback_speed: 3,
      disable_player_long_press: false,
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });

    const wrap = document.createElement("div");
    wrap.className = "bpx-player-video-wrap";
    const video = document.createElement("video");
    Object.defineProperty(video, "duration", { value: 300, configurable: true });
    video.currentTime = 10;
    video.playbackRate = 1.25;
    wrap.appendChild(video);
    document.body.appendChild(wrap);

    const { runtimeState } = await import("../src/injected/runtime-state.js");
    const { initPlayerHook } = await import("../src/injected/player-hook.js");

    // Pre-populate early __playinfo__ & subtitle capture for current page URL
    runtimeState.latestVideoStreamUrl = "https://upos-sz-mirrorali.bilivideo.com/upgcxcode/v.m4s";
    runtimeState.streamCapturedAtUrl = "/video/BV17x411w7KC";
    runtimeState.latestSubtitleBcc = [{ from: 0, to: 5, content: "Initial line" }];
    runtimeState.subtitleCapturedAtUrl = "/video/BV17x411w7KC";

    initPlayerHook();

    // Advance 1.2s interval tick (plus hydration 400ms) -> initial captures stay preserved
    await vi.advanceTimersByTimeAsync(1250);
    expect(runtimeState.latestVideoStreamUrl).toBe(
      "https://upos-sz-mirrorali.bilivideo.com/upgcxcode/v.m4s"
    );
    expect(runtimeState.latestSubtitleBcc).toHaveLength(1);

    // SPA navigation to new video WITH fresh capture -> 1.2s tick preserves it
    window.history.pushState({}, "", "/video/BV1xx411c7mD");
    runtimeState.latestVideoStreamUrl = "https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/v2.m4s";
    runtimeState.streamCapturedAtUrl = "/video/BV1xx411c7mD";
    runtimeState.latestSubtitleBcc = [{ from: 1, to: 4, content: "New video sub" }];
    runtimeState.subtitleCapturedAtUrl = "/video/BV1xx411c7mD";
    await vi.advanceTimersByTimeAsync(1250);
    expect(runtimeState.latestVideoStreamUrl).toBe(
      "https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/v2.m4s"
    );
    expect(runtimeState.latestSubtitleBcc?.[0].content).toBe("New video sub");

    // 1. ArrowRight short tap (<280ms): seeks +5s without changing playbackRate
    document.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowRight", key: "ArrowRight", bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(100);
    document.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowRight", key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(video.currentTime).toBe(15);
    expect(video.playbackRate).toBe(1.25);

    // 2. ArrowRight long press (>=280ms) -> applies 3x, keyup restores 1.25x without seeking +5s
    document.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowRight", key: "ArrowRight", bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(video.playbackRate).toBe(3);
    document.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowRight", key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(video.playbackRate).toBe(1.25);
    expect(video.currentTime).toBe(15);

    // 3. ArrowRight long press -> window blur restores 1.25x cleanly without sticking
    document.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowRight", key: "ArrowRight", bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(video.playbackRate).toBe(3);
    window.dispatchEvent(new Event("blur"));
    expect(video.playbackRate).toBe(1.25);

    // Subsequent keyup after blur must NOT seek +5s or stick playbackRate
    document.dispatchEvent(new KeyboardEvent("keyup", { code: "ArrowRight", key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(video.currentTime).toBe(15);
    expect(video.playbackRate).toBe(1.25);
  });

  it("sponsorblock-ui handles actionTypes (full, mute, poi) and ignores stale __INITIAL_STATE__ aid/cid on SPA change", async () => {
    const bv1 = "BV17x411w7KC";
    const aid1 = bv2av(bv1);
    const bv2 = "BV1xx411c7mD";
    const aid2 = bv2av(bv2);

    const segmentsByCid = new Map<number, SponsorSegment[]>([
      [
        279786,
        [
          {
            UUID: "seg-full-1",
            category: "sponsor",
            actionType: "full",
            segment: [0, 300],
            videoDuration: 300,
          },
          {
            UUID: "seg-mute-1",
            category: "selfpromo",
            actionType: "mute",
            segment: [20, 40],
            videoDuration: 300,
          },
          {
            UUID: "seg-poi-1",
            category: "poi_highlight",
            actionType: "poi",
            segment: [120, 120],
            videoDuration: 300,
          },
        ],
      ],
      [
        998877,
        [
          {
            UUID: "seg-v2-skip",
            category: "sponsor",
            actionType: "skip",
            segment: [50, 70],
            videoDuration: 300,
          },
        ],
      ],
    ]);

    const sbCalls: Array<{ bvid: string; aid: number; cid: number }> = [];

    await bootConnectedBridge(
      {
        sb_enabled: true,
        sb_category_actions: {
          sponsor: "auto_skip",
          selfpromo: "auto_skip",
          poi_highlight: "highlight",
        },
      },
      async (req) => {
        if (req.type === "SB_FETCH_SEGMENTS") {
          sbCalls.push({ bvid: req.bvid, aid: req.aid, cid: req.cid });
          return {
            ok: true,
            data: { segments: segmentsByCid.get(req.cid) ?? [], source: "remote" },
          };
        }
        return { ok: true };
      }
    );

    const area = document.createElement("div");
    area.className = "bpx-player-video-area";
    const wrap = document.createElement("div");
    wrap.className = "bpx-player-video-wrap";
    const video = document.createElement("video");
    Object.defineProperty(video, "duration", { value: 300, configurable: true });
    Object.defineProperty(video, "paused", { value: false, configurable: true });
    video.currentTime = 5;
    video.muted = false;
    wrap.appendChild(video);
    const bar = document.createElement("div");
    bar.className = "bpx-player-progress-schedule";
    const durEl = document.createElement("span");
    durEl.className = "bpx-player-ctrl-time-duration";
    durEl.textContent = "05:00";
    area.append(wrap, bar, durEl);
    document.body.appendChild(area);

    (window as unknown as Record<string, unknown>).__INITIAL_STATE__ = {
      bvid: bv1,
      aid: aid1,
      videoData: { bvid: bv1, aid: aid1, cid: 279786, duration: 300, title: "Video 1" },
    };

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });

    const { emitSubtitleTracks } = await import("../src/injected/runtime-state.js");
    const { initSponsorBlockUi } = await import("../src/injected/sponsorblock-ui.js");
    initSponsorBlockUi();

    await vi.advanceTimersByTimeAsync(550);
    // Let MessageChannel RPC settle
    for (let i = 0; i < 6; i++) {
      await new Promise<void>((r) => setImmediate(r));
    }

    expect(sbCalls).toEqual([{ bvid: bv1, aid: aid1, cid: 279786 }]);

    // Trigger playback tick at t=5:
    // - actionType: "full" must NOT seek to 300
    // - actionType: "poi" (120===120) must render jump pill
    video.currentTime = 5;
    video.dispatchEvent(new Event("timeupdate"));
    expect(video.currentTime).toBe(5);
    const pillBtn = document.querySelector<HTMLButtonElement>(".brx-sb-skip-pill .brx-sb-btn");
    expect(pillBtn).not.toBeNull();
    expect(pillBtn!.textContent).toContain("跳至精彩 (02:00)");

    // Clicking POI jump pill seeks to 120
    pillBtn!.click();
    expect(video.currentTime).toBe(120);

    // actionType: "mute" at t=25 -> mutes; at t=45 -> restores unmuted
    video.currentTime = 25;
    video.dispatchEvent(new Event("timeupdate"));
    expect(video.muted).toBe(true);

    video.currentTime = 45;
    video.dispatchEvent(new Event("timeupdate"));
    expect(video.muted).toBe(false);

    // SPA navigation to bv2 while __INITIAL_STATE__ STILL holds stale bv1/aid1/cid 279786
    window.history.pushState({}, "", `/video/${bv2}`);
    await vi.advanceTimersByTimeAsync(550);
    for (let i = 0; i < 6; i++) {
      await new Promise<void>((r) => setImmediate(r));
    }
    // Must NOT request segments with stale cid 279786 or stale aid1 for bv2!
    expect(sbCalls).toHaveLength(1);

    // Once new video's player/v2 emits tracks with new aid2 & cid 998877, fetch uses new cid
    emitSubtitleTracks(aid2, 998877, []);
    for (let i = 0; i < 6; i++) {
      await new Promise<void>((r) => setImmediate(r));
    }
    expect(sbCalls).toHaveLength(2);
    expect(sbCalls[1]).toEqual({ bvid: bv2, aid: aid2, cid: 998877 });
  });

  it("dom-purifier handles Shadow DOM <bili-comment-reply-renderer> folding, gender badge, 00:00 + multi-timestamp time_airborne, Space uncheck restore, and VIP danmaku CSS", async () => {
    reconfigureUrl("https://space.bilibili.com/987654");

    const { chromeMock } = await bootConnectedBridge({
      no_colorful_danmaku: true,
      text_fold_comment_max_lines: 3,
      comment_show_gender: true,
      time_airborne: true,
      customize_space: ["tab.dynamic", "spaceGame"],
    });
    expect(chromeMock.sendMessageSpy).toBeDefined();

    // Video element for airborne chip click verification
    const video = document.createElement("video");
    Object.defineProperty(video, "duration", { value: 1200, configurable: true });
    video.currentTime = 99;
    document.body.appendChild(video);

    // Space page tabs & modules (including 1.28.7 spaceGame)
    const dynTab = document.createElement("div");
    dynTab.className = "nav-tab__item";
    const dynTabText = document.createElement("span");
    dynTabText.className = "nav-tab__item-text";
    dynTabText.textContent = "动态";
    dynTab.appendChild(dynTabText);

    const gameSection = document.createElement("section");
    gameSection.className = "home-section";
    const gameTitle = document.createElement("h2");
    gameTitle.className = "section-wrap__title";
    gameTitle.textContent = "玩的游戏";
    gameSection.appendChild(gameTitle);
    document.body.append(dynTab, gameSection);

    // Shadow DOM <bili-comments> -> <bili-comment-thread-renderer> -> <bili-comment-replies-renderer> -> <bili-comment-reply-renderer>
    const biliComments = document.createElement("bili-comments");
    const bcShadow = biliComments.attachShadow({ mode: "open" });

    const thread = document.createElement("bili-comment-thread-renderer");
    const threadShadow = thread.attachShadow({ mode: "open" });
    bcShadow.appendChild(thread);

    const repliesBox = document.createElement("bili-comment-replies-renderer");
    const repliesShadow = repliesBox.attachShadow({ mode: "open" });
    threadShadow.appendChild(repliesBox);

    const replyRenderer = document.createElement("bili-comment-reply-renderer");
    const replyShadow = replyRenderer.attachShadow({ mode: "open" });
    repliesShadow.appendChild(replyRenderer);

    const userInfo = document.createElement("bili-comment-user-info");
    const userShadow = userInfo.attachShadow({ mode: "open" });
    const userNameDiv = document.createElement("div");
    userNameDiv.id = "user-name";
    const userLink = document.createElement("a");
    userLink.dataset.userProfileId = "987654";
    userLink.href = "https://space.bilibili.com/987654";
    userLink.textContent = "回复用户A";
    userNameDiv.appendChild(userLink);
    userShadow.appendChild(userNameDiv);
    replyShadow.appendChild(userInfo);

    const contentDiv = document.createElement("div");
    contentDiv.id = "content";
    const richText = document.createElement("bili-rich-text");
    const rtShadow = richText.attachShadow({ mode: "open" });
    const contentsEl = document.createElement("p");
    contentsEl.id = "contents";
    contentsEl.textContent = "序幕 00:00 亮点 01:23 结尾 12:34";
    rtShadow.appendChild(contentsEl);
    contentDiv.appendChild(richText);
    replyShadow.appendChild(contentDiv);

    document.body.appendChild(biliComments);

    const { runtimeState } = await import("../src/injected/runtime-state.js");
    runtimeState.commentGenderMap.set("987654", "女");

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });

    const { initDomPurifier } = await import("../src/injected/dom-purifier.js");
    initDomPurifier();

    // 1. VIP gradient danmaku CSS injected immediately
    const dynCss = document.getElementById("brx-dynamic-css")?.textContent ?? "";
    expect(dynCss).toContain("-webkit-text-fill-color: #ffffff !important;");

    // Advance past bootPostLoad (350ms)
    await vi.advanceTimersByTimeAsync(400);

    // 2. Shadow DOM reply folding CSS + click-to-expand
    const rtStyle = rtShadow.getElementById("brx-shadow-css")?.textContent ?? "";
    expect(rtStyle).toContain("-webkit-line-clamp: 3");
    expect(contentsEl.classList.contains("brx-expanded")).toBe(false);
    richText.click();
    expect(contentsEl.classList.contains("brx-expanded")).toBe(true);
    expect(contentDiv.classList.contains("brx-expanded")).toBe(true);

    // 3. Gender badge inside Shadow DOM
    expect(userShadow.textContent).toContain("♀");

    // 4. 00:00 + multi-timestamp time_airborne chips inside Shadow DOM
    const chips = Array.from(rtShadow.querySelectorAll<HTMLButtonElement>(".brx-airborne-chip"));
    expect(chips.map((c) => c.textContent)).toEqual([
      "✈ 空降 00:00",
      "✈ 空降 01:23",
      "✈ 空降 12:34",
    ]);
    chips[1].click(); // 01:23 -> 83s
    expect(video.currentTime).toBe(83);
    chips[0].click(); // 00:00 -> 0s (must work even for 0!)
    expect(video.currentTime).toBe(0);
    chips[2].click(); // 12:34 -> 754s
    expect(video.currentTime).toBe(754);

    // 5. Space module hidden then restored to style.display === "" upon unchecking
    expect(dynTab.style.display).toBe("none");
    expect(gameSection.style.display).toBe("none");

    chromeMock.pushSettingsUpdate({ customize_space: [] });
    for (let i = 0; i < 6; i++) {
      await new Promise<void>((r) => setImmediate(r));
    }
    expect(dynTab.style.display).toBe("");
    expect(gameSection.style.display).toBe("");
    expect(dynTab.dataset.brxHidden).toBeUndefined();
    expect(gameSection.dataset.brxHidden).toBeUndefined();
  });
});
