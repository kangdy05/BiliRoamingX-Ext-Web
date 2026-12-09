/**
 * MAIN-world Network & Media Interception Engine (runs at document_start)
 *
 * Implements:
 * - Scheme 2: Anti-PCDN + Smart UPOS Host Replacement + Mirror Pool Registration
 *   (traps window.__playinfo__ + fetch + XHR playurl payloads)
 * - Scheme 1: Pure JS Multi-UPOS Concurrent Sliding-Window Prefetch Accelerator
 *   (intercepts DASH .m4s/.mp4 Range requests on BOTH window.fetch and XMLHttpRequest)
 * - Subtitle interception: captures tracks for AI SponsorBlock, injects auto-generated
 *   Simplified Chinese (t2cn / Microsoft / Google / AI) & imported/close subtitle tracks
 * - Area Unlock HTTP parser/reverse-proxy transparent fallback for PGC playurl/season/search
 * - API-layer content filtering: Home, Popular, Dynamic, Related, Comments, Search, Space, Live
 * - Comment censorship checker (/x/v2/reply/add)
 * - WebRTC P2P upload blocker (disable_p2p_upload)
 * - Share URL purification (purify_share + uid_copy_no_prefix)
 */

import { selectForeignSubtitle } from "../core/ai-client.js";
import {
  type CommentReplyLike,
  type DynamicItemLike,
  type HomeCardLike,
  type RelatedVideoLike,
  type SearchItemLike,
  shouldFilterComment,
  shouldFilterDynamicItem,
  shouldFilterHomeCard,
  shouldFilterRelatedVideo,
  shouldFilterSearchItem,
  stripCommentWordSearchLinks,
} from "../core/filters.js";
import { cleanBiliUrlSync } from "../core/share-purify.js";
import {
  isDashMediaUrl,
  MultiUposStreamAccelerator,
} from "../core/stream-accelerator.js";
import { optimizePlayUrlPayload } from "../core/upos.js";
import type { SubtitleCue, SubtitleTrackRef } from "../shared/messages.js";
import type { RoamingSettings } from "../shared/settings.js";
import {
  callBg,
  getSettings,
  logDebug,
  onSettingsChange,
  showToast,
} from "./bridge-client.js";
import { emitSubtitleTracks, runtimeState } from "./runtime-state.js";

const translatedSubtitleCache = new Map<string, SubtitleCue[]>();

let accelerator: MultiUposStreamAccelerator | null = null;
let rawFetchRef: typeof fetch | null = null;
let netHookInitialized = false;

export function getAccelerator(): MultiUposStreamAccelerator | null {
  return accelerator;
}

function makeAcceleratorConfig(s: RoamingSettings) {
  return {
    enabled: s.ext_mt_stream_enabled,
    threads: s.ext_mt_stream_threads,
    chunkBytes: s.ext_mt_stream_chunk_kb * 1024,
    multiUpos: s.ext_mt_multi_upos,
    autoFailover: s.ext_auto_cdn_failover,
  };
}

function processPlayUrlObject(payload: Record<string, unknown>, s: RoamingSettings): boolean {
  const res = optimizePlayUrlPayload(payload, {
    preferredUpos: s.upos_host,
    stripPcdn: s.ext_strip_pcdn,
    enableMultiUpos: s.ext_mt_multi_upos,
  });

  if (accelerator) {
    for (const [pathKey, mirrors] of Object.entries(res.streamMirrors)) {
      accelerator.registerMirrors(pathKey, mirrors);
    }
  }

  // Record highest-resolution playable video URL for External Downloader (Aria2 stream push)
  const data = (payload.data ?? payload.result) as Record<string, unknown> | undefined;
  const dash = (data?.dash ?? (data?.video_info as Record<string, unknown> | undefined)?.dash) as
    | { video?: Array<{ baseUrl?: string; base_url?: string }> }
    | undefined;
  const topVideo = dash?.video?.[0];
  const bestUrl = topVideo?.baseUrl ?? topVideo?.base_url ?? "";
  if (bestUrl) {
    runtimeState.latestPlayableStreamUrl = bestUrl;
  }

  if (res.modified) {
    logDebug("Scheme2", `已优化 playurl 节点并注册 ${Object.keys(res.streamMirrors).length} 条流镜像池`);
  }
  return res.modified;
}

function trapWindowPlayinfo(): void {
  const win = window as unknown as Record<string, unknown>;
  let internalVal: unknown = win.__playinfo__;

  if (internalVal && typeof internalVal === "object") {
    processPlayUrlObject(internalVal as Record<string, unknown>, getSettings());
  }

  try {
    Object.defineProperty(win, "__playinfo__", {
      configurable: true,
      enumerable: true,
      get() {
        return internalVal;
      },
      set(val: unknown) {
        if (val && typeof val === "object") {
          try {
            processPlayUrlObject(val as Record<string, unknown>, getSettings());
          } catch {
            // never break page boot
          }
        }
        internalVal = val;
      },
    });
  } catch {
    // non-configurable property fallback
  }
}

// =========================================================================
// Subtitle Track Helpers (matching BiliRoamingX Subtitle.kt + AiSubtitleHook.java)
// =========================================================================
interface BiliSubtitleItem {
  id?: number;
  id_str?: string;
  lan?: string;
  lan_doc?: string;
  subtitle_url?: string;
  ai_type?: number;
  ai_status?: number;
}

function normalizeTrackUrl(url: string): string {
  if (!url) return "";
  if (url.startsWith("//")) return `https:${url}`;
  if (url.startsWith("http://")) return `https://${url.slice(7)}`;
  return url;
}

function appendSubOp(baseUrl: string, op: "t2cn" | "translate" | "import" | "close"): string {
  try {
    const u = new URL(normalizeTrackUrl(baseUrl));
    u.searchParams.set("brx_sub_op", op);
    return u.toString();
  } catch {
    const sep = baseUrl.includes("?") ? "&" : "?";
    return `${baseUrl}${sep}brx_sub_op=${op}`;
  }
}

function getSubOp(url: string): string | null {
  try {
    return new URL(url, location.href).searchParams.get("brx_sub_op");
  } catch {
    return null;
  }
}

function stripSubOp(url: string): string {
  try {
    const u = new URL(url, location.href);
    u.searchParams.delete("brx_sub_op");
    return u.toString();
  } catch {
    return url.replace(/[?&]brx_sub_op=[^&]+/g, "");
  }
}

function transformPlayerV2Payload(
  payload: Record<string, unknown>,
  s: RoamingSettings
): boolean {
  const data = payload.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== "object") return false;
  let modified = false;

  const aid = Number(data.aid ?? 0);
  const cid = Number(data.cid ?? 0);

  // Disable chapter/segmented progress bar
  if (s.disable_segmented_section && Array.isArray(data.view_points) && data.view_points.length) {
    data.view_points = [];
    modified = true;
  }

  // Filter video popups (cmd dm / interactive cards)
  if (s.remove_video_popups.length > 0) {
    if (Array.isArray(data.guide_attention) && data.guide_attention.length) {
      data.guide_attention = [];
      modified = true;
    }
  }

  const subContainer = data.subtitle as { subtitles?: BiliSubtitleItem[] } | undefined;
  if (subContainer && Array.isArray(subContainer.subtitles)) {
    const rawTracks = subContainer.subtitles;
    const refs: SubtitleTrackRef[] = rawTracks
      .filter((t) => typeof t.subtitle_url === "string" && t.subtitle_url.trim().length > 0)
      .map((t) => ({
        lan: String(t.lan ?? ""),
        lan_doc: String(t.lan_doc ?? ""),
        url: normalizeTrackUrl(String(t.subtitle_url)),
      }));

    if (aid > 0 || cid > 0 || refs.length > 0) {
      emitSubtitleTracks(aid, cid, refs);
    }

    // Inject imported local subtitle track if user imported one
    if (runtimeState.importedSubtitleBcc?.length) {
      const exists = rawTracks.some((t) => t.lan === "brx-import");
      if (!exists) {
        rawTracks.unshift({
          id: 999999001,
          id_str: "999999001",
          lan: "brx-import",
          lan_doc: "漫游导入字幕",
          subtitle_url: appendSubOp("https://aisubtitle.hdslb.com/bfs/subtitle/brx-import.json", "import"),
        });
        modified = true;
      }
    }

    // Auto generate Simplified Chinese subtitle (t2cn or translate via MS / Google / AI)
    if (s.auto_generate_subtitle && rawTracks.length > 0) {
      const hasCn = rawTracks.some(
        (t) =>
          t.lan === "zh-CN" ||
          t.lan === "zh-Hans" ||
          t.lan === "ai-zh" ||
          t.lan === "zh-CN-brx"
      );

      if (!hasCn) {
        const trad = rawTracks.find(
          (t) =>
            (t.lan === "zh-Hant" ||
              t.lan === "zh-TW" ||
              t.lan === "zh-HK" ||
              (t.lan_doc ?? "").includes("繁")) &&
            t.subtitle_url
        );

        if (trad?.subtitle_url) {
          rawTracks.unshift({
            id: 999999002,
            id_str: "999999002",
            lan: "zh-CN",
            lan_doc: "中文（漫游繁转简）",
            subtitle_url: appendSubOp(trad.subtitle_url, "t2cn"),
          });
          modified = true;
        } else {
          const server = s.subtitle_translate_server;
          const foreign = selectForeignSubtitle(refs, server);
          if (foreign?.url) {
            const tag = server === "ai" ? "AI" : server === "google" ? "谷歌" : "微软";
            rawTracks.unshift({
              id: 999999003,
              id_str: "999999003",
              lan: "zh-CN",
              lan_doc: `中文（漫游${tag}翻译）`,
              subtitle_url: appendSubOp(foreign.url, "translate"),
            });
            modified = true;
          }
        }
      }
    }

    // Auto-select AI / Chinese subtitle by putting it at index 0
    if (s.auto_select_ai_subtitle && rawTracks.length > 1) {
      const idx = rawTracks.findIndex(
        (t) => t.lan === "zh-CN" || t.lan === "ai-zh" || t.lan === "zh-Hans"
      );
      if (idx > 0) {
        const [picked] = rawTracks.splice(idx, 1);
        rawTracks.unshift(picked);
        modified = true;
      }
    }

    // Add explicit "关闭字幕" option if enabled
    if (s.add_close_subtitle && !rawTracks.some((t) => t.lan === "brx-close")) {
      rawTracks.push({
        id: 999999009,
        id_str: "999999009",
        lan: "brx-close",
        lan_doc: "关闭字幕（漫游）",
        subtitle_url: appendSubOp("https://aisubtitle.hdslb.com/bfs/subtitle/brx-close.json", "close"),
      });
      modified = true;
    }
  }

  return modified;
}

async function handleVirtualSubtitleFetch(
  url: string,
  origFetch: typeof fetch
): Promise<Response | null> {
  const op = getSubOp(url);
  if (!op) return null;

  if (op === "close") {
    return new Response(JSON.stringify({ body: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }

  if (op === "import") {
    const cues = runtimeState.importedSubtitleBcc ?? [];
    return new Response(JSON.stringify({ body: cues }), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }

  const isT2Cn = op === "t2cn";
  const isTranslate = op === "translate";
  if (!isT2Cn && !isTranslate) return null;

  const cached = translatedSubtitleCache.get(url);
  if (cached) {
    runtimeState.latestSubtitleBcc = cached;
    return new Response(JSON.stringify({ body: cached }), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }

  const cleanUrl = stripSubOp(url);
  const resp = await origFetch(cleanUrl);
  if (!resp.ok) return resp;
  const json = (await resp.json()) as { body?: SubtitleCue[] } & Record<string, unknown>;
  const body = Array.isArray(json.body) ? json.body : [];
  if (!body.length) {
    return new Response(JSON.stringify(json), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }

  const lines = body.map((c) => String(c.content ?? ""));
  if (isT2Cn) {
    const rpc = await callBg<string[]>({ type: "SUBTITLE_T2CN", lines }, 20_000);
    if (rpc.ok && Array.isArray(rpc.data) && rpc.data.length === body.length) {
      const nextBody = body.map((c, idx) => ({ ...c, content: rpc.data![idx] ?? c.content }));
      translatedSubtitleCache.set(url, nextBody);
      runtimeState.latestSubtitleBcc = nextBody;
      return new Response(JSON.stringify({ ...json, body: nextBody }), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }
  } else if (isTranslate) {
    const srv = getSettings().subtitle_translate_server;
    const tag = srv === "ai" ? "AI" : srv === "google" ? "谷歌" : "微软";
    showToast(`漫游X 正在使用 ${tag} 翻译字幕（共 ${lines.length} 条）…`, { durationMs: 2600 });
    const title = document.title.replace(/_哔哩哔哩_bilibili$/, "").trim();
    const rpc = await callBg<string[]>(
      {
        type: "SUBTITLE_TRANSLATE",
        lines,
        videoTitle: title,
      },
      120_000
    );
    if (rpc.ok && Array.isArray(rpc.data) && rpc.data.length === body.length) {
      const nextBody = body.map((c, idx) => ({ ...c, content: rpc.data![idx] ?? c.content }));
      translatedSubtitleCache.set(url, nextBody);
      runtimeState.latestSubtitleBcc = nextBody;
      showToast(`字幕 ${tag} 翻译完成`, { durationMs: 2200 });
      return new Response(JSON.stringify({ ...json, body: nextBody }), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    } else {
      showToast(rpc.error || `字幕 ${tag} 翻译失败，回退原字幕`, { durationMs: 4000 });
    }
  }

  runtimeState.latestSubtitleBcc = body;
  return new Response(JSON.stringify(json), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

// =========================================================================
// Comment Recursive Filter & Gender Map Recorder
// =========================================================================
function filterCommentList(
  replies: CommentReplyLike[],
  s: RoamingSettings
): CommentReplyLike[] {
  const out: CommentReplyLike[] = [];
  for (const r of replies) {
    if (shouldFilterComment(r, s)) continue;
    if (s.block_word_search) {
      stripCommentWordSearchLinks(r);
    }
    if (s.comment_show_gender && r.member?.mid && r.member?.sex) {
      runtimeState.commentGenderMap.set(String(r.member.mid), r.member.sex);
    }
    if (Array.isArray(r.replies) && r.replies.length > 0) {
      r.replies = filterCommentList(r.replies, s);
    }
    out.push(r);
  }
  return out;
}

// =========================================================================
// Unified Bilibili JSON API Response Transformer
// =========================================================================
async function transformBiliApiJson(
  url: string,
  payload: Record<string, unknown>,
  s: RoamingSettings
): Promise<{ payload: Record<string, unknown>; modified: boolean }> {
  let u: URL;
  try {
    u = new URL(url, location.href);
  } catch {
    return { payload, modified: false };
  }
  const path = u.pathname;
  let modified = false;

  // 1. PlayURL (UGC + PGC) -> Scheme 2 + Area Unlock HTTP fallback
  if (
    path.includes("/x/player/wbi/playurl") ||
    path.includes("/x/player/playurl") ||
    path.includes("/pgc/player/web/v2/playurl") ||
    path.includes("/pgc/player/web/playurl")
  ) {
    const isPgc = path.includes("/pgc/");
    const code = Number(payload.code ?? 0);
    const result = payload.result as Record<string, unknown> | undefined;
    const isLimited =
      isPgc &&
      s.main_func &&
      (code === -10403 || code === -404 || Number(result?.is_preview ?? 0) === 1);

    const allowHttpArea = s.area_unlock_mode !== "pac";
    if (isLimited && allowHttpArea && (s.hk_server || s.tw_server || s.th_server || s.cn_server)) {
      const params: Record<string, string> = {};
      u.searchParams.forEach((v, k) => {
        params[k] = v;
      });
      const unlocked = await callBg<{
        ok: boolean;
        area?: string;
        data?: Record<string, unknown>;
      }>({
        type: "AREA_UNLOCK_FETCH",
        endpoint: "playurl",
        params,
      });
      if (unlocked.ok && unlocked.data?.ok && unlocked.data.data) {
        payload = unlocked.data.data;
        modified = true;
        if (s.save_th_history && unlocked.data.area === "th") {
          try {
            localStorage.setItem(
              "brx_last_th_history",
              JSON.stringify({ ep: params.ep_id, cid: params.cid, ts: Date.now() })
            );
          } catch {
            // ignore
          }
        }
        showToast(`漫游X 已通过 [${(unlocked.data.area ?? "").toUpperCase()}] 解析服务器解锁地区限制`);
      }
    }

    if (s.allow_download && isPgc) {
      const r = payload.result as Record<string, unknown> | undefined;
      if (r && typeof r === "object") {
        r.allow_download = 1;
        modified = true;
      }
    }

    if (processPlayUrlObject(payload, s)) {
      modified = true;
    }
    return { payload, modified };
  }

  // 2. PGC Season View -> Area Unlock HTTP fallback
  if (path.includes("/pgc/view/web/season") && s.main_func) {
    const code = Number(payload.code ?? 0);
    if (
      s.area_unlock_mode !== "pac" &&
      (code === -10403 || code === -404) &&
      (s.hk_server || s.tw_server || s.th_server || s.cn_server)
    ) {
      const params: Record<string, string> = {};
      u.searchParams.forEach((v, k) => {
        params[k] = v;
      });
      const unlocked = await callBg<{
        ok: boolean;
        area?: string;
        data?: Record<string, unknown>;
      }>({
        type: "AREA_UNLOCK_FETCH",
        endpoint: "season",
        params,
      });
      if (unlocked.ok && unlocked.data?.ok && unlocked.data.data) {
        payload = unlocked.data.data;
        modified = true;
      }
    }
    if (s.allow_download) {
      const resObj = payload.result as { rights?: Record<string, unknown> } | undefined;
      if (resObj?.rights) {
        resObj.rights.allow_download = 1;
        modified = true;
      }
    }
    return { payload, modified };
  }

  // 3. Player v2 (Subtitles + View Points + Popups)
  if (path.includes("/x/player/wbi/v2") || path.includes("/x/player/v2")) {
    modified = transformPlayerV2Payload(payload, s);
    return { payload, modified };
  }

  // 4. Home Recommend Feed
  if (
    path.includes("/x/web-interface/wbi/index/top/feed/rcmd") ||
    path.includes("/x/web-interface/index/top/rcmd")
  ) {
    const data = payload.data as { item?: Array<HomeCardLike & { bvid?: string }> } | undefined;
    if (data && Array.isArray(data.item)) {
      const before = data.item.length;
      data.item = data.item.filter((it) => !shouldFilterHomeCard(it, s));
      if (data.item.length !== before) modified = true;

      // 1.28.7 AI Video Filter (non-blocking async pass hides matched cards)
      if (s.ai_video_filter_enabled && s.ai_video_filter_prompt.trim() && data.item.length > 0) {
        const batch = data.item
          .filter((it) => it.bvid && it.title)
          .slice(0, 16)
          .map((it) => ({
            id: String(it.bvid),
            title: String(it.title ?? ""),
            author: String(it.owner?.name ?? ""),
            play: Number(it.stat?.view ?? 0),
          }));
        if (batch.length > 0) {
          void callBg<string[]>({ type: "AI_VIDEO_FILTER", items: batch }, 25_000).then((res) => {
            if (res.ok && Array.isArray(res.data)) {
              for (const bvid of res.data) {
                runtimeState.aiBlockedBvs.add(bvid);
              }
            }
          });
        }
      }
    }
    return { payload, modified };
  }

  // 5. Popular Feed
  if (path.includes("/x/web-interface/popular")) {
    const data = payload.data as { list?: HomeCardLike[] } | undefined;
    if (data && Array.isArray(data.list)) {
      const before = data.list.length;
      data.list = data.list.filter((it) => {
        if (s.block_popular_rcmd_up && (it.goto === "up" || (typeof it.rcmd_reason === "object" && (it.rcmd_reason?.content ?? "").includes("UP")))) {
          return false;
        }
        if (s.home_filter_apply_to_popular && shouldFilterHomeCard(it, s)) {
          return false;
        }
        return true;
      });
      if (data.list.length !== before) modified = true;
    }
    return { payload, modified };
  }

  // 6. Dynamic Feed
  if (path.includes("/x/polymer/web-dynamic/v1/feed/all")) {
    const data = payload.data as { items?: DynamicItemLike[] } | undefined;
    const isVideoTab = u.searchParams.get("type") === "video";
    if (data && Array.isArray(data.items)) {
      const before = data.items.length;
      data.items = data.items.filter((it) => !shouldFilterDynamicItem(it, s, isVideoTab));
      if (data.items.length !== before) modified = true;
    }
    return { payload, modified };
  }

  // 7. Video Detail & Related Videos
  if (path.includes("/x/web-interface/archive/related")) {
    if (Array.isArray(payload.data)) {
      const list = payload.data as RelatedVideoLike[];
      const filtered = list.filter((it) => !shouldFilterRelatedVideo(it, s));
      if (filtered.length !== list.length) {
        payload.data = filtered;
        modified = true;
      }
    }
    return { payload, modified };
  }

  if (path.includes("/x/web-interface/wbi/view/detail")) {
    const data = payload.data as {
      Related?: RelatedVideoLike[];
      View?: { title?: string; rights?: Record<string, unknown> };
    } | undefined;
    if (data?.View?.title) {
      runtimeState.latestVideoTitle = data.View.title;
    }
    if (data?.View?.rights && s.play_arc_conf) {
      data.View.rights.download = 1;
      data.View.rights.no_reprint = 0;
      modified = true;
    }
    if (data && Array.isArray(data.Related)) {
      const before = data.Related.length;
      data.Related = data.Related.filter((it) => !shouldFilterRelatedVideo(it, s));
      if (data.Related.length !== before) modified = true;
    }
    return { payload, modified };
  }

  // 8. Comments
  if (
    path.includes("/x/v2/reply/wbi/main") ||
    path.includes("/x/v2/reply/main") ||
    path.includes("/x/v2/reply/reply")
  ) {
    const data = payload.data as {
      replies?: CommentReplyLike[] | null;
      top_replies?: CommentReplyLike[] | null;
    } | undefined;
    if (data) {
      if (Array.isArray(data.replies)) {
        data.replies = filterCommentList(data.replies, s);
        modified = true;
      }
      if (Array.isArray(data.top_replies)) {
        data.top_replies = filterCommentList(data.top_replies, s);
        modified = true;
      }
    }
    return { payload, modified };
  }

  // 9. Search Purification & Filtering
  if (path.includes("/x/web-interface/wbi/search/default") || path.includes("/x/web-interface/search/default")) {
    if (s.purify_search_types.includes("words")) {
      payload.data = { show_name: "", name: "", url: "" };
      modified = true;
    }
    return { payload, modified };
  }

  if (path.includes("/x/web-interface/wbi/search/square") || path.includes("/x/web-interface/search/square")) {
    const data = payload.data as { trending?: { list?: unknown[] } } | undefined;
    if (s.purify_search_types.includes("trending") && data?.trending) {
      data.trending.list = [];
      modified = true;
    }
    return { payload, modified };
  }

  if (
    path.includes("/x/web-interface/wbi/search/all/v2") ||
    path.includes("/x/web-interface/wbi/search/type")
  ) {
    const data = payload.data as { result?: unknown[] } | undefined;
    if (data && Array.isArray(data.result)) {
      if (path.includes("/all/v2")) {
        // Nested groups: { result_type, data: SearchItemLike[] }
        for (const grp of data.result as Array<{ result_type?: string; data?: SearchItemLike[] }>) {
          if (Array.isArray(grp.data)) {
            const before = grp.data.length;
            grp.data = grp.data.filter((it) =>
              !shouldFilterSearchItem({ ...it, result_type: grp.result_type }, s)
            );
            if (grp.data.length !== before) modified = true;
          }
        }
      } else {
        const before = data.result.length;
        data.result = (data.result as SearchItemLike[]).filter(
          (it) => !shouldFilterSearchItem(it, s)
        );
        if (data.result.length !== before) modified = true;
      }
    }
    // Cross-region bangumi / movie search merge when unlocked & area servers configured
    if (
      s.main_func &&
      s.area_unlock_mode !== "pac" &&
      (s.search_area_bangumi || s.search_area_movie) &&
      (s.hk_server || s.tw_server || s.th_server) &&
      path.includes("/all/v2") &&
      data &&
      Array.isArray(data.result)
    ) {
      const keyword = u.searchParams.get("keyword") ?? "";
      if (keyword) {
        const types: string[] = [];
        if (s.search_area_bangumi) types.push("media_bangumi");
        if (s.search_area_movie) types.push("media_ft");
        for (const st of types) {
          const r = await callBg<{ ok: boolean; data?: { data?: { result?: SearchItemLike[] } } }>({
            type: "AREA_UNLOCK_FETCH",
            endpoint: "search",
            params: { keyword, search_type: st, page: "1" },
          });
          const extra = r.ok && r.data?.ok ? r.data.data?.data?.result : undefined;
          if (Array.isArray(extra) && extra.length) {
            const grp = (data.result as Array<{ result_type?: string; data?: SearchItemLike[] }>).find(
              (g) => g.result_type === st
            );
            if (grp && Array.isArray(grp.data)) {
              const seen = new Set(grp.data.map((x) => x.title));
              for (const item of extra) {
                if (!seen.has(item.title)) grp.data.push(item);
              }
              modified = true;
            }
          }
        }
      }
    }
    return { payload, modified };
  }

  // 10. Space ignore blacklist hint
  if (s.ignore_blacklist && path.includes("/x/space/wbi/acc/info")) {
    const data = payload.data as { silence?: number } | undefined;
    if (data && data.silence) {
      data.silence = 0;
      modified = true;
    }
    return { payload, modified };
  }

  return { payload, modified };
}

// =========================================================================
// Comment Censorship Post-Publish Trigger
// =========================================================================
function maybeTriggerCommentAudit(
  requestBody: BodyInit | null | undefined,
  responseJson: Record<string, unknown>
): void {
  const s = getSettings();
  if (!s.check_comment) return;
  if (Number(responseJson.code ?? -1) !== 0) return;

  const data = responseJson.data as {
    rpid?: number;
    reply?: { oid?: number; type?: number; content?: { message?: string; pictures?: unknown[] } };
  } | undefined;
  const rpid = Number(data?.rpid ?? 0);
  if (!rpid) return;

  let oid = Number(data?.reply?.oid ?? 0);
  let typeCode = Number(data?.reply?.type ?? 1);
  let message = String(data?.reply?.content?.message ?? "");
  let hasPicture = Array.isArray(data?.reply?.content?.pictures) && data!.reply!.content!.pictures!.length > 0;

  if ((!oid || !message) && typeof requestBody === "string") {
    const params = new URLSearchParams(requestBody);
    oid = oid || Number(params.get("oid") ?? 0);
    typeCode = Number(params.get("type") ?? typeCode);
    message = message || String(params.get("message") ?? "");
    if (params.get("pictures")) hasPicture = true;
  }
  if (!oid) return;

  const runProbe = async (attempt: number) => {
    const res = await callBg<{
      done: boolean;
      retryDelayMs?: number;
      report: string | { title?: string; message?: string };
    }>({
      type: "COMMENT_CHECK_POSTED",
      oid,
      rpid,
      message,
      hasPicture,
      typeCode,
    });
    if (!res.ok || !res.data) return;
    const reportText =
      typeof res.data.report === "string"
        ? res.data.report
        : res.data.report?.message || "评论审核检查完成";
    if (res.data.done || attempt >= 2) {
      showToast(reportText, { durationMs: 5500 });
    } else {
      window.setTimeout(() => void runProbe(attempt + 1), res.data.retryDelayMs ?? 10_000);
    }
  };

  window.setTimeout(() => void runProbe(1), 2500);
}

// =========================================================================
// Patch window.fetch
// =========================================================================
function patchFetch(): void {
  const origFetch = window.fetch.bind(window);
  rawFetchRef = origFetch;
  accelerator = new MultiUposStreamAccelerator(makeAcceleratorConfig(getSettings()), origFetch);

  onSettingsChange((next) => {
    accelerator?.updateConfig(makeAcceleratorConfig(next));
  });

  const getUrlAndRange = (
    input: RequestInfo | URL,
    init?: RequestInit
  ): { url: string; range: string | null; method: string } => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const method = (
      init?.method ??
      (input instanceof Request ? input.method : "GET")
    ).toUpperCase();

    let range: string | null = null;
    if (init?.headers) {
      const h = new Headers(init.headers);
      range = h.get("range");
    }
    if (!range && input instanceof Request) {
      range = input.headers.get("range");
    }
    return { url, range, method };
  };

  window.fetch = async function patchedFetch(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    const s = getSettings();
    const { url, range, method } = getUrlAndRange(input, init);
    const absUrl = url.startsWith("//")
      ? `${location.protocol}${url}`
      : url.startsWith("/")
        ? `${location.origin}${url}`
        : url;

    // 1. Live room default max quality (promote qn=10000 in playinfo request)
    if (
      s.default_max_qn &&
      absUrl.includes("api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo")
    ) {
      try {
        const u = new URL(absUrl);
        if (!u.searchParams.get("qn") || u.searchParams.get("qn") === "0") {
          u.searchParams.set("qn", "10000");
          input = u.toString();
        }
      } catch {
        // ignore
      }
    }

    // 2. Virtual subtitle fetch (?brx_sub_op=t2cn|translate|import|close)
    if (getSubOp(absUrl)) {
      const subResp = await handleVirtualSubtitleFetch(absUrl, origFetch);
      if (subResp) return subResp;
    }

    // 3. Scheme 1: Multi-UPOS sliding-window Range acceleration for DASH .m4s/.mp4
    if (
      method === "GET" &&
      s.ext_mt_stream_enabled &&
      range &&
      accelerator &&
      isDashMediaUrl(absUrl)
    ) {
      const accelResp = await accelerator.handleRangeRequest(absUrl, range);
      if (accelResp) return accelResp;
    }

    const resp = await origFetch(input, init);

    // 4. Cache native subtitle JSON for "Save Current Subtitle"
    if (
      resp.ok &&
      (absUrl.includes("aisubtitle.hdslb.com") || absUrl.includes("/bfs/subtitle/"))
    ) {
      try {
        const cloned = resp.clone();
        const j = (await cloned.json()) as { body?: SubtitleCue[] };
        if (Array.isArray(j.body) && j.body.length > 0) {
          runtimeState.latestSubtitleBcc = j.body;
        }
      } catch {
        // ignore
      }
      return resp;
    }

    // 5. Comment post audit (/x/v2/reply/add)
    if (method === "POST" && absUrl.includes("/x/v2/reply/add") && resp.ok) {
      try {
        const cloned = resp.clone();
        const json = (await cloned.json()) as Record<string, unknown>;
        maybeTriggerCommentAudit(init?.body, json);
      } catch {
        // ignore
      }
      return resp;
    }

    // 6. Bilibili JSON API transformations
    if (
      resp.ok &&
      (absUrl.includes("api.bilibili.com/") || absUrl.includes("api.live.bilibili.com/"))
    ) {
      const ct = resp.headers.get("content-type") ?? "";
      if (ct.includes("application/json") || ct.includes("text/plain")) {
        try {
          const cloned = resp.clone();
          const json = (await cloned.json()) as Record<string, unknown>;
          if (json && typeof json === "object") {
            const { payload, modified } = await transformBiliApiJson(absUrl, json, s);
            if (modified) {
              const headers = new Headers(resp.headers);
              headers.delete("content-length");
              headers.delete("content-encoding");
              return new Response(JSON.stringify(payload), {
                status: resp.status,
                statusText: resp.statusText,
                headers,
              });
            }
          }
        } catch {
          // return original response untouched
        }
      }
    }

    return resp;
  };
}

// =========================================================================
// Patch XMLHttpRequest (Scheme 1 .m4s acceleration for bpx-player XHR loader + API hooks)
// =========================================================================
interface BrxXhrMeta {
  method: string;
  url: string;
  headers: Record<string, string>;
  aborted: boolean;
  intercepted: boolean;
}

const xhrMetaMap = new WeakMap<XMLHttpRequest, BrxXhrMeta>();

function patchXhr(): void {
  const origOpen = XMLHttpRequest.prototype.open;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origSend = XMLHttpRequest.prototype.send;
  const origAbort = XMLHttpRequest.prototype.abort;

  XMLHttpRequest.prototype.open = function (
    method: string,
    url: string | URL,
    async: boolean = true,
    username?: string | null,
    password?: string | null
  ): void {
    const rawUrl = typeof url === "string" ? url : url.toString();
    const absUrl = rawUrl.startsWith("//")
      ? `${location.protocol}${rawUrl}`
      : rawUrl.startsWith("/")
        ? `${location.origin}${rawUrl}`
        : rawUrl;
    xhrMetaMap.set(this, {
      method: method.toUpperCase(),
      url: absUrl,
      headers: {},
      aborted: false,
      intercepted: false,
    });
    return origOpen.call(this, method, url, Boolean(async), username ?? null, password ?? null);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name: string, value: string): void {
    const meta = xhrMetaMap.get(this);
    if (meta) {
      meta.headers[name.toLowerCase()] = value;
    }
    return origSetHeader.call(this, name, value);
  };

  XMLHttpRequest.prototype.abort = function (): void {
    const meta = xhrMetaMap.get(this);
    if (meta) meta.aborted = true;
    return origAbort.call(this);
  };

  XMLHttpRequest.prototype.send = function (
    body?: Document | XMLHttpRequestBodyInit | null
  ): void {
    const meta = xhrMetaMap.get(this);
    const s = getSettings();

    // Scheme 1: Intercept DASH .m4s/.mp4 XHR Range requests (Bilibili bpx-player DASH engine!)
    if (
      meta &&
      meta.method === "GET" &&
      s.ext_mt_stream_enabled &&
      meta.headers["range"] &&
      accelerator &&
      isDashMediaUrl(meta.url)
    ) {
      meta.intercepted = true;
      const xhr = this;
      const rangeHeader = meta.headers["range"];

      accelerator
        .handleRangeRequest(meta.url, rangeHeader)
        .then(async (resp) => {
          if (meta.aborted) return;
          if (!resp) {
            meta.intercepted = false;
            origSend.call(xhr, body);
            return;
          }

          const arrayBuf = await resp.arrayBuffer();
          if (meta.aborted) return;

          const headersMap: Record<string, string> = {};
          resp.headers.forEach((v, k) => {
            headersMap[k.toLowerCase()] = v;
          });
          const rawHeaderBlock = Object.entries(headersMap)
            .map(([k, v]) => `${k}: ${v}`)
            .join("\r\n");

          const respValue =
            xhr.responseType === "arraybuffer"
              ? arrayBuf
              : xhr.responseType === "blob"
                ? new Blob([arrayBuf], { type: headersMap["content-type"] || "video/iso.segment" })
                : new TextDecoder().decode(arrayBuf);

          let curReadyState = 2;
          Object.defineProperties(xhr, {
            readyState: { configurable: true, get: () => curReadyState },
            status: { configurable: true, get: () => resp.status },
            statusText: { configurable: true, get: () => resp.statusText || "Partial Content" },
            responseURL: { configurable: true, get: () => meta.url },
            response: { configurable: true, get: () => respValue },
            responseText: {
              configurable: true,
              get: () => (typeof respValue === "string" ? respValue : ""),
            },
            getResponseHeader: {
              configurable: true,
              value: (name: string) => headersMap[name.toLowerCase()] ?? null,
            },
            getAllResponseHeaders: {
              configurable: true,
              value: () => rawHeaderBlock,
            },
          });

          const emitState = (st: number) => {
            curReadyState = st;
            xhr.dispatchEvent(new Event("readystatechange"));
          };

          emitState(2);
          emitState(3);
          xhr.dispatchEvent(
            new ProgressEvent("progress", {
              lengthComputable: true,
              loaded: arrayBuf.byteLength,
              total: arrayBuf.byteLength,
            })
          );
          emitState(4);
          xhr.dispatchEvent(
            new ProgressEvent("load", {
              lengthComputable: true,
              loaded: arrayBuf.byteLength,
              total: arrayBuf.byteLength,
            })
          );
          xhr.dispatchEvent(
            new ProgressEvent("loadend", {
              lengthComputable: true,
              loaded: arrayBuf.byteLength,
              total: arrayBuf.byteLength,
            })
          );
        })
        .catch(() => {
          if (!meta.aborted) {
            meta.intercepted = false;
            origSend.call(xhr, body);
          }
        });
      return;
    }

    // Virtual subtitle XHR interception (?brx_sub_op=...)
    if (meta && meta.method === "GET" && rawFetchRef && getSubOp(meta.url)) {
      const xhr = this;
      handleVirtualSubtitleFetch(meta.url, rawFetchRef)
        .then(async (resp) => {
          if (meta.aborted || !resp) return;
          const text = await resp.text();
          let jsonObj: unknown = null;
          try {
            jsonObj = JSON.parse(text);
          } catch {
            // ignore
          }
          const respVal = xhr.responseType === "json" ? jsonObj : text;
          Object.defineProperties(xhr, {
            readyState: { configurable: true, get: () => 4 },
            status: { configurable: true, get: () => 200 },
            statusText: { configurable: true, get: () => "OK" },
            responseURL: { configurable: true, get: () => meta.url },
            response: { configurable: true, get: () => respVal },
            responseText: { configurable: true, get: () => text },
          });
          xhr.dispatchEvent(new Event("readystatechange"));
          xhr.dispatchEvent(new ProgressEvent("load"));
          xhr.dispatchEvent(new ProgressEvent("loadend"));
        })
        .catch(() => {
          if (!meta.aborted) origSend.call(xhr, body);
        });
      return;
    }

    // Intercept JSON XHR responses BEFORE Bilibili's own onreadystatechange/onload reads them
    // (lazy getter transformation guarantees zero race condition!)
    if (
      meta &&
      (meta.url.includes("api.bilibili.com/x/player/") ||
        meta.url.includes("api.bilibili.com/pgc/player/"))
    ) {
      const xhr = this;
      const origRespTextGet = Object.getOwnPropertyDescriptor(
        XMLHttpRequest.prototype,
        "responseText"
      )?.get;
      const origRespGet = Object.getOwnPropertyDescriptor(
        XMLHttpRequest.prototype,
        "response"
      )?.get;

      let transformedReady = false;
      let cachedText = "";
      let cachedParsed: unknown = null;

      const ensureTransformed = () => {
        if (transformedReady || xhr.readyState !== 4 || xhr.status !== 200) return;
        transformedReady = true;
        try {
          const rawVal = origRespGet ? origRespGet.call(xhr) : undefined;
          const rawText =
            typeof rawVal === "string"
              ? rawVal
              : origRespTextGet && (xhr.responseType === "" || xhr.responseType === "text")
                ? String(origRespTextGet.call(xhr) ?? "")
                : rawVal && typeof rawVal === "object"
                  ? JSON.stringify(rawVal)
                  : "";
          if (!rawText || !rawText.startsWith("{")) {
            cachedText = rawText;
            cachedParsed = rawVal;
            return;
          }
          const parsed = JSON.parse(rawText) as Record<string, unknown>;
          const curSettings = getSettings();
          let changed = false;
          if (meta.url.includes("/playurl")) {
            changed = processPlayUrlObject(parsed, curSettings);
          } else if (meta.url.includes("/x/player/wbi/v2") || meta.url.includes("/x/player/v2")) {
            changed = transformPlayerV2Payload(parsed, curSettings);
          }
          cachedParsed = parsed;
          cachedText = changed ? JSON.stringify(parsed) : rawText;
        } catch {
          // fall back cleanly
        }
      };

      Object.defineProperties(xhr, {
        responseText: {
          configurable: true,
          get() {
            if (xhr.readyState === 4 && xhr.status === 200) {
              ensureTransformed();
              if (cachedText) return cachedText;
            }
            return origRespTextGet ? origRespTextGet.call(xhr) : "";
          },
        },
        response: {
          configurable: true,
          get() {
            if (xhr.readyState === 4 && xhr.status === 200) {
              ensureTransformed();
              if (xhr.responseType === "json" && cachedParsed !== null) return cachedParsed;
              if (cachedText) return cachedText;
            }
            return origRespGet ? origRespGet.call(xhr) : null;
          },
        },
      });
    }

    return origSend.call(this, body);
  };
}

// =========================================================================
// WebRTC P2P Upload Blocker (disable_p2p_upload)
// =========================================================================
function patchWebRtcP2p(): void {
  const wrapCtor = (name: "RTCPeerConnection" | "webkitRTCPeerConnection") => {
    const win = window as unknown as Record<string, unknown>;
    const Orig = win[name] as (new (cfg?: RTCConfiguration) => RTCPeerConnection) | undefined;
    if (typeof Orig !== "function") return;

    const Wrapped = function (this: RTCPeerConnection, cfg?: RTCConfiguration) {
      const s = getSettings();
      if (s.disable_p2p_upload) {
        const cfgStr = JSON.stringify(cfg ?? "").toLowerCase();
        const looksLikeBiliP2p =
          cfgStr.includes("bili") ||
          cfgStr.includes("mcdn") ||
          cfgStr.includes("pcdn") ||
          location.pathname.startsWith("/video/") ||
          location.pathname.startsWith("/bangumi/") ||
          location.hostname === "live.bilibili.com";
        if (looksLikeBiliP2p) {
          logDebug("P2P", "已拦截 B 站 WebRTC P2P 上传连接");
          // Return an inert PeerConnection with empty ICE config and no-op createDataChannel
          const inert = new Orig({ iceServers: [] });
          inert.createOffer = (() =>
            Promise.reject(
              new DOMException("P2P disabled by BiliRoamingX", "NotAllowedError")
            )) as unknown as RTCPeerConnection["createOffer"];
          return inert;
        }
      }
      return new Orig(cfg);
    } as unknown as typeof RTCPeerConnection;

    Wrapped.prototype = Orig.prototype;
    Object.setPrototypeOf(Wrapped, Orig);
    win[name] = Wrapped;
  };

  wrapCtor("RTCPeerConnection");
  wrapCtor("webkitRTCPeerConnection");
}

// =========================================================================
// Share URL Purification (purify_share + uid_copy_no_prefix)
// =========================================================================
function patchClipboardPurify(): void {
  const clip = navigator.clipboard;
  if (!clip || typeof clip.writeText !== "function") return;
  const origWrite = clip.writeText.bind(clip);

  clip.writeText = async function (text: string): Promise<void> {
    const s = getSettings();
    let out = text;

    if (s.uid_copy_no_prefix && location.hostname === "space.bilibili.com") {
      out = out.replace(/^UID[:：\s]*/i, "");
    }

    if (s.purify_share && /https?:\/\/[^\s]*(?:bilibili\.com|b23\.tv)/i.test(out)) {
      const urlMatch = out.match(/https?:\/\/[^\s]+/i);
      if (urlMatch) {
        const rawUrl = urlMatch[0];
        // Fast sync clean first
        const syncClean = cleanBiliUrlSync(rawUrl, s.enable_av);
        if (rawUrl.includes("b23.tv")) {
          const rpc = await callBg<{ url: string }>({ type: "PURIFY_SHARE_URL", url: rawUrl }, 6000);
          const resolved = rpc.ok && rpc.data?.url ? rpc.data.url : syncClean;
          out = out.replace(rawUrl, resolved);
        } else {
          out = out.replace(rawUrl, syncClean);
        }
        showToast("漫游X 已净化分享链接", { durationMs: 2000 });
      }
    }

    return origWrite(out);
  };
}

export function initNetHook(): void {
  if (netHookInitialized) return;
  netHookInitialized = true;
  trapWindowPlayinfo();
  patchFetch();
  patchXhr();
  patchWebRtcP2p();
  patchClipboardPurify();

  // Suppress automatic homepage refresh on tab refocus when disable_auto_refresh is ON
  document.addEventListener(
    "visibilitychange",
    (e) => {
      if (getSettings().disable_auto_refresh && location.pathname === "/") {
        e.stopImmediatePropagation();
      }
    },
    true
  );
}
