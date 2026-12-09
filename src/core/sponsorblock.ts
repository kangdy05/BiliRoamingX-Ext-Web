/**
 * Re:BilibiliSponsorBlock (1.28.7) Client + AI Local SponsorBlock Integration:
 * - Primary (bsb.prts.cc) + Backup (bsb.mugendaimewtype.com) automatic failover
 * - /api/status/uptime server health check
 * - Privacy-preserving SHA-256 hash prefix lookup with direct fallback
 * - Seamless 3-mode AI fallback ("off" | "fallback" | "always")
 * - Local "ai-local-*" segment vote protection
 */

import type { SponsorSegment, SubtitleTrackRef } from "../shared/messages.js";
import type { RoamingSettings } from "../shared/settings.js";
import { resolveActiveAiConfig } from "./ai-client.js";
import { detectSponsorSegmentsWithAi, LOCAL_UUID_PREFIX } from "./ai-sponsorblock.js";

const FETCH_TIMEOUT_MS = 6000;

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

function trimTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export async function checkSponsorServerStatus(
  serverUrl: string,
  fetchFn: typeof fetch = fetch
): Promise<{ ok: boolean; latencyMs: number; status: number; detail?: string }> {
  const base = trimTrailingSlash(serverUrl);
  if (!base) return { ok: false, latencyMs: 0, status: 0, detail: "地址为空" };
  const start = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const resp = await fetchFn(`${base}/api/status/uptime`, { signal: ctrl.signal });
    const latencyMs = Math.round(performance.now() - start);
    if (resp.ok) {
      return { ok: true, latencyMs, status: resp.status };
    }
    return { ok: false, latencyMs, status: resp.status, detail: `HTTP ${resp.status}` };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - start),
      status: 0,
      detail: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function querySingleServer(
  serverBase: string,
  bvid: string,
  cid: number,
  categories: string[],
  fetchFn: typeof fetch
): Promise<SponsorSegment[] | null> {
  const base = trimTrailingSlash(serverBase);
  if (!base || !bvid) return null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const hash = await sha256Hex(bvid);
    const prefix = hash.slice(0, 4);
    const qs = new URLSearchParams();
    qs.set("categories", JSON.stringify(categories));
    qs.set("actionTypes", JSON.stringify(["skip", "mute", "full", "poi"]));
    if (cid > 0) qs.set("cid", String(cid));

    const resp = await fetchFn(`${base}/api/skipSegments/${prefix}?${qs.toString()}`, {
      signal: ctrl.signal,
    });
    if (resp.status === 404) return [];
    if (!resp.ok) return null;

    const data = (await resp.json()) as Array<{
      videoID?: string;
      cid?: string | number;
      segments?: SponsorSegment[];
    }>;
    if (!Array.isArray(data)) return [];

    const matched = data.find(
      (entry) =>
        entry.videoID === bvid &&
        (!cid || !entry.cid || Number(entry.cid) === cid)
    );
    if (!matched || !Array.isArray(matched.segments)) return [];
    return matched.segments.map((seg) => ({ ...seg, source: "remote" as const }));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function getActiveRemoteCategories(settings: RoamingSettings): string[] {
  return Object.entries(settings.sb_category_actions)
    .filter(([, action]) => action !== "ignore")
    .map(([key]) => key);
}

export async function fetchSponsorSegments(params: {
  settings: RoamingSettings;
  bvid: string;
  aid: number;
  cid: number;
  durationSec: number;
  videoTitle?: string;
  isPgc?: boolean;
  subtitleTracks?: SubtitleTrackRef[];
  skipCache?: boolean;
  fetchFn?: typeof fetch;
}): Promise<{ segments: SponsorSegment[]; source: "remote" | "ai-local" | "none" }> {
  const { settings, bvid, aid, cid, durationSec, videoTitle = "", isPgc = false } = params;
  const fetchFn = params.fetchFn ?? fetch;

  if (!settings.sb_enabled) return { segments: [], source: "none" };
  if (isPgc && settings.sb_disable_pgc) return { segments: [], source: "none" };

  const activeCategories = getActiveRemoteCategories(settings);
  if (!activeCategories.length) return { segments: [], source: "none" };

  const runAi = async (): Promise<SponsorSegment[]> => {
    const aiCfg = resolveActiveAiConfig(settings.ai_provider_configs);
    const segs = await detectSponsorSegmentsWithAi({
      config: aiCfg,
      aid,
      cid,
      durationSec,
      videoTitle,
      categoriesCsv: settings.ext_ai_sb_categories,
      minSegSec: settings.sb_min_segment_duration,
      subtitleTracks: params.subtitleTracks,
      skipCache: params.skipCache,
      fetchFn,
    });
    const activeSet = new Set(activeCategories);
    return segs.filter((s) => activeSet.has(s.category));
  };

  // Mode 1: Always local AI (skip remote servers completely)
  if (settings.ext_ai_sb_mode === "always") {
    const aiSegs = await runAi();
    return { segments: aiSegs, source: aiSegs.length ? "ai-local" : "none" };
  }

  // Try primary Re:BSB server, then backup server on network failure/5xx
  const servers = [settings.sb_server, settings.sb_backup_server].filter(
    (s, idx, arr) => Boolean(s?.trim()) && arr.indexOf(s) === idx
  );

  let remoteSegs: SponsorSegment[] = [];
  for (const srv of servers) {
    const res = await querySingleServer(srv, bvid, cid, activeCategories, fetchFn);
    if (res !== null) {
      remoteSegs = res.filter(
        (s) =>
          s.actionType === "poi" ||
          s.segment[1] - s.segment[0] >= settings.sb_min_segment_duration
      );
      break;
    }
  }

  if (remoteSegs.length > 0) {
    return { segments: remoteSegs, source: "remote" };
  }

  // Mode 2: Automatic AI fallback when remote server returns empty or fails
  if (settings.ext_ai_sb_mode === "fallback") {
    const aiSegs = await runAi();
    if (aiSegs.length > 0) {
      return { segments: aiSegs, source: "ai-local" };
    }
  }

  return { segments: [], source: "none" };
}

export async function voteSponsorSegment(params: {
  settings: RoamingSettings;
  uuid: string;
  vote: 0 | 1 | 20;
  category?: string;
  userId: string;
  fetchFn?: typeof fetch;
}): Promise<{ ok: boolean; blockedLocal?: boolean; message: string }> {
  if (params.uuid.startsWith(LOCAL_UUID_PREFIX)) {
    return {
      ok: false,
      blockedLocal: true,
      message: "该片段由本地 AI 字幕识别生成，无需提交远程投票",
    };
  }
  const fetchFn = params.fetchFn ?? fetch;
  const base = trimTrailingSlash(params.settings.sb_server);
  const qs = new URLSearchParams({
    UUID: params.uuid,
    userID: params.userId,
    type: String(params.vote),
  });
  if (params.category) qs.set("category", params.category);
  try {
    const resp = await fetchFn(`${base}/api/voteOnSponsorTime?${qs.toString()}`, {
      method: "POST",
    });
    if (resp.ok) return { ok: true, message: "投票已提交" };
    return { ok: false, message: `投票失败 (HTTP ${resp.status})` };
  } catch (err) {
    return { ok: false, message: `投票异常: ${err instanceof Error ? err.message : String(err)}` };
  }
}
