/**
 * MAIN-world SponsorBlock UI (Re:BilibiliSponsorBlock 1.28.7 + Feature 5 AI Local SponsorBlock)
 *
 * Implements:
 * - SPA navigation + subtitle-track-aware segment fetching via Background RPC
 * - Progress bar colored segment markers (.bpx-player-progress-schedule)
 * - Net duration display next to player total duration
 * - Per-category actions: auto_skip (with Undo toast), manual_skip (floating pill), highlight (POI), ignore
 * - Vote UI (👍 / 👎) with exact local "ai-local-*" protection toast
 * - PGC guard (sb_disable_pgc) & AI detection toast (ext_ai_sb_toast)
 */

import { SPONSOR_CATEGORIES } from "../shared/constants.js";
import { bv2av, BV_REGEX } from "../shared/bv-av.js";
import type { SponsorSegment, SubtitleTrackRef } from "../shared/messages.js";
import {
  callBg,
  getSettings,
  onSettingsChange,
  showToast,
} from "./bridge-client.js";
import { onSubtitleTracks, runtimeState } from "./runtime-state.js";

const CATEGORY_LABEL_MAP = new Map<string, string>(
  SPONSOR_CATEGORIES.map((c) => [c.key, c.label])
);

let currentLoadedKey = "";
let activeSegments: SponsorSegment[] = [];
let activeSource: "remote" | "ai-local" | "none" = "none";
let skippedUuids = new Set<string>();
let currentPillUuid = "";
let fetchInProgressKey = "";

function getVideoIdentity(): {
  bvid: string;
  aid: number;
  cid: number;
  durationSec: number;
  title: string;
  isPgc: boolean;
} | null {
  const isPgc = location.pathname.startsWith("/bangumi/play/");
  const isVideo = location.pathname.startsWith("/video/");
  if (!isVideo && !isPgc) return null;

  const init = (window as unknown as {
    __INITIAL_STATE__?: {
      bvid?: string;
      aid?: number;
      p?: number;
      videoData?: {
        bvid?: string;
        aid?: number;
        cid?: number;
        duration?: number;
        title?: string;
        pages?: Array<{ page?: number; cid?: number; duration?: number }>;
      };
      epInfo?: { bvid?: string; aid?: number; cid?: number; duration?: number; longTitle?: string };
    };
  }).__INITIAL_STATE__;

  const bvFromUrl = location.href.match(BV_REGEX)?.[0] ?? "";
  const bvid = bvFromUrl || init?.bvid || init?.videoData?.bvid || init?.epInfo?.bvid || "";
  if (!bvid) return null;

  let aid = Number(init?.aid || init?.videoData?.aid || init?.epInfo?.aid || 0);
  if (!aid && bvid) {
    try {
      aid = bv2av(bvid);
    } catch {
      aid = 0;
    }
  }
  const pNum = Number(new URLSearchParams(location.search).get("p") || init?.p || 1);
  const pageCid = init?.videoData?.pages?.find((pg) => pg.page === pNum)?.cid ?? 0;
  const cid = Number(
    (runtimeState.latestAid === aid && runtimeState.latestCid > 0
      ? runtimeState.latestCid
      : pageCid || init?.videoData?.cid || init?.epInfo?.cid) || 0
  );
  const videoEl = document.querySelector<HTMLVideoElement>(".bpx-player-video-wrap video, video");
  const durationSec = Math.round(
    (videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0
      ? videoEl.duration
      : Number(init?.videoData?.duration || init?.epInfo?.duration || 0)) || 0
  );
  const title =
    init?.videoData?.title ||
    init?.epInfo?.longTitle ||
    document.querySelector<HTMLElement>("h1.video-title, h1")?.textContent?.trim() ||
    document.title.replace(/_哔哩哔哩_bilibili$/, "").trim();

  return { bvid, aid, cid, durationSec, title, isPgc };
}

function clearSponsorUi(): void {
  document.querySelector(".brx-sb-bar-overlay")?.remove();
  document.querySelector(".brx-sb-skip-pill")?.remove();
  document.querySelector(".brx-sb-net-duration")?.remove();
  currentPillUuid = "";
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function renderProgressMarkers(): void {
  const s = getSettings();
  if (!s.sb_enabled || !activeSegments.length) {
    document.querySelector(".brx-sb-bar-overlay")?.remove();
    document.querySelector(".brx-sb-net-duration")?.remove();
    return;
  }

  const video = document.querySelector<HTMLVideoElement>(".bpx-player-video-wrap video, video");
  const duration = video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  if (!duration) return;

  const bar =
    document.querySelector<HTMLElement>(".bpx-player-progress-schedule") ||
    document.querySelector<HTMLElement>(".bpx-player-progress-wrap");
  if (!bar) return;

  let overlay = bar.querySelector<HTMLDivElement>(".brx-sb-bar-overlay");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.className = "brx-sb-bar-overlay";
    bar.appendChild(overlay);
  }
  overlay.innerHTML = "";

  let skippableSec = 0;
  for (const seg of activeSegments) {
    const action = s.sb_category_actions[seg.category] ?? "manual_skip";
    if (action === "ignore") continue;

    const start = Math.max(0, Math.min(duration, seg.segment[0]));
    const end = Math.max(start, Math.min(duration, seg.segment[1]));
    const leftPct = (start / duration) * 100;
    const widthPct = Math.max(0.4, ((end - start) / duration) * 100);
    const color = s.sb_category_colors[seg.category] ?? "#00d400";

    const segEl = document.createElement("div");
    segEl.className = `brx-sb-segment ${seg.actionType === "poi" ? "brx-sb-segment-poi" : ""}`;
    segEl.style.left = `${leftPct.toFixed(3)}%`;
    segEl.style.width = `${widthPct.toFixed(3)}%`;
    segEl.style.background = color;
    segEl.title = `${CATEGORY_LABEL_MAP.get(seg.category) ?? seg.category} (${formatDuration(start)} - ${formatDuration(end)})`;
    overlay.appendChild(segEl);

    if (action === "auto_skip" || action === "manual_skip") {
      skippableSec += Math.max(0, end - start);
    }
  }

  // Net Duration indicator
  if (s.sb_show_net_duration && skippableSec >= 1) {
    const durEl = document.querySelector<HTMLElement>(".bpx-player-ctrl-time-duration");
    if (durEl) {
      let badge = durEl.parentElement?.querySelector<HTMLSpanElement>(".brx-sb-net-duration");
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "brx-sb-net-duration";
        durEl.insertAdjacentElement("afterend", badge);
      }
      badge.textContent = `(${formatDuration(Math.max(0, duration - skippableSec))})`;
      badge.title = `空降助手净时长（可跳过 ${Math.round(skippableSec)} 秒）`;
    }
  }
}

function showManualSkipPill(seg: SponsorSegment, video: HTMLVideoElement): void {
  const s = getSettings();
  if (s.sb_hide_skip_btn) return;
  if (currentPillUuid === seg.UUID && document.querySelector(".brx-sb-skip-pill")) return;

  document.querySelector(".brx-sb-skip-pill")?.remove();
  const host =
    video.closest<HTMLElement>(".bpx-player-video-area") || video.parentElement;
  if (!host) return;

  currentPillUuid = seg.UUID;
  const label = CATEGORY_LABEL_MAP.get(seg.category) ?? seg.category;
  const color = s.sb_category_colors[seg.category] ?? "#00d400";
  const aiSuffix = seg.source === "ai-local" || seg.UUID.startsWith("ai-local-") ? " [AI]" : "";

  const pill = document.createElement("div");
  pill.className = "brx-sb-skip-pill";

  const dot = document.createElement("span");
  dot.className = "brx-sb-dot";
  dot.style.background = color;
  pill.appendChild(dot);

  const text = document.createElement("span");
  text.textContent = `${label}${aiSuffix}`;
  pill.appendChild(text);

  const skipBtn = document.createElement("button");
  skipBtn.type = "button";
  skipBtn.className = "brx-sb-btn";
  skipBtn.textContent = seg.actionType === "poi" ? "跳至精彩" : "跳过";
  skipBtn.addEventListener("click", () => {
    const prev = video.currentTime;
    const target = seg.actionType === "poi" ? seg.segment[0] : seg.segment[1];
    skippedUuids.add(seg.UUID);
    video.currentTime = target;
    pill.remove();
    currentPillUuid = "";
    showToast(`已跳过 ${label}${aiSuffix}`, {
      actionLabel: "撤销",
      onAction: () => {
        video.currentTime = prev;
      },
    });
  });
  pill.appendChild(skipBtn);

  if (s.sb_show_vote) {
    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "brx-sb-vote-btn";
    upBtn.textContent = "👍";
    upBtn.title = "赞成该片段";
    upBtn.addEventListener("click", () => void sendVote(seg.UUID, 1));

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "brx-sb-vote-btn";
    downBtn.textContent = "👎";
    downBtn.title = "反对该片段";
    downBtn.addEventListener("click", () => void sendVote(seg.UUID, 0));

    pill.appendChild(upBtn);
    pill.appendChild(downBtn);
  }

  host.appendChild(pill);
}

async function sendVote(uuid: string, vote: 0 | 1): Promise<void> {
  if (uuid.startsWith("ai-local-")) {
    showToast("该片段由本地 AI 字幕识别生成，无需提交远程投票");
    return;
  }
  const res = await callBg<{ ok: boolean; message: string }>({
    type: "SB_VOTE",
    uuid,
    vote,
  });
  showToast(res.data?.message || res.error || "投票已提交");
}

function handlePlaybackTick(): void {
  const s = getSettings();
  if (!s.sb_enabled || !activeSegments.length) return;
  const video = document.querySelector<HTMLVideoElement>(".bpx-player-video-wrap video, video");
  if (!video || video.paused) return;

  const t = video.currentTime;
  let matchedManual: SponsorSegment | null = null;

  for (const seg of activeSegments) {
    const action = s.sb_category_actions[seg.category] ?? "manual_skip";
    if (action === "ignore") continue;
    const [start, end] = seg.segment;
    if (t >= start && t < end - 0.35) {
      if (action === "auto_skip" && !skippedUuids.has(seg.UUID)) {
        skippedUuids.add(seg.UUID);
        const prev = t;
        video.currentTime = end;
        if (s.sb_auto_skip_toast) {
          const label = CATEGORY_LABEL_MAP.get(seg.category) ?? seg.category;
          const aiTag = seg.source === "ai-local" || seg.UUID.startsWith("ai-local-") ? " [AI]" : "";
          showToast(`已自动跳过：${label}${aiTag}`, {
            durationMs: 4200,
            actionLabel: "撤销",
            onAction: () => {
              video.currentTime = prev;
            },
          });
        }
        return;
      }
      if (action === "manual_skip" || action === "highlight") {
        matchedManual = seg;
        break;
      }
    }
  }

  if (matchedManual) {
    showManualSkipPill(matchedManual, video);
  } else if (currentPillUuid) {
    document.querySelector(".brx-sb-skip-pill")?.remove();
    currentPillUuid = "";
  }
}

async function loadSegmentsForCurrentVideo(
  explicitTracks?: SubtitleTrackRef[],
  forceRefetch = false
): Promise<void> {
  const s = getSettings();
  if (!s.sb_enabled) {
    activeSegments = [];
    activeSource = "none";
    runtimeState.activeSponsorSegments = [];
    runtimeState.activeSponsorSource = "none";
    clearSponsorUi();
    return;
  }

  const id = getVideoIdentity();
  if (!id) return;
  if (id.isPgc && s.sb_disable_pgc) {
    activeSegments = [];
    clearSponsorUi();
    return;
  }

  const key = `${id.bvid}:${id.cid}`;
  if (!forceRefetch && (key === currentLoadedKey || key === fetchInProgressKey)) return;

  fetchInProgressKey = key;
  const tracks =
    explicitTracks ??
    runtimeState.subtitleTracksByKey.get(`${id.aid}:${id.cid}`) ??
    runtimeState.latestSubtitleTracks;

  try {
    const res = await callBg<{
      segments: SponsorSegment[];
      source: "remote" | "ai-local" | "none";
    }>(
      {
        type: "SB_FETCH_SEGMENTS",
        bvid: id.bvid,
        aid: id.aid,
        cid: id.cid,
        durationSec: id.durationSec,
        videoTitle: id.title,
        isPgc: id.isPgc,
        subtitleTracks: tracks,
      },
      60_000
    );

    if (res.ok && res.data) {
      currentLoadedKey = key;
      activeSegments = res.data.segments ?? [];
      activeSource = res.data.source ?? "none";
      skippedUuids = new Set();
      runtimeState.activeSponsorSegments = activeSegments;
      runtimeState.activeSponsorSource = activeSource;

      renderProgressMarkers();

      if (activeSource === "ai-local" && activeSegments.length > 0 && s.ext_ai_sb_toast) {
        showToast(`AI 字幕识别到 ${activeSegments.length} 个广告/推广片段`);
      }
    }
  } finally {
    if (fetchInProgressKey === key) fetchInProgressKey = "";
  }
}

export function initSponsorBlockUi(): void {
  onSettingsChange(() => {
    renderProgressMarkers();
    void loadSegmentsForCurrentVideo(undefined, false);
  });

  // When /x/player/wbi/v2 arrives with subtitle tracks, retry AI fallback if remote had 0 segments
  onSubtitleTracks(({ tracks }) => {
    if (activeSegments.length === 0 && tracks.length > 0) {
      void loadSegmentsForCurrentVideo(tracks, true);
    }
  });

  window.setInterval(() => {
    const id = getVideoIdentity();
    if (id && `${id.bvid}:${id.cid}` !== currentLoadedKey) {
      void loadSegmentsForCurrentVideo();
    }
    if (activeSegments.length > 0) {
      renderProgressMarkers();
      handlePlaybackTick();
    }
  }, 500);
}
