import { describe, expect, it } from "vitest";
import {
  buildRegionPacScript,
  inferAreasFromTitle,
  parseProxyUrlToPacDirective,
} from "../src/core/area-unlock.js";
import {
  checkAndAutoCharge5BCoin,
  shouldExecuteCharge,
} from "../src/core/auto-charge.js";
import { probeCommentVisibility } from "../src/core/comment-checker.js";
import { pushToAria2JsonRpc, renderDownloadTemplate } from "../src/core/downloader.js";
import {
  shouldFilterComment,
  shouldFilterDynamicItem,
  shouldFilterHomeCard,
  shouldFilterRelatedVideo,
  shouldFilterSearchItem,
  stripCommentWordSearchLinks,
} from "../src/core/filters.js";
import { cleanBiliUrlSync } from "../src/core/share-purify.js";
import {
  assToBcc,
  bccToSrt,
  convertTraditionalToSimplified,
  translateWithGoogle,
  vttOrSrtToBcc,
} from "../src/core/translators.js";
import { md5Hex, signWbiParams } from "../src/core/wbi.js";
import { av2bv, bv2av, resolveBiliRouteToWebUrl } from "../src/shared/bv-av.js";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/shared/settings.js";

describe("Feature 4: Monthly 5 B-Coin VIP Coupon Auto-Charge Safety Invariants", () => {
  it("enforces pure safety gate shouldExecuteCharge strictly", () => {
    expect(shouldExecuteCharge(true, 12345, 1, 5.0, false)).toBe(true);
    expect(shouldExecuteCharge(false, 12345, 1, 5.0, false)).toBe(false);
    expect(shouldExecuteCharge(true, 0, 1, 5.0, false)).toBe(false);
    expect(shouldExecuteCharge(true, 12345, 0, 5.0, false)).toBe(false); // non-VIP
    expect(shouldExecuteCharge(true, 12345, 1, 4.9, false)).toBe(false); // < 5 B-coin coupon
    expect(shouldExecuteCharge(true, 12345, 1, 5.0, true)).toBe(false); // already charged this cycle
  });

  it("refuses to touch paid balance when coupon_balance < 5 and never calls elec API", async () => {
    let calledChargeApi = false;
    const logs: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/privilege/my")) {
        return new Response(
          JSON.stringify({ code: 0, data: { list: [{ type: 1, state: 1, period_end_unix: 1800000000 }] } })
        );
      }
      if (url.includes("/web-interface/nav")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { isLogin: true, vipStatus: 1, vipType: 2, wallet: { coupon_balance: 2, bcoin_balance: 100 } },
          })
        );
      }
      if (url.includes("/elec/pay/quick")) {
        calledChargeApi = true;
      }
      return new Response(JSON.stringify({ code: 0 }));
    };

    const res = await checkAndAutoCharge5BCoin({
      enabled: true,
      manual: true,
      targetUid: 2,
      targetUname: "bishi",
      auth: { myUid: 100, sessdata: "s", csrf: "c" },
      storage: {
        isCycleDone: async () => false,
        markCycleDone: async () => {},
        saveLog: async (e) => {
          logs.push(e);
        },
      },
      fetchFn: mockFetch,
    });

    expect(res.charged).toBe(false);
    expect(calledChargeApi).toBe(false);
    expect(res.message).toContain("绝不消耗普通B币");
    expect(logs.length).toBeGreaterThan(0);
  });

  it("charges 5 B-coin coupon once and enforces cycle idempotency on second run", async () => {
    const doneKeys = new Set<string>();
    let chargeCalls = 0;

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/privilege/my")) {
        return new Response(
          JSON.stringify({ code: 0, data: { list: [{ type: 1, state: 1, period_end_unix: 1999999999 }] } })
        );
      }
      if (url.includes("/web-interface/nav")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { isLogin: true, vipStatus: 1, vipType: 2, wallet: { coupon_balance: 5 } },
          })
        );
      }
      if (url.includes("/elec/pay/quick")) {
        chargeCalls++;
        return new Response(
          JSON.stringify({ code: 0, data: { status: 4, order_no: "ORD-5B-TEST" } })
        );
      }
      return new Response(JSON.stringify({ code: 0 }));
    };

    const storage = {
      isCycleDone: async (k: string) => doneKeys.has(k),
      markCycleDone: async (k: string) => {
        doneKeys.add(k);
      },
      saveLog: async () => {},
    };

    const run1 = await checkAndAutoCharge5BCoin({
      enabled: true,
      manual: false,
      targetUid: 8888,
      targetUname: "测试UP",
      auth: { myUid: 100, sessdata: "s", csrf: "c" },
      storage,
      fetchFn: mockFetch,
    });
    expect(run1.ok).toBe(true);
    expect(run1.charged).toBe(true);
    expect(chargeCalls).toBe(1);

    const run2 = await checkAndAutoCharge5BCoin({
      enabled: true,
      manual: false,
      targetUid: 8888,
      targetUname: "测试UP",
      auth: { myUid: 100, sessdata: "s", csrf: "c" },
      storage,
      fetchFn: mockFetch,
    });
    expect(run2.charged).toBe(false);
    expect(chargeCalls).toBe(1); // strictly idempotent!

    // Even manual: true in the same period_end_unix cycle must be blocked by isCycleDone
    const run3Manual = await checkAndAutoCharge5BCoin({
      enabled: true,
      manual: true,
      targetUid: 8888,
      targetUname: "测试UP",
      auth: { myUid: 100, sessdata: "s", csrf: "c" },
      storage,
      fetchFn: mockFetch,
    });
    expect(run3Manual.ok).toBe(true);
    expect(run3Manual.charged).toBe(false);
    expect(run3Manual.message).toContain("跳过重复执行");
    expect(chargeCalls).toBe(1);
  });
});

describe("Core Utilities: BV<->AV, WBI, Share Purify, Translators, Filters, 2A Downloader & 3A PAC", () => {
  it("performs exact BV<->AV bijection and route resolution", () => {
    expect(bv2av("BV17x411w7KC")).toBe(170001);
    expect(av2bv(170001)).toBe("BV17x411w7KC");
    expect(bv2av(av2bv(1122334455))).toBe(1122334455);
    expect(resolveBiliRouteToWebUrl("bilibili://video/170001")).toBe("https://www.bilibili.com/video/av170001");
    expect(resolveBiliRouteToWebUrl("ep12345")).toBe("https://www.bilibili.com/bangumi/play/ep12345");
    expect(resolveBiliRouteToWebUrl("bilibili://space/2")).toBe("https://space.bilibili.com/2");
  });

  it("computes exact RFC-1321 MD5 and Bilibili WBI signatures", () => {
    expect(md5Hex("hello")).toBe("5d41402abc4b2a76b9719d911017c592");
    const signed = signWbiParams(
      { foo: "114", bar: "514", baz: 1919810 },
      "7cd084941338484aae1ad9425b84077c",
      "4932caff0ff746eab6f01bf08b70ac45",
      1702204169
    );
    expect(signed.w_rid).toHaveLength(32);
    expect(signed.wts).toBe("1702204169");
  });

  it("purifies Bilibili share URLs keeping only exact BiliRoamingX whitelist params", () => {
    const dirty =
      "https://www.bilibili.com/video/BV17x411w7KC?spm_id_from=333.1007&vd_source=abc&p=2&t=45#reply123";
    expect(cleanBiliUrlSync(dirty, false)).toBe(
      "https://www.bilibili.com/video/BV17x411w7KC?p=2&t=45#reply123"
    );
    expect(cleanBiliUrlSync(dirty, true)).toBe(
      "https://www.bilibili.com/video/av170001?p=2&t=45#reply123"
    );
    // p=1 is stripped per ShareClick.kt
    expect(cleanBiliUrlSync("https://www.bilibili.com/video/BV17x411w7KC?p=1&vd_source=xyz#other", false)).toBe(
      "https://www.bilibili.com/video/BV17x411w7KC"
    );
  });

  it("converts Traditional Chinese to Simplified and converts ASS/SRT/VTT <-> BCC cleanly", () => {
    expect(convertTraditionalToSimplified("妳好，這是繁體中文軟體測試")).toContain("你好");
    const ass = `[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,{\\an8}第一行\\N第二行`;
    const bcc = assToBcc(ass);
    expect(bcc.body).toHaveLength(1);
    expect(bcc.body[0].content).toBe("第一行\n第二行");
    const srt = bccToSrt(bcc.body);
    expect(srt).toContain("00:00:01,000 --> 00:00:03,500");
    const roundtrip = vttOrSrtToBcc(srt);
    expect(roundtrip.body[0].content).toBe("第一行\n第二行");
  });

  it("filters Home, Dynamic, Related, Comment, and Search items faithfully", () => {
    const s = normalizeSettings({
      ...DEFAULT_SETTINGS,
      customize_home_recommend: ["advertisement", "live"],
      hide_low_play_count_recommend_limit: 5000,
      home_filter_keywords_title: ["营销号"],
      customize_dynamic_rm_ad_link: true,
      block_comment_only_at: true,
      block_comment_up_level: 3,
      filter_search_type: ["ad"],
      remove_video_relate_charge: true,
    });

    expect(shouldFilterHomeCard({ is_ad: true, title: "ad" }, s)).toBe(true);
    expect(shouldFilterHomeCard({ stat: { view: 100 }, title: "ok" }, s)).toBe(true);
    expect(shouldFilterHomeCard({ stat: { view: 99999 }, title: "优质科普" }, s)).toBe(false);

    expect(
      shouldFilterDynamicItem(
        { modules: { module_dynamic: { additional: { type: "ADDITIONAL_TYPE_GOODS" } } } },
        s
      )
    ).toBe(true);

    expect(shouldFilterComment({ content: { message: "@张三 @李四" } }, s)).toBe(true);
    expect(shouldFilterComment({ member: { level_info: { current_level: 2 } }, content: { message: "hi" } }, s)).toBe(true);

    const replyWithBlueLink = {
      content: {
        message: "test",
        jump_url: {
          kw: { extra: { is_word_search: true } },
          normal: { extra: { is_word_search: false } },
        },
      },
    };
    stripCommentWordSearchLinks(replyWithBlueLink);
    expect(replyWithBlueLink.content.jump_url.kw).toBeUndefined();
    expect(replyWithBlueLink.content.jump_url.normal).toBeDefined();

    expect(shouldFilterSearchItem({ is_ad: true, title: "promo" }, s)).toBe(true);
    expect(shouldFilterRelatedVideo({ is_upower_exclusive: true }, s)).toBe(true);
  });

  it("renders 2A External Downloader templates & sends Aria2 JSON-RPC", async () => {
    const uri = renderDownloadTemplate("motrix://new-task?url={encodedUrl}&name={encodedTitle}", {
      url: "https://www.bilibili.com/video/BV17x411w7KC",
      bvid: "BV17x411w7KC",
      title: 'Test "Video"',
    });
    expect(uri).toContain(encodeURIComponent("https://www.bilibili.com/video/BV17x411w7KC"));

    const res = await pushToAria2JsonRpc({
      rpcUrl: "http://127.0.0.1:6800/jsonrpc",
      secret: "mysecret",
      targetUrl: "https://upos.example/v.m4s",
      filename: "out.m4s",
      fetchFn: async (_u, init) => {
        const body = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
        expect(body.method).toBe("aria2.addUri");
        expect(body.params[0]).toBe("token:mysecret");
        return new Response(JSON.stringify({ id: "1", result: "gid12345" }), { status: 200 });
      },
    });
    expect(res.ok).toBe(true);
    expect(res.gid).toBe("gid12345");
  });

  it("generates surgical 3A Area PAC scripts (disabled by default)", () => {
    expect(buildRegionPacScript(DEFAULT_SETTINGS)).toBeNull();
    expect(parseProxyUrlToPacDirective("http://127.0.0.1:17891")).toBe("PROXY 127.0.0.1:17891");
    expect(parseProxyUrlToPacDirective("socks5://127.0.0.1:17892")).toBe("SOCKS5 127.0.0.1:17892");
    expect(inferAreasFromTitle("某番剧（僅限台灣地區）")[0]).toBe("tw");

    const enabledPac = buildRegionPacScript(
      normalizeSettings({
        ...DEFAULT_SETTINGS,
        main_func: true,
        area_pac_enabled: true,
        area_pac_active_region: "hk",
        area_pac_hk_proxy: "http://127.0.0.1:17891",
      })
    );
    expect(enabledPac).toContain("PROXY 127.0.0.1:17891; DIRECT");
    expect(enabledPac).toContain("/pgc/player/web/v2/playurl");
  });

  it("translates subtitles via Google GTX nested array format, preserves blank lines, and falls back per-line on split mismatch", async () => {
    // 1. Batch GTX nested array with blank lines preserved
    const gtxBatch = await translateWithGoogle(
      ["Hello world", "", "   ", "Good morning"],
      async (_url, init) => {
        const q = new URLSearchParams(String(init?.body)).get("q");
        expect(q).toBe("Hello world\nGood morning");
        return new Response(
          JSON.stringify([
            [
              ["你好世界\n", "Hello world\n", null, null, 10],
              ["早上好", "Good morning", null, null, 10],
            ],
            null,
            "en",
          ]),
          { status: 200 }
        );
      }
    );
    expect(gtxBatch).toEqual(["你好世界", "", "   ", "早上好"]);

    // 2. Per-line fallback when Google batch response merges lines (split count !== batch length)
    const calls: string[] = [];
    const gtxFallback = await translateWithGoogle(
      ["First line", "Second line", "Third line"],
      async (_url, init) => {
        const q = new URLSearchParams(String(init?.body)).get("q") ?? "";
        calls.push(q);
        if (q.includes("\n")) {
          // Merged into single line -> triggers per-line fallback
          return new Response(
            JSON.stringify([[["合并的第一二三行", q, null, null, 1]], null, "en"]),
            { status: 200 }
          );
        }
        const map: Record<string, string> = {
          "First line": "第一行",
          "Second line": "第二行",
          "Third line": "第三行",
        };
        return new Response(
          JSON.stringify([[[map[q] ?? q, q, null, null, 10]], null, "en"]),
          { status: 200 }
        );
      }
    );
    expect(calls[0]).toBe("First line\nSecond line\nThird line");
    expect(calls).toHaveLength(4); // 1 batch + 3 single-line retries
    expect(gtxFallback).toEqual(["第一行", "第二行", "第三行"]);
  });

  it("probes sub-reply comment visibility across pages (valid, blocked, deleted, -352 unknown)", async () => {
    // 1. Found on page 2 publicly -> valid
    const validState = await probeCommentVisibility({
      oid: 1001,
      rpid: 999,
      rootId: 500,
      fetchFn: async (input, init) => {
        const u = new URL(String(input));
        expect(init?.credentials).toBe("omit");
        if (u.searchParams.get("pn") === "1") {
          return new Response(
            JSON.stringify({
              code: 0,
              data: { page: { count: 35, num: 1, size: 20 }, replies: [{ rpid: 501 }] },
            })
          );
        }
        expect(u.searchParams.get("pn")).toBe("2");
        return new Response(
          JSON.stringify({
            code: 0,
            data: { page: { count: 35, num: 2, size: 20 }, replies: [{ rpid: 999 }] },
          })
        );
      },
    });
    expect(validState).toBe("valid");

    // 2. Missing from anonymous page 1 & 2, visible with credentials on page 2 -> shadow-banned "blocked"
    const blockedState = await probeCommentVisibility({
      oid: 1001,
      rpid: 999,
      rootId: 500,
      fetchFn: async (input, init) => {
        const u = new URL(String(input));
        const pn = u.searchParams.get("pn");
        if (init?.credentials === "omit") {
          return new Response(
            JSON.stringify({
              code: 0,
              data: { page: { count: 25, num: Number(pn), size: 20 }, replies: [{ rpid: 501 }] },
            })
          );
        }
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              page: { count: 25, num: Number(pn), size: 20 },
              replies: pn === "2" ? [{ rpid: 999 }] : [{ rpid: 501 }],
            },
          })
        );
      },
    });
    expect(blockedState).toBe("blocked");

    // 3. Missing from both anonymous and authenticated replies -> "deleted"
    const deletedState = await probeCommentVisibility({
      oid: 1001,
      rpid: 999,
      rootId: 500,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            code: 0,
            data: { page: { count: 10, num: 1, size: 20 }, replies: [{ rpid: 501 }] },
          })
        ),
    });
    expect(deletedState).toBe("deleted");

    // 4. Rate-limited (-352) -> "unknown"
    const rateLimitedState = await probeCommentVisibility({
      oid: 1001,
      rpid: 999,
      rootId: 500,
      fetchFn: async () => new Response(JSON.stringify({ code: -352, message: "risk control" })),
    });
    expect(rateLimitedState).toBe("unknown");
  });

  it("filters all 6 newly wired filter_search_type values and all 5 customize_dynamic_type (22..26) values", () => {
    const searchCases: Array<{ filter: string; resultTypes: string[] }> = [
      { filter: "hot_banner", resultTypes: ["hot_banner", "activity", "star"] },
      { filter: "related_search", resultTypes: ["related_search", "recommend_word"] },
      { filter: "subject", resultTypes: ["subject", "topic"] },
      { filter: "collection", resultTypes: ["collection", "ugc_season", "media_list"] },
      { filter: "twitter", resultTypes: ["twitter", "dynamic"] },
      { filter: "ketang", resultTypes: ["ketang", "cheese", "course"] },
    ];

    for (const sc of searchCases) {
      const cfg = normalizeSettings({ ...DEFAULT_SETTINGS, filter_search_type: [sc.filter] });
      for (const rt of sc.resultTypes) {
        expect(shouldFilterSearchItem({ result_type: rt, title: "sample" }, cfg)).toBe(true);
      }
      expect(shouldFilterSearchItem({ result_type: "video", title: "normal" }, cfg)).toBe(false);
    }

    const dynCases: Array<{
      code: string;
      samples: Array<Parameters<typeof shouldFilterDynamicItem>[0]>;
    }> = [
      {
        code: "22",
        samples: [
          { type: "DYNAMIC_TYPE_STORY" },
          { modules: { module_dynamic: { major: { type: "MAJOR_TYPE_STORY" } } } },
          { modules: { module_dynamic: { major: { archive: { badge: { text: "动态视频" } } } } } },
        ],
      },
      {
        code: "23",
        samples: [
          { type: "DYNAMIC_TYPE_TOPIC_RCMD" },
          { modules: { module_dynamic: { major: { type: "MAJOR_TYPE_TOPIC" } } } },
        ],
      },
      {
        code: "24",
        samples: [
          { type: "DYNAMIC_TYPE_UPOWER_ARCHIVE" },
          { type: "DYNAMIC_TYPE_COUR_UP" },
          { modules: { module_dynamic: { major: { type: "MAJOR_TYPE_UPOWER_COMMON" } } } },
          { modules: { module_dynamic: { additional: { type: "ADDITIONAL_TYPE_UPOWER_LOTTERY" } } } },
        ],
      },
      {
        code: "25",
        samples: [
          { type: "DYNAMIC_TYPE_TOPIC_SET" },
          { modules: { module_dynamic: { major: { type: "MAJOR_TYPE_TOPIC_SET" } } } },
        ],
      },
      {
        code: "26",
        samples: [
          { type: "DYNAMIC_TYPE_NOTICE" },
          { type: "DYNAMIC_TYPE_NONE" },
          { modules: { module_dynamic: { major: { type: "MAJOR_TYPE_NONE" } } } },
        ],
      },
    ];

    for (const dc of dynCases) {
      const cfg = normalizeSettings({ ...DEFAULT_SETTINGS, customize_dynamic_type: [dc.code] });
      for (const sample of dc.samples) {
        expect(shouldFilterDynamicItem(sample, cfg)).toBe(true);
      }
      expect(shouldFilterDynamicItem({ type: "DYNAMIC_TYPE_AV" }, cfg)).toBe(false);
    }
  });
});
