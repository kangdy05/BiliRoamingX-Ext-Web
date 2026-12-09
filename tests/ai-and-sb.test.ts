import { beforeEach, describe, expect, it } from "vitest";
import {
  extractJsonPayload,
  filterVideosWithAi,
  normalizeEndpoint,
  parseTranslations,
  selectForeignSubtitle,
  translateSubtitlesWithAi,
} from "../src/core/ai-client.js";
import {
  buildTranscriptWindows,
  clearAiSbCache,
  detectSegmentsFromSubtitles,
  LOCAL_UUID_PREFIX,
  parseAndValidateSegments,
  pickBestSubtitleTrack,
} from "../src/core/ai-sponsorblock.js";
import { fetchSponsorSegments, voteSponsorSegment } from "../src/core/sponsorblock.js";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/shared/settings.js";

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
});

describe("Feature 5: Re:BSB + AI Local SponsorBlock Engine & Guardrails", () => {
  beforeEach(() => clearAiSbCache());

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
});
