/**
 * MAIN-world Network & Media Interception Engine (runs at document_start)
 *
 * Implements:
 * - Scheme 2: Anti-PCDN + Smart UPOS Host Replacement + Mirror Pool Registration
 *   (traps window.__playinfo__ + fetch + XHR playurl payloads, incl. progressive durl)
 * - Scheme 1: Pure JS Multi-UPOS Concurrent Sliding-Window Prefetch Accelerator
 *   (intercepts DASH .m4s/.mp4 Range requests on BOTH window.fetch and XMLHttpRequest)
 * - SSR Payload Purification: traps window.__INITIAL_STATE__ for home, related, video rights,
 *   bangumi allow_download, and search SSR payloads
 * - Subtitle interception: /x/player/wbi/v2, /x/player/v2, /x/v2/subtitle/web/view +
 *   native subtitle BCC capture + virtual t2cn/translate/import/close tracks
 * - Unified Fetch + async XHR JSON API Interception (respecting xhr.withCredentials & AbortController)
 * - Area Unlock HTTP parser/reverse-proxy transparent fallback & TH history sync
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
import { bv2av } from "../shared/bv-av.js";
import type { SubtitleCue, SubtitleTrackRef } from "../shared/messages.js";
import type { PublicPageSettings } from "../shared/settings.js";
import {
  callBg,
  getSettings,
  getSettingsGeneration,
  isSettingsReady,
  logDebug,
  onSettingsChange,
  showToast,
  waitForSettingsReady,
} from "./bridge-client.js";
import {
  emitCommentsUpdated,
  emitSubtitleTracks,
  runtimeState,
} from "./runtime-state.js";

const translatedSubtitleCache = new Map<string, SubtitleCue[]>();

const BILI_API_XHR_PATH_MARKERS = [
  "/x/player/",
  "/pgc/player/",
  "/pgc/view/web/season",
  "/x/v2/subtitle/web/view",
  "/x/web-interface/",
  "/x/polymer/web-dynamic/",
  "/x/v2/reply/",
  "/x/space/",
  "/x/seasons_series_list",
  "/x/polymer/web-space/seasons_series_list",
] as const;

let accelerator: MultiUposStreamAccelerator | null = null;
let rawFetchRef: typeof fetch | null = null;
let netHookInitialized = false;
const cleanupCallbacks: Array<() => void> = [];

export function getAccelerator(): MultiUposStreamAccelerator | null {
  return accelerator;
}

function toAbsoluteUrl(rawUrl: string): string {
  if (rawUrl.startsWith("//")) {
    return `${typeof location !== "undefined" ? location.protocol : "https:"}${rawUrl}`;
  }
  if (rawUrl.startsWith("/") && typeof location !== "undefined") {
    return `${location.origin}${rawUrl}`;
  }
  return rawUrl;
}

function currentPageUrlKey(): string {
  return typeof location !== "undefined" ? `${location.pathname}${location.search}` : "";
}

function makeAcceleratorConfig(s: PublicPageSettings) {
  return {
    enabled: s.ext_mt_stream_enabled,
    threads: s.ext_mt_stream_threads,
    chunkBytes: s.ext_mt_stream_chunk_kb * 1024,
    multiUpos: s.ext_mt_multi_upos,
    autoFailover: s.ext_auto_cdn_failover,
  };
}

function filterArrayInPlace<T>(arr: T[], keepPredicate: (item: T) => boolean): boolean {
  let write = 0;
  for (let i = 0; i < arr.length; i++) {
    if (keepPredicate(arr[i])) {
      arr[write++] = arr[i];
    }
  }
  if (write !== arr.length) {
    arr.length = write;
    return true;
  }
  return false;
}

function triggerAiVideoFilterIfNeeded(
  items: Array<HomeCardLike & { bvid?: string }>,
  s: PublicPageSettings
): void {
  if (!s.ai_video_filter_enabled || !s.has_ai_video_filter_prompt || !items.length) return;
  const batch = items
    .filter((it) => it.bvid && it.title)
    .slice(0, 16)
    .map((it) => ({
      id: String(it.bvid),
      title: String(it.title ?? ""),
      author: String(it.owner?.name ?? ""),
      play: Number(it.stat?.view ?? 0),
    }));
  if (!batch.length) return;

  void callBg<string[]>({ type: "AI_VIDEO_FILTER", items: batch }, 25_000).then((res) => {
    if (res.ok && Array.isArray(res.data)) {
      for (const bvid of res.data) {
        runtimeState.aiBlockedBvs.add(bvid);
      }
    }
  });
}

function processPlayUrlObject(payload: Record<string, unknown>, s: PublicPageSettings): boolean {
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

  // Record dual DASH streams + progressive durl for External Downloader / Aria2 push
  const data = (payload.data ?? payload.result) as Record<string, unknown> | undefined;
  const videoInfo = data?.video_info as Record<string, unknown> | undefined;
  const dash = (data?.dash ?? videoInfo?.dash) as
    | {
        video?: Array<{ baseUrl?: string; base_url?: string }>;
        audio?: Array<{ baseUrl?: string; base_url?: string }>;
        dolby?: { audio?: Array<{ baseUrl?: string; base_url?: string }> };
        flac?: { audio?: { baseUrl?: string; base_url?: string } | null };
      }
    | undefined;
  const durl = (data?.durl ?? videoInfo?.durl) as Array<{ url?: string }> | undefined;

  const topVideo = dash?.video?.[0];
  const videoUrl = topVideo?.baseUrl ?? topVideo?.base_url ?? "";

  const flacCandidate = s.prefer_hires ? dash?.flac?.audio : undefined;
  const topAudio =
    (flacCandidate && (flacCandidate.baseUrl || flacCandidate.base_url)
      ? flacCandidate
      : undefined) ??
    dash?.dolby?.audio?.[0] ??
    dash?.audio?.[0];
  const audioUrl = topAudio?.baseUrl ?? topAudio?.base_url ?? "";

  const progUrl = Array.isArray(durl) ? (durl[0]?.url ?? "") : "";

  if (videoUrl || audioUrl || progUrl) {
    runtimeState.latestVideoStreamUrl = videoUrl;
    runtimeState.latestAudioStreamUrl = audioUrl;
    runtimeState.latestProgressiveStreamUrl = progUrl;
    runtimeState.streamCapturedAtUrl = currentPageUrlKey();
  }

  if (res.modified) {
    logDebug("Scheme2", `已优化 playurl 节点并注册 ${Object.keys(res.streamMirrors).length} 条流镜像池`);
  }
  return res.modified;
}

function trapWindowPlayinfo(): void {
  if (typeof window === "undefined") return;
  const win = window as unknown as Record<string, unknown>;
  const origDesc = Object.getOwnPropertyDescriptor(win, "__playinfo__");
  let internalVal: unknown = win.__playinfo__;
  let playinfoProcessedGen = -1;

  const ensurePlayinfoProcessed = () => {
    if (!internalVal || typeof internalVal !== "object") return;
    const gen = getSettingsGeneration();
    if (playinfoProcessedGen === gen) return;
    playinfoProcessedGen = gen;
    try {
      processPlayUrlObject(internalVal as Record<string, unknown>, getSettings());
    } catch {
      // never break page boot
    }
  };

  if (internalVal && typeof internalVal === "object") {
    ensurePlayinfoProcessed();
  }

  const unsub = onSettingsChange(() => {
    ensurePlayinfoProcessed();
  });
  cleanupCallbacks.push(unsub);

  try {
    Object.defineProperty(win, "__playinfo__", {
      configurable: true,
      enumerable: true,
      get() {
        ensurePlayinfoProcessed();
        return internalVal;
      },
      set(val: unknown) {
        internalVal = val;
        playinfoProcessedGen = -1;
        if (val && typeof val === "object" && isSettingsReady()) {
          ensurePlayinfoProcessed();
        }
      },
    });
    cleanupCallbacks.push(() => {
      if (origDesc) {
        Object.defineProperty(win, "__playinfo__", origDesc);
      } else {
        delete win.__playinfo__;
      }
    });
  } catch {
    // non-configurable property fallback
  }
}

function purifySearchResultGroupArrayInPlace(
  groups: Array<{ result_type?: string; data?: SearchItemLike[] }>,
  s: PublicPageSettings
): boolean {
  let modified = false;
  let write = 0;
  for (let i = 0; i < groups.length; i++) {
    const grp = groups[i];
    if (!grp || typeof grp !== "object") {
      groups[write++] = grp;
      continue;
    }
    if (grp.result_type && shouldFilterSearchItem({ result_type: grp.result_type }, s)) {
      modified = true;
      continue;
    }
    if (Array.isArray(grp.data)) {
      if (
        filterArrayInPlace(grp.data, (it) =>
          !shouldFilterSearchItem({ ...it, result_type: it.result_type || grp.result_type }, s)
        )
      ) {
        modified = true;
      }
    }
    groups[write++] = grp;
  }
  if (write !== groups.length) {
    groups.length = write;
    modified = true;
  }
  return modified;
}

function purifySearchPayloadObject(
  data: Record<string, unknown>,
  s: PublicPageSettings,
  isAllV2: boolean
): boolean {
  let modified = false;

  if (isAllV2) {
    if (s.filter_search_type.includes("hot_banner")) {
      if (data.egg_info != null) {
        delete data.egg_info;
        modified = true;
      }
      if (data.activity_info != null) {
        delete data.activity_info;
        modified = true;
      }
    }
    if (s.filter_search_type.includes("related_search") && data.related_search != null) {
      if (Array.isArray(data.related_search)) {
        if (data.related_search.length > 0) {
          data.related_search = [];
          modified = true;
        }
      } else {
        delete data.related_search;
        modified = true;
      }
    }
  }

  if (Array.isArray(data.result)) {
    const first = data.result[0] as { result_type?: string; data?: unknown } | undefined;
    const isGrouped =
      isAllV2 ||
      (first && typeof first === "object" && "result_type" in first && Array.isArray(first.data));
    if (isGrouped) {
      if (
        purifySearchResultGroupArrayInPlace(
          data.result as Array<{ result_type?: string; data?: SearchItemLike[] }>,
          s
        )
      ) {
        modified = true;
      }
    } else if (
      filterArrayInPlace(
        data.result as SearchItemLike[],
        (it) => !shouldFilterSearchItem(it, s)
      )
    ) {
      modified = true;
    }
  }

  return modified;
}

function purifyInitialState(state: Record<string, unknown>, s: PublicPageSettings): void {
  // 1. Home recommend SSR
  const recommendData = state.recommendData as
    | { item?: Array<HomeCardLike & { bvid?: string }> }
    | undefined;
  if (recommendData && Array.isArray(recommendData.item)) {
    filterArrayInPlace(recommendData.item, (it) => !shouldFilterHomeCard(it, s));
    triggerAiVideoFilterIfNeeded(recommendData.item, s);
  }

  // 2. Video detail SSR related list & videoData title/rights
  if (Array.isArray(state.related)) {
    filterArrayInPlace(
      state.related as RelatedVideoLike[],
      (it) => !shouldFilterRelatedVideo(it, s)
    );
  }
  if (Array.isArray(state.Related)) {
    filterArrayInPlace(
      state.Related as RelatedVideoLike[],
      (it) => !shouldFilterRelatedVideo(it, s)
    );
  }

  const videoData = state.videoData as
    | { title?: string; rights?: Record<string, unknown> }
    | undefined;
  if (videoData && typeof videoData === "object") {
    if (typeof videoData.title === "string" && videoData.title) {
      runtimeState.latestVideoTitle = videoData.title;
    }
    if (s.play_arc_conf && videoData.rights && typeof videoData.rights === "object") {
      videoData.rights.download = 1;
      videoData.rights.no_reprint = 0;
    }
  }

  // 3. PGC / Bangumi SSR mediaInfo
  const mediaInfo = state.mediaInfo as
    | { title?: string; season_title?: string; rights?: Record<string, unknown> }
    | undefined;
  if (mediaInfo && typeof mediaInfo === "object") {
    const title = mediaInfo.season_title || mediaInfo.title;
    if (!runtimeState.latestVideoTitle && typeof title === "string" && title) {
      runtimeState.latestVideoTitle = title;
    }
    if (s.allow_download && mediaInfo.rights && typeof mediaInfo.rights === "object") {
      mediaInfo.rights.allow_download = 1;
    }
  }

  // 4. Search SSR payloads
  const isSearchPage =
    (typeof location !== "undefined" && location.hostname.startsWith("search.")) ||
    Boolean(state.allData || state.flowResult || state.searchResult);
  if (isSearchPage) {
    if (state.allData && typeof state.allData === "object") {
      purifySearchPayloadObject(state.allData as Record<string, unknown>, s, true);
    }
    if (state.searchResult && typeof state.searchResult === "object") {
      if (Array.isArray(state.searchResult)) {
        filterArrayInPlace(
          state.searchResult as SearchItemLike[],
          (it) => !shouldFilterSearchItem(it, s)
        );
      } else {
        purifySearchPayloadObject(state.searchResult as Record<string, unknown>, s, false);
      }
    }
    if (Array.isArray(state.flowResult)) {
      purifySearchResultGroupArrayInPlace(
        state.flowResult as Array<{ result_type?: string; data?: SearchItemLike[] }>,
        s
      );
      filterArrayInPlace(
        state.flowResult as SearchItemLike[],
        (it) => !shouldFilterSearchItem(it, s)
      );
    }
    if (Array.isArray(state.result)) {
      purifySearchPayloadObject(state, s, false);
    } else if (state.result && typeof state.result === "object") {
      for (const [key, list] of Object.entries(state.result as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue;
        if (shouldFilterSearchItem({ result_type: key }, s)) {
          list.length = 0;
        } else {
          filterArrayInPlace(
            list as SearchItemLike[],
            (it) => !shouldFilterSearchItem({ ...it, result_type: it.result_type || key }, s)
          );
        }
      }
    }
    if (s.purify_search_types.includes("words")) {
      if (typeof state.defaultSearch === "string") {
        state.defaultSearch = "";
      } else if (state.defaultSearch && typeof state.defaultSearch === "object") {
        const ds = state.defaultSearch as Record<string, unknown>;
        ds.show_name = "";
        ds.name = "";
        ds.url = "";
      }
    }
    if (s.purify_search_types.includes("trending")) {
      if (Array.isArray(state.hotList)) state.hotList.length = 0;
      const trending = state.trending as { list?: unknown[] } | undefined;
      if (trending && Array.isArray(trending.list)) trending.list.length = 0;
    }
  }
}

function trapWindowInitialState(): void {
  if (typeof window === "undefined") return;
  const win = window as unknown as Record<string, unknown>;
  const origDesc = Object.getOwnPropertyDescriptor(win, "__INITIAL_STATE__");
  let internalVal: unknown = win.__INITIAL_STATE__;
  let initialStateProcessedGen = -1;

  const ensureInitialStatePurified = () => {
    if (!internalVal || typeof internalVal !== "object") return;
    const gen = getSettingsGeneration();
    if (initialStateProcessedGen === gen) return;
    initialStateProcessedGen = gen;
    try {
      purifyInitialState(internalVal as Record<string, unknown>, getSettings());
    } catch {
      // never break SSR hydration
    }
  };

  if (internalVal && typeof internalVal === "object") {
    ensureInitialStatePurified();
  }

  const unsub = onSettingsChange(() => {
    ensureInitialStatePurified();
  });
  cleanupCallbacks.push(unsub);

  try {
    Object.defineProperty(win, "__INITIAL_STATE__", {
      configurable: true,
      enumerable: true,
      get() {
        ensureInitialStatePurified();
        return internalVal;
      },
      set(val: unknown) {
        internalVal = val;
        initialStateProcessedGen = -1;
        if (val && typeof val === "object" && isSettingsReady()) {
          ensureInitialStatePurified();
        }
      },
    });
    cleanupCallbacks.push(() => {
      if (origDesc) {
        Object.defineProperty(win, "__INITIAL_STATE__", origDesc);
      } else {
        delete win.__INITIAL_STATE__;
      }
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
    const base = typeof location !== "undefined" ? location.href : "https://www.bilibili.com/";
    return new URL(url, base).searchParams.get("brx_sub_op");
  } catch {
    return null;
  }
}

function stripSubOp(url: string): string {
  try {
    const base = typeof location !== "undefined" ? location.href : "https://www.bilibili.com/";
    const u = new URL(url, base);
    u.searchParams.delete("brx_sub_op");
    return u.toString();
  } catch {
    return url.replace(/[?&]brx_sub_op=[^&]+/g, "");
  }
}

function extractAidCid(
  data: Record<string, unknown>,
  requestUrl?: string
): { aid: number; cid: number } {
  let aid = Number(data.aid ?? data.oid ?? 0) || 0;
  let cid = Number(data.cid ?? 0) || 0;

  if (requestUrl) {
    try {
      const base = typeof location !== "undefined" ? location.href : "https://www.bilibili.com/";
      const u = new URL(requestUrl, base);
      if (!aid) {
        aid = Number(u.searchParams.get("aid") ?? u.searchParams.get("oid") ?? 0) || 0;
      }
      if (!aid) {
        const bvid = u.searchParams.get("bvid");
        if (bvid) {
          try {
            aid = bv2av(bvid);
          } catch {
            // ignore invalid bvid
          }
        }
      }
      if (!cid) {
        cid = Number(u.searchParams.get("cid") ?? 0) || 0;
      }
    } catch {
      // ignore
    }
  }

  return { aid, cid };
}

export function transformSubtitlePayload(
  payload: Record<string, unknown>,
  s: PublicPageSettings,
  requestUrl?: string
): boolean {
  const data = payload.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== "object") return false;

  const subContainer = data.subtitle as { subtitles?: BiliSubtitleItem[] } | undefined;
  const rawTracks = Array.isArray(subContainer?.subtitles)
    ? subContainer.subtitles
    : Array.isArray(data.subtitles)
      ? (data.subtitles as BiliSubtitleItem[])
      : null;

  if (!rawTracks) return false;

  let modified = false;
  const { aid, cid } = extractAidCid(data, requestUrl);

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

  return modified;
}

function transformPlayerV2Payload(
  payload: Record<string, unknown>,
  s: PublicPageSettings,
  requestUrl?: string
): boolean {
  const data = payload.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== "object") return false;
  let modified = false;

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

  if (transformSubtitlePayload(payload, s, requestUrl)) {
    modified = true;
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
    runtimeState.subtitleCapturedAtUrl = currentPageUrlKey();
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
      runtimeState.subtitleCapturedAtUrl = currentPageUrlKey();
      return new Response(JSON.stringify({ ...json, body: nextBody }), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }
  } else if (isTranslate) {
    const srv = getSettings().subtitle_translate_server;
    const tag = srv === "ai" ? "AI" : srv === "google" ? "谷歌" : "微软";
    showToast(`漫游X 正在使用 ${tag} 翻译字幕（共 ${lines.length} 条）…`, { durationMs: 2600 });
    const title =
      typeof document !== "undefined"
        ? document.title.replace(/_哔哩哔哩_bilibili$/, "").trim()
        : "";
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
      runtimeState.subtitleCapturedAtUrl = currentPageUrlKey();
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
  runtimeState.subtitleCapturedAtUrl = currentPageUrlKey();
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
  s: PublicPageSettings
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

function recordNativeSubtitleFromJson(json: { body?: SubtitleCue[] }): void {
  if (Array.isArray(json.body) && json.body.length > 0) {
    runtimeState.latestSubtitleBcc = json.body;
    runtimeState.subtitleCapturedAtUrl = currentPageUrlKey();
  }
}

function maybePromoteLiveMaxQn(url: string, s: PublicPageSettings): string {
  if (
    s.default_max_qn &&
    url.includes("api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo")
  ) {
    try {
      const base = typeof location !== "undefined" ? location.href : "https://live.bilibili.com/";
      const u = new URL(url, base);
      if (!u.searchParams.get("qn") || u.searchParams.get("qn") === "0") {
        u.searchParams.set("qn", "10000");
        return u.toString();
      }
    } catch {
      // ignore
    }
  }
  return url;
}

// =========================================================================
// Unified Bilibili JSON API Response Transformer
// =========================================================================
async function transformBiliApiJson(
  url: string,
  payload: Record<string, unknown>,
  s: PublicPageSettings
): Promise<{ payload: Record<string, unknown>; modified: boolean }> {
  let u: URL;
  try {
    const base = typeof location !== "undefined" ? location.href : "https://www.bilibili.com/";
    u = new URL(url, base);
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
    if (isLimited && allowHttpArea && s.has_area_servers) {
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
          runtimeState.thUnlockedEpId = String(params.ep_id || params.cid || "");
          void callBg({
            type: "SAVE_TH_HISTORY",
            entry: {
              epId: runtimeState.thUnlockedEpId,
              cid: params.cid,
              progressSec: 0,
              title: runtimeState.latestVideoTitle,
            },
          });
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
  if (path.includes("/pgc/view/web/season")) {
    const code = Number(payload.code ?? 0);
    if (
      s.main_func &&
      s.area_unlock_mode !== "pac" &&
      (code === -10403 || code === -404) &&
      s.has_area_servers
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
    const resObj = payload.result as {
      title?: string;
      season_title?: string;
      rights?: Record<string, unknown>;
    } | undefined;
    const seasonTitle = resObj?.season_title || resObj?.title;
    if (seasonTitle) {
      runtimeState.latestVideoTitle = seasonTitle;
    }
    if (s.allow_download && resObj?.rights) {
      resObj.rights.allow_download = 1;
      modified = true;
    }
    return { payload, modified };
  }

  // 3a. Player v2 (Subtitles + View Points + Popups)
  if (path.includes("/x/player/wbi/v2") || path.includes("/x/player/v2")) {
    modified = transformPlayerV2Payload(payload, s, url);
    return { payload, modified };
  }

  // 3b. Dedicated Subtitle View API (/x/v2/subtitle/web/view)
  if (path.includes("/x/v2/subtitle/web/view")) {
    modified = transformSubtitlePayload(payload, s, url);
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
      triggerAiVideoFilterIfNeeded(data.item, s);
    }
    return { payload, modified };
  }

  // 5. Popular Feed
  if (path.includes("/x/web-interface/popular")) {
    const data = payload.data as { list?: HomeCardLike[] } | undefined;
    if (data && Array.isArray(data.list)) {
      const before = data.list.length;
      data.list = data.list.filter((it) => {
        if (
          s.block_popular_rcmd_up &&
          (it.goto === "up" ||
            (typeof it.rcmd_reason === "object" && (it.rcmd_reason?.content ?? "").includes("UP")))
        ) {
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
  if (path.includes("/x/v2/reply/") && !path.includes("/x/v2/reply/add")) {
    const data = payload.data as {
      replies?: CommentReplyLike[] | null;
      top_replies?: CommentReplyLike[] | null;
      upper?: { top?: CommentReplyLike | null } | null;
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
      if (data.upper?.top) {
        const kept = filterCommentList([data.upper.top], s);
        if (kept.length === 0) {
          data.upper.top = null;
          modified = true;
        }
      }
      if (typeof window !== "undefined") {
        window.setTimeout(() => emitCommentsUpdated(), 80);
        window.setTimeout(() => emitCommentsUpdated(), 400);
      }
    }
    return { payload, modified };
  }

  // 9. Search Purification & Filtering
  if (
    path.includes("/x/web-interface/wbi/search/default") ||
    path.includes("/x/web-interface/search/default")
  ) {
    if (s.purify_search_types.includes("words")) {
      payload.data = { show_name: "", name: "", url: "" };
      modified = true;
    }
    return { payload, modified };
  }

  if (
    path.includes("/x/web-interface/wbi/search/square") ||
    path.includes("/x/web-interface/search/square") ||
    path.includes("/x/web-interface/wbi/search/recommend") ||
    path.includes("/x/web-interface/search/recommend")
  ) {
    const data = payload.data as Record<string, unknown> | unknown[] | undefined;
    if (s.purify_search_types.includes("trending") && data && !Array.isArray(data)) {
      const trending = data.trending as { list?: unknown[] } | undefined;
      if (trending && Array.isArray(trending.list) && trending.list.length > 0) {
        trending.list = [];
        modified = true;
      }
    }
    if (s.purify_search_types.includes("recommend")) {
      if (Array.isArray(data)) {
        if (data.length > 0) {
          payload.data = [];
          modified = true;
        }
      } else if (data && typeof data === "object") {
        for (const key of ["recommend", "guess", "recommend_list", "recommends"]) {
          const val = data[key];
          if (Array.isArray(val)) {
            if (val.length > 0) {
              data[key] = [];
              modified = true;
            }
          } else if (val && typeof val === "object") {
            const obj = val as Record<string, unknown>;
            if (Array.isArray(obj.list) && obj.list.length > 0) {
              obj.list = [];
              modified = true;
            } else if (Object.keys(obj).length > 0) {
              data[key] = {};
              modified = true;
            }
          }
        }
        if (path.includes("/search/recommend")) {
          for (const key of ["list", "result", "items"]) {
            if (Array.isArray(data[key]) && (data[key] as unknown[]).length > 0) {
              data[key] = [];
              modified = true;
            }
          }
        }
      }
    }
    return { payload, modified };
  }

  if (
    path.includes("/x/web-interface/wbi/search/all/v2") ||
    path.includes("/x/web-interface/search/all/v2") ||
    path.includes("/x/web-interface/wbi/search/type") ||
    path.includes("/x/web-interface/search/type")
  ) {
    const data = payload.data as Record<string, unknown> | undefined;
    const isAllV2 = path.includes("/all/v2");
    if (data && typeof data === "object") {
      if (purifySearchPayloadObject(data, s, isAllV2)) {
        modified = true;
      }
    }
    // Cross-region bangumi / movie search merge when unlocked & area servers configured
    if (
      s.main_func &&
      s.area_unlock_mode !== "pac" &&
      (s.search_area_bangumi || s.search_area_movie) &&
      s.has_area_servers &&
      isAllV2 &&
      data &&
      Array.isArray(data.result)
    ) {
      const keyword = u.searchParams.get("keyword") ?? "";
      if (keyword) {
        const types: string[] = [];
        if (s.search_area_bangumi && !s.filter_search_type.includes("bangumi")) {
          types.push("media_bangumi");
        }
        if (s.search_area_movie && !s.filter_search_type.includes("bangumi")) {
          types.push("media_ft");
        }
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

  // 10. Space ignore blacklist hint & Space UGC seasons/series list purification
  if (s.ignore_blacklist && path.includes("/x/space/wbi/acc/info")) {
    const data = payload.data as { silence?: number } | undefined;
    if (data && data.silence) {
      data.silence = 0;
      modified = true;
    }
    return { payload, modified };
  }

  if (s.customize_space.includes("ugcSeasonList") && path.includes("/seasons_series_list")) {
    const data = payload.data as { items_lists?: unknown } | undefined;
    if (data && data.items_lists != null) {
      if (Array.isArray(data.items_lists)) {
        data.items_lists = [];
      } else if (typeof data.items_lists === "object") {
        data.items_lists = {
          page: { page_num: 1, page_size: 20, total: 0 },
          seasons_list: [],
          series_list: [],
        };
      }
      modified = true;
    }
    return { payload, modified };
  }

  return { payload, modified };
}

// =========================================================================
// Comment Censorship Post-Publish Trigger
// =========================================================================
function extractBodyParams(requestBody: unknown): URLSearchParams {
  if (requestBody instanceof URLSearchParams) {
    return requestBody;
  }
  if (typeof requestBody === "string") {
    return new URLSearchParams(requestBody);
  }
  const params = new URLSearchParams();
  if (typeof FormData !== "undefined" && requestBody instanceof FormData) {
    requestBody.forEach((v, k) => {
      if (typeof v === "string") params.set(k, v);
    });
  }
  return params;
}

function maybeTriggerCommentAudit(
  requestBody: unknown,
  responseJson: Record<string, unknown>
): void {
  const s = getSettings();
  if (!s.check_comment) return;
  if (Number(responseJson.code ?? -1) !== 0) return;

  const data = responseJson.data as {
    rpid?: number;
    reply?: {
      oid?: number;
      root?: number;
      type?: number;
      content?: { message?: string; pictures?: unknown[] };
    };
  } | undefined;
  const rpid = Number(data?.rpid ?? 0);
  if (!rpid) return;

  const params = extractBodyParams(requestBody);
  let oid = Number(data?.reply?.oid ?? 0);
  const rootId = Number(data?.reply?.root ?? params.get("root") ?? 0);
  let typeCode = Number(data?.reply?.type ?? 0);
  let message = String(data?.reply?.content?.message ?? "");
  let hasPicture =
    Array.isArray(data?.reply?.content?.pictures) &&
    data!.reply!.content!.pictures!.length > 0;

  if (!oid) oid = Number(params.get("oid") ?? 0);
  if (!typeCode) typeCode = Number(params.get("type") ?? 1) || 1;
  if (!message) message = String(params.get("message") ?? "");
  if (params.get("pictures")) hasPicture = true;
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
      rootId,
      attempt,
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
function isRelevantFetchForSettings(absUrl: string): boolean {
  return (
    absUrl.includes("api.bilibili.com/") ||
    absUrl.includes("api.live.bilibili.com/") ||
    absUrl.includes("aisubtitle.hdslb.com") ||
    absUrl.includes("/bfs/subtitle/") ||
    Boolean(getSubOp(absUrl)) ||
    isDashMediaUrl(absUrl)
  );
}

function patchFetch(): void {
  if (typeof window === "undefined" || typeof window.fetch !== "function") return;
  const origFetch = window.fetch.bind(window);
  const previousFetchDesc = Object.getOwnPropertyDescriptor(window, "fetch");
  const previousFetchVal = window.fetch;
  rawFetchRef = origFetch;
  accelerator = new MultiUposStreamAccelerator(makeAcceleratorConfig(getSettings()), origFetch);

  const unsub = onSettingsChange((next) => {
    accelerator?.updateConfig(makeAcceleratorConfig(next));
  });
  cleanupCallbacks.push(unsub);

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
    const { url, range, method } = getUrlAndRange(input, init);
    const absUrl = toAbsoluteUrl(url);

    if (isRelevantFetchForSettings(absUrl) && !isSettingsReady()) {
      await waitForSettingsReady(80);
    }
    const s = getSettings();

    // 1. Live room default max quality (promote qn=10000 in playinfo request)
    const promotedUrl = maybePromoteLiveMaxQn(absUrl, s);
    if (promotedUrl !== absUrl) {
      input = typeof Request !== "undefined" && input instanceof Request
        ? new Request(promotedUrl, input)
        : promotedUrl;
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
        recordNativeSubtitleFromJson(j);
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

  cleanupCallbacks.push(() => {
    if (previousFetchDesc) {
      Object.defineProperty(window, "fetch", previousFetchDesc);
    } else {
      window.fetch = previousFetchVal;
    }
  });
}

// =========================================================================
// Patch XMLHttpRequest (Unified Fetch-backed API/Subtitle + Scheme 1 .m4s acceleration)
// =========================================================================
export function shouldInterceptBiliXhrJson(url: string): boolean {
  try {
    const base = typeof location !== "undefined" ? location.href : "https://www.bilibili.com/";
    const u = new URL(url, base);
    const host = u.hostname.toLowerCase();
    const path = u.pathname;
    if (host === "api.bilibili.com") {
      return BILI_API_XHR_PATH_MARKERS.some((marker) => path.includes(marker));
    }
    if (host === "api.live.bilibili.com") {
      return path.includes("/xlive/web-room/v2/index/getRoomPlayInfo");
    }
    if (host === "aisubtitle.hdslb.com" || path.includes("/bfs/subtitle/")) {
      return true;
    }
    return false;
  } catch {
    return (
      (url.includes("api.bilibili.com/") &&
        BILI_API_XHR_PATH_MARKERS.some((marker) => url.includes(marker))) ||
      url.includes("api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo") ||
      url.includes("aisubtitle.hdslb.com/") ||
      url.includes("/bfs/subtitle/")
    );
  }
}

interface BrxXhrMeta {
  method: string;
  url: string;
  async: boolean;
  headers: Record<string, string>;
  aborted: boolean;
  intercepted: boolean;
  abortController?: AbortController;
}

const xhrMetaMap = new WeakMap<XMLHttpRequest, BrxXhrMeta>();

function clearOwnXhrOverrides(xhr: XMLHttpRequest): void {
  const obj = xhr as unknown as Record<string, unknown>;
  for (const prop of [
    "readyState",
    "status",
    "statusText",
    "responseURL",
    "response",
    "responseText",
    "getResponseHeader",
    "getAllResponseHeaders",
  ]) {
    if (Object.prototype.hasOwnProperty.call(obj, prop)) {
      delete obj[prop];
    }
  }
}

function synthesizeXhrResponse(
  xhr: XMLHttpRequest,
  meta: BrxXhrMeta,
  responseUrl: string,
  status: number,
  statusText: string,
  headers: Headers,
  bytes: Uint8Array,
  fallbackMime: string
): void {
  if (meta.aborted) return;

  const headersMap: Record<string, string> = {};
  headers.forEach((v, k) => {
    headersMap[k.toLowerCase()] = v;
  });
  const rawHeaderBlock = Object.entries(headersMap)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\r\n");

  const needsText = xhr.responseType === "" || xhr.responseType === "text";
  const textVal =
    needsText || xhr.responseType === "json" ? new TextDecoder().decode(bytes) : "";

  let respValue: unknown;
  if (xhr.responseType === "arraybuffer") {
    respValue = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  } else if (xhr.responseType === "blob") {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    respValue = new Blob([ab], { type: headersMap["content-type"] || fallbackMime });
  } else if (xhr.responseType === "json") {
    try {
      respValue = JSON.parse(textVal);
    } catch {
      respValue = null;
    }
  } else {
    respValue = textVal;
  }

  let curReadyState = 2;
  Object.defineProperties(xhr, {
    readyState: { configurable: true, get: () => curReadyState },
    status: { configurable: true, get: () => status },
    statusText: { configurable: true, get: () => statusText },
    responseURL: { configurable: true, get: () => responseUrl },
    response: { configurable: true, get: () => respValue },
    responseText: {
      configurable: true,
      get: () => (needsText ? textVal : ""),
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
    if (meta.aborted) return;
    curReadyState = st;
    xhr.dispatchEvent(new Event("readystatechange"));
  };

  emitState(2);
  emitState(3);
  if (meta.aborted) return;
  xhr.dispatchEvent(
    new ProgressEvent("progress", {
      lengthComputable: true,
      loaded: bytes.byteLength,
      total: bytes.byteLength,
    })
  );
  emitState(4);
  if (meta.aborted) return;
  xhr.dispatchEvent(
    new ProgressEvent("load", {
      lengthComputable: true,
      loaded: bytes.byteLength,
      total: bytes.byteLength,
    })
  );
  if (meta.aborted) return;
  xhr.dispatchEvent(
    new ProgressEvent("loadend", {
      lengthComputable: true,
      loaded: bytes.byteLength,
      total: bytes.byteLength,
    })
  );
}

function synthesizeXhrFailure(
  xhr: XMLHttpRequest,
  meta: BrxXhrMeta,
  responseUrl: string,
  timedOut: boolean
): void {
  if (meta.aborted) return;
  Object.defineProperties(xhr, {
    readyState: { configurable: true, get: () => 4 },
    status: { configurable: true, get: () => 0 },
    statusText: { configurable: true, get: () => "" },
    responseURL: { configurable: true, get: () => responseUrl },
    response: {
      configurable: true,
      get: () => (xhr.responseType === "" || xhr.responseType === "text" ? "" : null),
    },
    responseText: { configurable: true, get: () => "" },
    getResponseHeader: { configurable: true, value: () => null },
    getAllResponseHeaders: { configurable: true, value: () => "" },
  });
  xhr.dispatchEvent(new Event("readystatechange"));
  if (meta.aborted) return;
  xhr.dispatchEvent(new ProgressEvent(timedOut ? "timeout" : "error"));
  if (meta.aborted) return;
  xhr.dispatchEvent(new ProgressEvent("loadend"));
}

function patchXhr(): void {
  if (typeof XMLHttpRequest === "undefined") return;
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
    clearOwnXhrOverrides(this);
    const rawUrl = typeof url === "string" ? url : url.toString();
    const absUrl = toAbsoluteUrl(rawUrl);
    const isAsync = async !== false;
    xhrMetaMap.set(this, {
      method: method.toUpperCase(),
      url: absUrl,
      async: isAsync,
      headers: {},
      aborted: false,
      intercepted: false,
    });
    return origOpen.call(this, method, url, isAsync, username ?? null, password ?? null);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name: string, value: string): void {
    const meta = xhrMetaMap.get(this);
    if (meta) {
      const key = name.toLowerCase();
      meta.headers[key] = meta.headers[key] ? `${meta.headers[key]}, ${value}` : value;
    }
    return origSetHeader.call(this, name, value);
  };

  XMLHttpRequest.prototype.abort = function (): void {
    const meta = xhrMetaMap.get(this);
    if (meta) {
      meta.aborted = true;
      meta.abortController?.abort();
    }
    return origAbort.call(this);
  };

  XMLHttpRequest.prototype.send = function (
    body?: Document | XMLHttpRequestBodyInit | null
  ): void {
    const meta = xhrMetaMap.get(this);
    const sNow = getSettings();

    // 1. Scheme 1: Intercept DASH .m4s/.mp4 XHR Range requests (Bilibili bpx-player DASH engine!)
    if (
      meta &&
      meta.async &&
      meta.method === "GET" &&
      (sNow.ext_mt_stream_enabled || !isSettingsReady()) &&
      meta.headers["range"] &&
      accelerator &&
      isDashMediaUrl(meta.url)
    ) {
      meta.intercepted = true;
      const xhr = this;
      const rangeHeader = meta.headers["range"];

      (async () => {
        if (!isSettingsReady()) await waitForSettingsReady(80);
        if (meta.aborted) return;
        if (!getSettings().ext_mt_stream_enabled) {
          meta.intercepted = false;
          origSend.call(xhr, body);
          return;
        }
        const resp = await accelerator!.handleRangeRequest(meta.url, rangeHeader);
        if (meta.aborted) return;
        if (!resp) {
          meta.intercepted = false;
          origSend.call(xhr, body);
          return;
        }
        const buf = new Uint8Array(await resp.arrayBuffer());
        synthesizeXhrResponse(
          xhr,
          meta,
          meta.url,
          resp.status,
          resp.statusText || "Partial Content",
          resp.headers,
          buf,
          "video/iso.segment"
        );
      })().catch(() => {
        if (!meta.aborted) {
          meta.intercepted = false;
          origSend.call(xhr, body);
        }
      });
      return;
    }

    // 2. Virtual subtitle XHR interception (?brx_sub_op=...)
    if (meta && meta.async && meta.method === "GET" && rawFetchRef && getSubOp(meta.url)) {
      meta.intercepted = true;
      const xhr = this;
      (async () => {
        if (!isSettingsReady()) await waitForSettingsReady(80);
        if (meta.aborted) return;
        const resp = await handleVirtualSubtitleFetch(meta.url, rawFetchRef!);
        if (meta.aborted) return;
        if (!resp) {
          meta.intercepted = false;
          origSend.call(xhr, body);
          return;
        }
        const bytes = new Uint8Array(await resp.arrayBuffer());
        synthesizeXhrResponse(
          xhr,
          meta,
          meta.url,
          resp.status,
          resp.statusText || "OK",
          resp.headers,
          bytes,
          "application/json; charset=utf-8"
        );
      })().catch(() => {
        if (!meta.aborted) {
          meta.intercepted = false;
          origSend.call(xhr, body);
        }
      });
      return;
    }

    // 3. Unified async JSON API & native subtitle XHR interception backed by origFetch
    if (meta && meta.async && rawFetchRef && shouldInterceptBiliXhrJson(meta.url)) {
      meta.intercepted = true;
      const xhr = this;
      const ctrl = new AbortController();
      meta.abortController = ctrl;
      let timedOut = false;
      const timeoutId =
        xhr.timeout > 0
          ? window.setTimeout(() => {
              timedOut = true;
              ctrl.abort();
            }, xhr.timeout)
          : null;

      (async () => {
        if (!isSettingsReady()) await waitForSettingsReady(80);
        if (meta.aborted) return;
        const s = getSettings();
        const targetUrl = maybePromoteLiveMaxQn(meta.url, s);

        const fetchInit: RequestInit = {
          method: meta.method,
          headers: meta.headers,
          signal: ctrl.signal,
          credentials: xhr.withCredentials ? "include" : "same-origin",
        };
        if (meta.method !== "GET" && meta.method !== "HEAD" && body !== undefined && body !== null) {
          fetchInit.body =
            typeof Document !== "undefined" && body instanceof Document
              ? new XMLSerializer().serializeToString(body)
              : (body as BodyInit);
        }

        const resp = await rawFetchRef!(targetUrl, fetchInit);
        if (meta.aborted) return;

        let bytes = new Uint8Array(await resp.arrayBuffer());
        if (meta.aborted) return;
        const respHeaders = new Headers(resp.headers);

        if (resp.ok) {
          if (targetUrl.includes("aisubtitle.hdslb.com") || targetUrl.includes("/bfs/subtitle/")) {
            try {
              const text = new TextDecoder().decode(bytes);
              const j = JSON.parse(text) as { body?: SubtitleCue[] };
              recordNativeSubtitleFromJson(j);
            } catch {
              // ignore
            }
          } else {
            const ct = resp.headers.get("content-type") ?? "";
            const maybeJson = ct.includes("application/json") || ct.includes("text/plain") || ct === "";
            if (maybeJson) {
              const text = new TextDecoder().decode(bytes);
              if (text.trimStart().startsWith("{")) {
                try {
                  const json = JSON.parse(text) as Record<string, unknown>;
                  if (json && typeof json === "object") {
                    if (meta.method === "POST" && targetUrl.includes("/x/v2/reply/add")) {
                      maybeTriggerCommentAudit(body, json);
                    } else if (
                      targetUrl.includes("api.bilibili.com/") ||
                      targetUrl.includes("api.live.bilibili.com/")
                    ) {
                      const { payload, modified } = await transformBiliApiJson(targetUrl, json, s);
                      if (meta.aborted) return;
                      if (modified) {
                        bytes = new TextEncoder().encode(JSON.stringify(payload));
                        respHeaders.delete("content-length");
                        respHeaders.delete("content-encoding");
                      }
                    }
                  }
                } catch {
                  // fall back to original bytes
                }
              }
            }
          }
        }

        synthesizeXhrResponse(
          xhr,
          meta,
          resp.url || targetUrl,
          resp.status,
          resp.statusText || (resp.ok ? "OK" : ""),
          respHeaders,
          bytes,
          resp.headers.get("content-type") || "application/json; charset=utf-8"
        );
      })()
        .catch(() => {
          synthesizeXhrFailure(xhr, meta, meta.url, timedOut);
        })
        .finally(() => {
          if (timeoutId !== null) window.clearTimeout(timeoutId);
        });
      return;
    }

    return origSend.call(this, body);
  };

  cleanupCallbacks.push(() => {
    XMLHttpRequest.prototype.open = origOpen;
    XMLHttpRequest.prototype.setRequestHeader = origSetHeader;
    XMLHttpRequest.prototype.send = origSend;
    XMLHttpRequest.prototype.abort = origAbort;
  });
}

// =========================================================================
// WebRTC P2P Upload Blocker (disable_p2p_upload)
// =========================================================================
function patchWebRtcP2p(): void {
  if (typeof window === "undefined") return;
  const wrapCtor = (name: "RTCPeerConnection" | "webkitRTCPeerConnection") => {
    const win = window as unknown as Record<string, unknown>;
    const origDesc = Object.getOwnPropertyDescriptor(win, name);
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
          // Return an inert PeerConnection with empty ICE config and disabled createOffer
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
    cleanupCallbacks.push(() => {
      if (origDesc) {
        Object.defineProperty(win, name, origDesc);
      } else {
        win[name] = Orig;
      }
    });
  };

  wrapCtor("RTCPeerConnection");
  wrapCtor("webkitRTCPeerConnection");
}

// =========================================================================
// Share URL Purification (purify_share + uid_copy_no_prefix)
// =========================================================================
function patchClipboardPurify(): void {
  if (typeof navigator === "undefined") return;
  const clip = navigator.clipboard;
  if (!clip || typeof clip.writeText !== "function") return;
  const origWriteDesc = Object.getOwnPropertyDescriptor(clip, "writeText");
  const origWriteVal = clip.writeText;
  const origWrite = origWriteVal.bind(clip);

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

  cleanupCallbacks.push(() => {
    if (origWriteDesc) {
      Object.defineProperty(clip, "writeText", origWriteDesc);
    } else {
      clip.writeText = origWriteVal;
    }
  });
}

export function initNetHook(): void {
  if (netHookInitialized) return;
  netHookInitialized = true;
  trapWindowPlayinfo();
  trapWindowInitialState();
  patchFetch();
  patchXhr();
  patchWebRtcP2p();
  patchClipboardPurify();

  if (typeof document !== "undefined") {
    // Suppress automatic homepage refresh on tab refocus when disable_auto_refresh is ON
    const onVisChange = (e: Event) => {
      if (getSettings().disable_auto_refresh && location.pathname === "/") {
        e.stopImmediatePropagation();
      }
    };
    document.addEventListener("visibilitychange", onVisChange, true);
    cleanupCallbacks.push(() => {
      document.removeEventListener("visibilitychange", onVisChange, true);
    });
  }
}

export function resetNetHookForTest(): void {
  while (cleanupCallbacks.length > 0) {
    const fn = cleanupCallbacks.pop();
    try {
      fn?.();
    } catch {
      // ignore cleanup failures
    }
  }
  accelerator?.clearAll();
  accelerator = null;
  rawFetchRef = null;
  translatedSubtitleCache.clear();
  netHookInitialized = false;
}
