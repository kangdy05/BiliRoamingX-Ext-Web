/**
 * Scheme 2 Core: Anti-PCDN + Smart UPOS Node Selection & Backup Pool Builder
 * (Exact port of BiliRoamingX UposReplacer.kt + SpeedTestDialog.kt enhanced for Web)
 */

import { DEFAULT_UPOS_MIRROR_POOL } from "../shared/constants.js";

const IP_PCDN_REGEX = /^https?:\/\/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/;
const BCACHE_REGEX = /^https?:\/\/cn-.*\.bilivideo/;
const URL_BW_REGEX = /([?&]bw=)(\d+)/;

/**
 * Only raises artificially throttled low `bw` values up to 1280000;
 * NEVER downgrades high-bitrate 4K/8K streams (e.g. bw=17533021)!
 */
function ensureMinimumBandwidthParam(url: string): string {
  return url.replace(URL_BW_REGEX, (full, prefix: string, val: string) => {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0 && num < 1280000) {
      return `${prefix}1280000`;
    }
    return full;
  });
}

export function isPcdnUrl(url: string): boolean {
  if (!url) return false;
  const lower = url.toLowerCase();
  return (
    lower.includes("szbdyd.com") ||
    lower.includes(".mcdn.bilivideo") ||
    lower.includes(".pcdn.") ||
    IP_PCDN_REGEX.test(lower)
  );
}

export function isBCacheUrl(url: string): boolean {
  return BCACHE_REGEX.test(url.toLowerCase());
}

export function isOfficialUposHost(host: string): boolean {
  const h = host.toLowerCase();
  return (
    h.includes("upos-") ||
    h.endsWith(".bilivideo.com") ||
    h.endsWith(".akamaized.net")
  ) && !h.includes(".mcdn.") && !h.includes("szbdyd.com") && !/^\d+\.\d+\.\d+\.\d+$/.test(h);
}

export function replaceUrlHost(rawUrl: string, targetHost: string): string {
  try {
    const u = new URL(rawUrl);
    const xySource = u.searchParams.get("xy_usource");
    const chosen =
      targetHost && targetHost !== "$1"
        ? targetHost
        : xySource && isOfficialUposHost(xySource)
          ? xySource
          : u.hostname;
    u.hostname = chosen;
    if (u.protocol === "http:") u.protocol = "https:";
    return ensureMinimumBandwidthParam(u.toString());
  } catch {
    return rawUrl;
  }
}

export interface StreamUrlSet {
  baseUrl: string;
  backupUrls: string[];
  mirrorPool: string[];
}

/**
 * Scheme 2 processor for a single DASH video/audio stream entry:
 * 1. Strips PCDN nodes (szbdyd.com, *.mcdn.bilivideo.*, raw IP hosts) when stripPcdn is ON.
 * 2. Replaces host with user's preferred UPOS (if != "$1") or recovers official UPOS from xy_usource / backupUrls.
 * 3. Builds a deduplicated multi-UPOS mirror pool for Scheme 1 cross-domain round-robin prefetching.
 */
export function optimizeStreamUrls(params: {
  baseUrl: string;
  backupUrls?: string[];
  preferredUpos: string;
  stripPcdn: boolean;
  enableMultiUpos: boolean;
}): StreamUrlSet {
  const rawAll = [params.baseUrl, ...(params.backupUrls ?? [])].filter(
    (u): u is string => typeof u === "string" && u.startsWith("http")
  );
  if (!rawAll.length) {
    return { baseUrl: params.baseUrl, backupUrls: params.backupUrls ?? [], mirrorPool: [] };
  }

  const nonPcdn = params.stripPcdn ? rawAll.filter((u) => !isPcdnUrl(u)) : rawAll;
  const preferredClean = nonPcdn.filter((u) => !isBCacheUrl(u));
  let primaryTemplate = preferredClean[0] ?? nonPcdn[0] ?? rawAll[0];

  // If every URL was PCDN, rewrite host to preferred UPOS or default ali/hw UPOS
  if (params.stripPcdn && isPcdnUrl(primaryTemplate)) {
    const fallbackHost =
      params.preferredUpos && params.preferredUpos !== "$1"
        ? params.preferredUpos
        : DEFAULT_UPOS_MIRROR_POOL[0];
    primaryTemplate = replaceUrlHost(primaryTemplate, fallbackHost);
  } else if (params.preferredUpos && params.preferredUpos !== "$1") {
    primaryTemplate = replaceUrlHost(primaryTemplate, params.preferredUpos);
  } else {
    primaryTemplate = ensureMinimumBandwidthParam(primaryTemplate);
  }

  const mirrorSet = new Set<string>();
  const seenHosts = new Set<string>();
  const pushUnique = (u: string) => {
    try {
      const host = new URL(u).hostname;
      if (!seenHosts.has(host)) {
        seenHosts.add(host);
        mirrorSet.add(u);
      }
    } catch {
      // ignore invalid URL
    }
  };

  pushUnique(primaryTemplate);

  // Add clean non-PCDN originals
  for (const u of nonPcdn) {
    pushUnique(ensureMinimumBandwidthParam(u));
  }

  // Add interchangeable official UPOS mirror domains for Scheme 1 multi-TCP round-robin
  if (params.enableMultiUpos) {
    try {
      const parsed = new URL(primaryTemplate);
      // Only synthesize cross-mirror variants for standard upos-sz-mirror* paths
      if (parsed.hostname.includes("upos-sz-mirror") || parsed.hostname.includes("upos-")) {
        for (const host of DEFAULT_UPOS_MIRROR_POOL) {
          pushUnique(replaceUrlHost(primaryTemplate, host));
        }
      }
    } catch {
      // ignore
    }
  }

  const mirrorPool = Array.from(mirrorSet);
  return {
    baseUrl: mirrorPool[0] ?? primaryTemplate,
    backupUrls: mirrorPool.slice(1),
    mirrorPool,
  };
}

/**
 * Rewrites all DASH video & audio streams in a Bilibili playurl payload (UGC or PGC).
 */
export function optimizePlayUrlPayload(
  payload: Record<string, unknown>,
  options: { preferredUpos: string; stripPcdn: boolean; enableMultiUpos: boolean }
): { modified: boolean; streamMirrors: Record<string, string[]> } {
  const streamMirrors: Record<string, string[]> = {};
  let modified = false;

  const data = (payload.data ?? payload.result) as Record<string, unknown> | undefined;
  if (!data || typeof data !== "object") return { modified, streamMirrors };

  const dash = (data.dash ?? (data.video_info as Record<string, unknown> | undefined)?.dash) as
    | { video?: Array<Record<string, unknown>>; audio?: Array<Record<string, unknown>>; dolby?: { audio?: Array<Record<string, unknown>> }; flac?: { audio?: Record<string, unknown> } }
    | undefined;

  const patchItem = (item: Record<string, unknown>) => {
    const base = (item.baseUrl ?? item.base_url) as string | undefined;
    if (!base) return;
    const backups = ((item.backupUrl ?? item.backup_url) as string[] | undefined) ?? [];
    const res = optimizeStreamUrls({
      baseUrl: base,
      backupUrls: backups,
      preferredUpos: options.preferredUpos,
      stripPcdn: options.stripPcdn,
      enableMultiUpos: options.enableMultiUpos,
    });
    if (res.baseUrl !== base || res.backupUrls.length !== backups.length) {
      modified = true;
    }
    if ("baseUrl" in item) item.baseUrl = res.baseUrl;
    if ("base_url" in item) item.base_url = res.baseUrl;
    if ("backupUrl" in item) item.backupUrl = res.backupUrls;
    if ("backup_url" in item) item.backup_url = res.backupUrls;

    // Register path key -> mirror pool so Scheme 1 interceptor knows all valid mirror URLs
    try {
      const key = new URL(res.baseUrl).pathname;
      streamMirrors[key] = res.mirrorPool;
    } catch {
      // ignore
    }
  };

  if (dash) {
    if (Array.isArray(dash.video)) dash.video.forEach(patchItem);
    if (Array.isArray(dash.audio)) dash.audio.forEach(patchItem);
    if (Array.isArray(dash.dolby?.audio)) dash.dolby.audio.forEach(patchItem);
    if (dash.flac?.audio && typeof dash.flac.audio === "object") patchItem(dash.flac.audio);
  }

  return { modified, streamMirrors };
}

/**
 * Fetches a real public Bilibili audio/video stream URL for UPOS speed testing.
 */
export async function getUposSpeedTestSampleUrl(fetchFn: typeof fetch = fetch): Promise<string | null> {
  // Public official test video BV1XX4y1k7U2 (same aid=354638380 cid=1085240781 as upstream UposReplacer.kt)
  try {
    const resp = await fetchFn(
      "https://api.bilibili.com/x/player/playurl?avid=354638380&cid=1085240781&qn=80&fnval=16&fourk=1",
      { credentials: "include" }
    );
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      data?: { dash?: { video?: Array<{ baseUrl?: string; base_url?: string }>; audio?: Array<{ baseUrl?: string; base_url?: string }> } };
    };
    const videos = json?.data?.dash?.video ?? [];
    const audios = json?.data?.dash?.audio ?? [];
    const candidate =
      videos.find((v) => !isPcdnUrl(v.baseUrl ?? v.base_url ?? "")) ??
      videos[0] ??
      audios[0];
    return candidate?.baseUrl ?? candidate?.base_url ?? null;
  } catch {
    return null;
  }
}

/**
 * Measures real download speed (KB/s) for a specific UPOS host using a 1.5 MB Range request (5s timeout).
 */
export async function speedTestUposHost(
  host: string,
  sampleUrl: string,
  fetchFn: typeof fetch = fetch
): Promise<{ host: string; speedKBps: number; ok: boolean; error?: string }> {
  const testUrl = host === "$1" ? sampleUrl : replaceUrlHost(sampleUrl, host);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  const start = performance.now();
  try {
    const resp = await fetchFn(testUrl, {
      headers: { Range: "bytes=0-1572863" }, // 1.5 MB
      signal: ctrl.signal,
    });
    if (!resp.ok && resp.status !== 206) {
      return { host, speedKBps: 0, ok: false, error: `HTTP ${resp.status}` };
    }
    const buf = await resp.arrayBuffer();
    const elapsedSec = Math.max(0.01, (performance.now() - start) / 1000);
    const speedKBps = Math.round(buf.byteLength / 1024 / elapsedSec);
    return { host, speedKBps, ok: buf.byteLength > 0 };
  } catch (err) {
    return { host, speedKBps: 0, ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}
