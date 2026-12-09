import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  callChatWithFallback,
  extractJsonPayload,
  filterVideosWithAi,
  isAiConfigReady,
  normalizeEndpoint,
  parseTranslations,
  resolveActiveAiConfig,
  selectForeignSubtitle,
  SPONSOR_SEGMENTS_SCHEMA,
  translateSubtitlesWithAi,
} from "../src/core/ai-client.js";
import {
  buildTranscriptWindows,
  clearAiSbCache,
  detectSegmentsFromSubtitles,
  detectSponsorSegmentsWithAi,
  getAiSbCacheSize,
  LOCAL_UUID_PREFIX,
  parseAndValidateSegments,
  pickBestSubtitleTrack,
} from "../src/core/ai-sponsorblock.js";
import { fetchSponsorSegments, voteSponsorSegment } from "../src/core/sponsorblock.js";
import { DEFAULT_SETTINGS, normalizeSettings, STORAGE_KEY_AI_SB_CACHE } from "../src/shared/settings.js";

describe("Feature 3: AI Subtitle Translation & Track Selection", () => {
  it("normalizes DeepSeek / OpenAI / Gemini / Ollama endpoints correctly", () => {
    expect(normalizeEndpoint("https://api.deepseek.com")).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(normalizeEndpoint("https://api.deepseek.com/v1/")).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(normalizeEndpoint("https://generativelanguage.googleapis.com/v1beta/openai")).toBe(
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
    );
    expect(normalizeEndpoint("https://example.com/v1/chat/completions")).toBe(
      "https://example.com/v1/chat/completions"
    );
  });

  it("strips <think> reasoning tags and Markdown json fences", () => {
    const raw = `<think>Let me translate carefully...</think>\n\`\`\`json\n{"translations":[{"id":0,"text":"你好世界"}]}\n\`\`\``;
    expect(extractJsonPayload(raw)).toBe('{"translations":[{"id":0,"text":"你好世界"}]}');
    expect(parseTranslations(raw, ["Hello world"])).toEqual(["你好世界"]);
  });

  it("selects EN first for Microsoft/Google and also JA/KO for AI server", () => {
    const jaOnly = [{ lan: "ja", url: "https://sub/ja.json" }];
    expect(selectForeignSubtitle(jaOnly, "microsoft")).toBeNull();
    expect(selectForeignSubtitle(jaOnly, "google")).toBeNull();
    expect(selectForeignSubtitle(jaOnly, "ai")?.lan).toBe("ja");

    const enAndJa = [
      { lan: "ja", url: "https://sub/ja.json" },
      { lan: "en-US", url: "https://sub/en.json" },
    ];
    expect(selectForeignSubtitle(enAndJa, "ai")?.lan).toBe("en-US");
  });

  it("automatically downgrades response_format on HTTP 400 and translates multi-batch lines", async () => {
    let calls = 0;
    let downgraded = false;

    const mockFetch: typeof fetch = async (_url, init) => {
      calls++;
      const body = JSON.parse(String(init?.body)) as {
        response_format?: unknown;
        messages: Array<{ content: string }>;
      };
      if (body.response_format) {
        return new Response('{"error":"response_format not supported"}', { status: 400 });
      }
      downgraded = true;
      const userMsg = body.messages[1].content;
      const jsonPart = userMsg.slice(userMsg.indexOf("subtitles_json:\n") + "subtitles_json:\n".length);
      const parsed = JSON.parse(jsonPart) as { subtitles: Array<{ id: number; text: string }> };
      const translated = parsed.subtitles.map((s) => ({ id: s.id, text: `译:${s.text}` }));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ translations: translated }) } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const lines = Array.from({ length: 65 }, (_, i) => `Line ${i}`);
    const result = await translateSubtitlesWithAi({
      config: {
        providerId: "test",
        providerName: "Test",
        endpoint: "https://mock.ai/v1/chat/completions",
        apiKey: "sk-test",
        model: "test-model",
        rfMode: "json_object",
      },
      lines,
      videoTitle: "Test Video",
      fetchFn: mockFetch,
    });

    expect(downgraded).toBe(true);
    expect(calls).toBeGreaterThanOrEqual(4); // 2 batches x (1st 400 + 2nd retry)
    expect(result.length).toBe(65);
    expect(result[0]).toBe("译:Line 0");
    expect(result[64]).toBe("译:Line 64");
  });

  it("filters videos using AI video filter (1.28.7)", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"block_ids":["BV1clickbait"]}' } }],
        }),
        { status: 200 }
      );

    const blocked = await filterVideosWithAi({
      config: {
        providerId: "test",
        providerName: "Test",
        endpoint: "https://mock.ai/v1/chat/completions",
        apiKey: "sk-test",
        model: "test",
        rfMode: "json_object",
      },
      prompt: "屏蔽震惊体标题党",
      items: [
        { id: "BV1clickbait", title: "震惊！99%的人都不知道", author: "营销号" },
        { id: "BV1good", title: "Rust 异步运行时原理详解", author: "技术UP" },
      ],
      fetchFn: mockFetch,
    });
    expect(blocked).toEqual(["BV1clickbait"]);
  });

  it("sends strict json_schema payload and performs 2-step HTTP 400 downgrade (json_schema -> json_object -> none)", async () => {
    const seenResponseFormats: Array<unknown> = [];

    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        response_format?: unknown;
      };
      seenResponseFormats.push(body.response_format ?? null);

      if (seenResponseFormats.length <= 2) {
        return new Response('{"error":"unsupported response_format"}', { status: 400 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"segments":[]}' } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const content = await callChatWithFallback({
      endpoint: "https://mock.ai/v1/chat/completions",
      apiKey: "sk-schema",
      model: "gpt-4o-mini",
      systemPrompt: "Detect sponsor segments",
      userContent: "transcript...",
      rfMode: "json_schema",
      jsonSchema: SPONSOR_SEGMENTS_SCHEMA,
      temperature: 0.1,
      timeoutMs: 10_000,
      fetchFn: mockFetch,
    });

    expect(content).toBe('{"segments":[]}');
    expect(seenResponseFormats).toHaveLength(3);
    expect(seenResponseFormats[0]).toEqual({
      type: "json_schema",
      json_schema: {
        name: SPONSOR_SEGMENTS_SCHEMA.name,
        strict: true,
        schema: SPONSOR_SEGMENTS_SCHEMA.schema,
      },
    });
    expect(seenResponseFormats[1]).toEqual({ type: "json_object" });
    expect(seenResponseFormats[2]).toBeNull();
  });

  it("treats local Ollama endpoint http://127.0.0.1:11434/v1 as ready without API key and omits Authorization header", async () => {
    const cfg = resolveActiveAiConfig({
      selectedId: "custom",
      providers: [
        {
          id: "custom",
          name: "Ollama Local",
          baseUrl: "http://127.0.0.1:11434/v1",
          apiKey: "",
          model: "qwen2.5:7b",
          responseFormat: "auto",
        },
      ],
    });
    expect(cfg).not.toBeNull();
    expect(cfg!.endpoint).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(isAiConfigReady(cfg)).toBe(true);

    // Public HTTPS endpoint still requires API key
    const publicNoKey = resolveActiveAiConfig({
      selectedId: "openai",
      providers: [
        {
          id: "openai",
          name: "OpenAI",
          baseUrl: "https://api.openai.com/v1",
          apiKey: "",
          model: "gpt-4o-mini",
          responseFormat: "json_object",
        },
      ],
    });
    expect(isAiConfigReady(publicNoKey)).toBe(false);

    let capturedHeaders: Record<string, string> | undefined;
    const result = await translateSubtitlesWithAi({
      config: cfg!,
      lines: ["Hello Ollama"],
      fetchFn: async (_url, init) => {
        capturedHeaders = init?.headers as Record<string, string>;
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"translations":[{"id":0,"text":"你好 Ollama"}]}' } }],
          }),
          { status: 200 }
        );
      },
    });

    expect(result).toEqual(["你好 Ollama"]);
    expect(capturedHeaders).toBeDefined();
    expect(Object.keys(capturedHeaders!).some((k) => k.toLowerCase() === "authorization")).toBe(false);
  });
});

describe("Feature 5: Re:BSB + AI Local SponsorBlock Engine & Guardrails", () => {
  const originalChrome = globalThis.chrome;

  beforeEach(async () => {
    await clearAiSbCache();
  });

  afterEach(async () => {
    await clearAiSbCache();
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome;
    } else {
      globalThis.chrome = originalChrome;
    }
  });

  it("picks subtitle tracks in strict two-phase priority (exact -> prefix)", () => {
    expect(
      pickBestSubtitleTrack([
        { lan: "zh-Hant", url: "//sub/hant.json" },
        { lan: "ai-zh", url: "//sub/ai-zh.json" },
        { lan: "zh-CN", url: "//sub/zh-cn.json" },
      ])?.lan
    ).toBe("zh-CN");

    expect(
      pickBestSubtitleTrack([
        { lan: "en-US", url: "//sub/en.json" },
        { lan: "ai-zh", url: "//sub/ai-zh.json" },
      ])?.lan
    ).toBe("ai-zh");
  });

  it("compacts subtitle utterances into ~8s/75-char timestamped blocks & windows", () => {
    const cues = Array.from({ length: 120 }, (_, i) => ({
      from: i * 3,
      to: i * 3 + 2.5,
      content: `这是第 ${i} 句测试字幕内容，用来验证窗口压缩与重叠切片。`,
    }));
    const windows = buildTranscriptWindows(cues, 800, 45, 3);
    expect(windows.length).toBeGreaterThan(1);
    expect(windows.length).toBeLessThanOrEqual(3);
    expect(windows[0]).toMatch(/^\[\d+(?:\.\d)?-\d+(?:\.\d)?\] /);
  });

  it("enforces anti-false-positive guardrails (confidence >= 0.70, min 3s, <=45% single, <=55% total)", () => {
    const allowed = new Set(["sponsor", "selfpromo", "interaction"]);
    const raw = JSON.stringify({
      segments: [
        { category: "sponsor", start: 60, end: 110, confidence: 0.92, reason: "口播推广" },
        { category: "sponsor", start: 120, end: 122, confidence: 0.95, reason: "太短(<3s)" },
        { category: "sponsor", start: 200, end: 230, confidence: 0.55, reason: "置信度不足" },
        { category: "outro", start: 280, end: 300, confidence: 0.99, reason: "不在允许分类中" },
      ],
    });
    const res = parseAndValidateSegments(raw, 300, allowed, 3);
    expect(res).toHaveLength(1);
    expect(res[0].startSec).toBe(60);
    expect(res[0].endSec).toBe(110);

    // Reject hallucinated segment covering > 45% of video
    const hallucinated = JSON.stringify({
      segments: [{ category: "sponsor", start: 10, end: 250, confidence: 0.99 }],
    });
    expect(parseAndValidateSegments(hallucinated, 300, allowed, 3)).toHaveLength(0);
  });

  it("fails over Re:BSB primary -> backup -> AI local fallback and protects local UUID from remote voting", async () => {
    let hitPrimary = false;
    let hitBackup = false;
    let hitAi = false;

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith("https://primary.test")) {
        hitPrimary = true;
        return new Response("Server Down", { status: 503 });
      }
      if (url.startsWith("https://backup.test")) {
        hitBackup = true;
        return new Response("Not Found", { status: 404 });
      }
      if (url.includes("subtitle/ai-zh.json")) {
        return new Response(
          JSON.stringify({
            body: [
              { from: 0, to: 10, content: "大家好欢迎来到本期测评" },
              { from: 60, to: 85, content: "感谢金主爸爸赞助，点击评论区置顶链接领券立减50元" },
              { from: 86, to: 180, content: "接下来继续看性能测试数据" },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("mock.ai/v1/chat/completions")) {
        hitAi = true;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    segments: [
                      {
                        category: "sponsor",
                        start: 60,
                        end: 85,
                        confidence: 0.94,
                        reason: "评论区置顶链接领券推广",
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("404", { status: 404 });
    };

    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      sb_enabled: true,
      sb_server: "https://primary.test",
      sb_backup_server: "https://backup.test",
      ext_ai_sb_mode: "fallback",
      ai_provider_configs: {
        selectedId: "custom",
        providers: [
          {
            id: "custom",
            name: "Mock",
            baseUrl: "https://mock.ai/v1",
            apiKey: "sk-key",
            model: "mock-model",
            responseFormat: "json_object",
          },
        ],
      },
    });

    const out = await fetchSponsorSegments({
      settings,
      bvid: "BV1xx411c7mD",
      aid: 170001,
      cid: 279786,
      durationSec: 180,
      videoTitle: "手机实测",
      subtitleTracks: [{ lan: "ai-zh", url: "https://sub.test/subtitle/ai-zh.json" }],
      fetchFn: mockFetch,
    });

    expect(hitPrimary).toBe(true);
    expect(hitBackup).toBe(true);
    expect(hitAi).toBe(true);
    expect(out.source).toBe("ai-local");
    expect(out.segments).toHaveLength(1);
    expect(out.segments[0].UUID.startsWith(LOCAL_UUID_PREFIX)).toBe(true);

    // Local UUID must be blocked from remote voting with exact mother message
    const voteRes = await voteSponsorSegment({
      settings,
      uuid: out.segments[0].UUID,
      vote: 1,
      userId: "anon123",
      fetchFn: mockFetch,
    });
    expect(voteRes.ok).toBe(false);
    expect(voteRes.blockedLocal).toBe(true);
    expect(voteRes.message).toBe("该片段由本地 AI 字幕识别生成，无需提交远程投票");
  });

  it("handles end-to-end detectSegmentsFromSubtitles directly", async () => {
    const segs = await detectSegmentsFromSubtitles({
      config: {
        providerId: "m",
        providerName: "m",
        endpoint: "https://mock/v1/chat/completions",
        apiKey: "k",
        model: "m",
        rfMode: "json_object",
      },
      videoTitle: "日常分享",
      videoDurationSec: 200,
      allowedCategories: new Set(["sponsor"]),
      minSegSec: 3,
      lines: [
        { from: 0, to: 10, content: "开场白" },
        { from: 50, to: 80, content: "报暗号优惠购买" },
      ],
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '{"segments":[{"category":"sponsor","start":50,"end":80,"confidence":0.95}]}',
                },
              },
            ],
          })
        ),
    });
    expect(segs).toHaveLength(1);
  });

  it("merges multi-entry Re:BSB hash prefix response for matching videoID cleanly", async () => {
    const bv = "BV17x411w7KC";
    const s1 = {
      UUID: "seg-uuid-1",
      category: "sponsor",
      actionType: "skip" as const,
      segment: [15, 45] as [number, number],
      videoDuration: 300,
    };
    const s2 = {
      UUID: "seg-uuid-2",
      category: "selfpromo",
      actionType: "skip" as const,
      segment: [120, 140] as [number, number],
      videoDuration: 300,
    };
    const otherVideoSeg = {
      UUID: "seg-other-video",
      category: "sponsor",
      actionType: "skip" as const,
      segment: [10, 20] as [number, number],
      videoDuration: 300,
    };

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify([
          { videoID: bv, segments: [s1] },
          { videoID: bv, segments: [s2, s1] }, // s2 + duplicate s1 UUID across entries
          { videoID: "BV1otherHash9", segments: [otherVideoSeg] },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      sb_enabled: true,
      sb_server: "https://primary.test",
      sb_backup_server: "https://backup.test",
      ext_ai_sb_mode: "off",
    });

    const out = await fetchSponsorSegments({
      settings,
      bvid: bv,
      aid: 170001,
      cid: 279786,
      durationSec: 300,
      fetchFn: mockFetch,
    });

    expect(out.source).toBe("remote");
    expect(out.segments).toHaveLength(2);
    expect(out.segments.map((s) => s.UUID)).toEqual(["seg-uuid-1", "seg-uuid-2"]);
    expect(out.segments.every((s) => s.source === "remote")).toBe(true);
  });

  it("fails over voteSponsorSegment from primary HTTP 502 to backup HTTP 200", async () => {
    const calledUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.startsWith("https://primary.test/")) {
        return new Response("Bad Gateway", { status: 502 });
      }
      if (url.startsWith("https://backup.test/")) {
        return new Response("OK", { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      sb_server: "https://primary.test",
      sb_backup_server: "https://backup.test",
    });

    const res = await voteSponsorSegment({
      settings,
      uuid: "remote-seg-uuid-1",
      vote: 1,
      category: "sponsor",
      userId: "anon123",
      fetchFn: mockFetch,
    });

    expect(res.ok).toBe(true);
    expect(res.message).toBe("投票已提交");
    expect(calledUrls).toHaveLength(2);
    expect(calledUrls[0]).toContain("https://primary.test/api/voteOnSponsorTime");
    expect(calledUrls[1]).toContain("https://backup.test/api/voteOnSponsorTime");
  });

  it("persists 6-hour AI SponsorBlock cache in chrome.storage.local, hydrates across restarts, and clears cleanly", async () => {
    const backingStore = new Map<string, unknown>();
    const mockLocalStorage = {
      get: vi.fn(async (keys?: string | string[] | null) => {
        if (typeof keys === "string") {
          return keys in Object.fromEntries(backingStore) ? { [keys]: backingStore.get(keys) } : {};
        }
        return Object.fromEntries(backingStore);
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) {
          backingStore.set(k, structuredClone(v));
        }
      }),
      remove: vi.fn(async (keys: string | string[]) => {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) backingStore.delete(k);
      }),
    };

    globalThis.chrome = {
      storage: { local: mockLocalStorage as unknown as chrome.storage.LocalStorageArea },
    } as unknown as typeof chrome;

    await clearAiSbCache();
    expect(await getAiSbCacheSize()).toBe(0);

    let aiCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("subtitle/zh.json")) {
        return new Response(
          JSON.stringify({
            body: [
              { from: 0, to: 10, content: "正片开始" },
              { from: 60, to: 90, content: "感谢金主赞助推广，链接在置顶评论" },
              { from: 91, to: 200, content: "继续正片" },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("mock.ai/v1/chat/completions")) {
        aiCalls++;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    segments: [
                      {
                        category: "sponsor",
                        start: 60,
                        end: 90,
                        confidence: 0.95,
                        reason: "赞助推广",
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("404", { status: 404 });
    };

    const aiCfg = {
      providerId: "custom",
      providerName: "MockAI",
      endpoint: "https://mock.ai/v1/chat/completions",
      apiKey: "sk-test",
      model: "mock-model",
      rfMode: "json_object" as const,
    };

    const first = await detectSponsorSegmentsWithAi({
      config: aiCfg,
      aid: 170001,
      cid: 279786,
      durationSec: 200,
      videoTitle: "缓存测试视频",
      categoriesCsv: "sponsor,selfpromo",
      minSegSec: 3,
      subtitleTracks: [{ lan: "zh-CN", url: "https://sub.test/subtitle/zh.json" }],
      fetchFn: mockFetch,
    });
    expect(first).toHaveLength(1);
    expect(aiCalls).toBe(1);
    expect(await getAiSbCacheSize()).toBe(1);
    expect(backingStore.has(STORAGE_KEY_AI_SB_CACHE)).toBe(true);

    // Second call uses cached result without calling AI
    const second = await detectSponsorSegmentsWithAi({
      config: aiCfg,
      aid: 170001,
      cid: 279786,
      durationSec: 200,
      videoTitle: "缓存测试视频",
      categoriesCsv: "sponsor,selfpromo",
      minSegSec: 3,
      subtitleTracks: [{ lan: "zh-CN", url: "https://sub.test/subtitle/zh.json" }],
      fetchFn: mockFetch,
    });
    expect(second).toHaveLength(1);
    expect(aiCalls).toBe(1);

    // Inject an expired (> 6h) entry into persisted storage and re-import module to test cold hydration
    const persisted = backingStore.get(STORAGE_KEY_AI_SB_CACHE) as Record<string, unknown>;
    backingStore.set(STORAGE_KEY_AI_SB_CACHE, {
      ...persisted,
      "999999:888888:sponsor": {
        segments: [{ category: "sponsor", startSec: 10, endSec: 20, confidence: 0.9, reason: "old" }],
        durationSec: 120,
        timestampMs: Date.now() - 7 * 60 * 60 * 1000,
      },
    });

    vi.resetModules();
    const freshMod = await import("../src/core/ai-sponsorblock.js");
    expect(await freshMod.getAiSbCacheSize()).toBe(1); // expired entry pruned on hydration

    const hydratedHit = await freshMod.detectSponsorSegmentsWithAi({
      config: aiCfg,
      aid: 170001,
      cid: 279786,
      durationSec: 200,
      videoTitle: "缓存测试视频",
      categoriesCsv: "sponsor,selfpromo",
      minSegSec: 3,
      subtitleTracks: [{ lan: "zh-CN", url: "https://sub.test/subtitle/zh.json" }],
      fetchFn: async () => {
        throw new Error("Should not hit network when hydrated cache is valid");
      },
    });
    expect(hydratedHit).toHaveLength(1);
    expect(hydratedHit[0].segment).toEqual([60, 90]);

    await freshMod.clearAiSbCache();
    expect(await freshMod.getAiSbCacheSize()).toBe(0);
    expect(backingStore.has(STORAGE_KEY_AI_SB_CACHE)).toBe(false);
  });
});
