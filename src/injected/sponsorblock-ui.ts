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
let muteToastShownUuids = new Set<string>();
let muteDismissedUuids = new Set<string>();
let activeMutedSegUuid = "";
let preMuteState = false;
let fullToastShownKey = "";
let currentPillUuid = "";
let fetchInProgressKey = "";
let boundVideoEl: HTMLVideoElement | null = null;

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
  const initBvid = init?.bvid || init?.videoData?.bvid || init?.epInfo?.bvid || "";
  const initMatchesUrl = !bvFromUrl || !initBvid || initBvid === bvFromUrl;

  const bvid = bvFromUrl || (initMatchesUrl ? initBvid : "");
  if (!bvid) return null;

  let aid = initMatchesUrl
    ? Number(init?.aid || init?.videoData?.aid || init?.epInfo?.aid || 0)
    : 0;
  if (!aid && bvid) {
    try {
      aid = bv2av(bvid);
    } catch {
      aid = 0;
    }
  }

  let cid = 0;
  if (initMatchesUrl) {
    const pNum = Number(new URLSearchParams(location.search).get("p") || init?.p || 1);
    const pageCid = init?.videoData?.pages?.find((pg) => pg.page === pNum)?.cid ?? 0;
    cid = Number(
      (runtimeState.latestAid === aid && runtimeState.latestCid > 0
        ? runtimeState.latestCid
        : pageCid || init?.videoData?.cid || init?.epInfo?.cid) || 0
    );
  } else {
    cid =
      runtimeState.latestAid === aid && runtimeState.latestCid > 0
        ? runtimeState.latestCid
        : 0;
  }

  if (cid <= 0) return null;

  const videoEl = document.querySelector<HTMLVideoElement>(".bpx-player-video-wrap video, video");
  const durationSec = Math.round(
    (videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0
      ? videoEl.duration
      : initMatchesUrl
        ? Number(init?.videoData?.duration || init?.epInfo?.duration || 0)
        : 0) || 0
  );
  const title =
    (initMatchesUrl ? init?.videoData?.title || init?.epInfo?.longTitle : "") ||
    runtimeState.latestVideoTitle ||
    document.querySelector<HTMLElement>("h1.video-title, h1")?.textContent?.trim() ||
    document.title.replace(/_哔哩哔哩_bilibili$/, "").trim();

  return { bvid, aid, cid, durationSec, title, isPgc };
}

function restoreMutedIfActive(): void {
  if (!activeMutedSegUuid) return;
  const video = document.querySelector<HTMLVideoElement>(".bpx-player-video-wrap video, video");
  if (video) {
    video.muted = preMuteState;
  }
  activeMutedSegUuid = "";
}

function clearSponsorUi(): void {
  restoreMutedIfActive();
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

function maybeShowFullVideoToast(): void {
  if (!currentLoadedKey || fullToastShownKey === currentLoadedKey) return;
  const s = getSettings();
  if (!s.sb_enabled) return;
  const hasVisibleFull = activeSegments.some(
    (seg) =>
      seg.actionType === "full" &&
      (s.sb_category_actions[seg.category] ?? "manual_skip") !== "ignore"
  );
  if (hasVisibleFull) {
    fullToastShownKey = currentLoadedKey;
    showToast("⚠️ 空降助手：该视频标记为整片恰饭/推广", { durationMs: 4500 });
  }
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

  const visibleItems: Array<{
    seg: SponsorSegment;
    action: string;
    color: string;
    start: number;
    end: number;
  }> = [];
  let skippableSec = 0;

  for (const seg of activeSegments) {
    const action = s.sb_category_actions[seg.category] ?? "manual_skip";
    if (action === "ignore") continue;

    const start = Math.max(0, Math.min(duration, seg.segment[0]));
    const end = Math.max(start, Math.min(duration, seg.segment[1]));
    const color = s.sb_category_colors[seg.category] ?? "#00d400";
    visibleItems.push({ seg, action, color, start, end });

    if (
      seg.actionType !== "full" &&
      seg.actionType !== "poi" &&
      seg.actionType !== "mute" &&
      (action === "auto_skip" || action === "manual_skip")
    ) {
      skippableSec += Math.max(0, end - start);
    }
  }

  const sig = [
    duration.toFixed(1),
    visibleItems.map((it) => `${it.seg.UUID}:${it.action}:${it.color}`).join(","),
    s.sb_show_net_duration ? "1" : "0",
  ].join("|");

  let overlay = bar.querySelector<HTMLDivElement>(".brx-sb-bar-overlay");
  const overlayUpToDate = Boolean(overlay && overlay.isConnected && overlay.dataset.brxSig === sig);

  if (!overlayUpToDate) {
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.className = "brx-sb-bar-overlay";
      bar.appendChild(overlay);
    }
    overlay.dataset.brxSig = sig;
    overlay.innerHTML = "";

    for (const { seg, color, start, end } of visibleItems) {
      const leftPct = (start / duration) * 100;
      const widthPct =
        seg.actionType === "full" && end <= start
          ? 100
          : Math.max(0.4, ((end - start) / duration) * 100);

      const segEl = document.createElement("div");
      segEl.className = `brx-sb-segment ${seg.actionType === "poi" ? "brx-sb-segment-poi" : ""}`;
      segEl.style.left = `${leftPct.toFixed(3)}%`;
      if (seg.actionType !== "poi") {
        segEl.style.width = `${widthPct.toFixed(3)}%`;
      }
      if (seg.actionType === "full") {
        segEl.style.opacity = "0.35";
      }
      segEl.style.background = color;
      segEl.title = `${CATEGORY_LABEL_MAP.get(seg.category) ?? seg.category} (${formatDuration(start)}${seg.actionType === "poi" ? "" : ` - ${formatDuration(end)}`})`;
      overlay.appendChild(segEl);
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
      const nextText = `(${formatDuration(Math.max(0, duration - skippableSec))})`;
      if (badge.textContent !== nextText) {
        badge.textContent = nextText;
        badge.title = `空降助手净时长（可跳过 ${Math.round(skippableSec)} 秒）`;
      }
    }
  } else {
    document.querySelector(".brx-sb-net-duration")?.remove();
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
  if (seg.actionType === "poi") {
    skipBtn.textContent = `跳至精彩 (${formatDuration(seg.segment[0])})`;
  } else if (seg.actionType === "mute") {
    skipBtn.textContent = "静音此段";
  } else {
    skipBtn.textContent = "跳过";
  }

  skipBtn.addEventListener("click", () => {
    if (seg.actionType === "mute") {
      if (!activeMutedSegUuid) preMuteState = video.muted;
      activeMutedSegUuid = seg.UUID;
      video.muted = true;
      pill.remove();
      currentPillUuid = "";
      showToast(`已静音：${label}${aiSuffix}`, {
        actionLabel: "取消静音",
        onAction: () => {
          muteDismissedUuids.add(seg.UUID);
          if (activeMutedSegUuid === seg.UUID) {
            video.muted = preMuteState;
            activeMutedSegUuid = "";
          }
        },
      });
      return;
    }

    const prev = video.currentTime;
    const target = seg.actionType === "poi" ? seg.segment[0] : seg.segment[1];
    skippedUuids.add(seg.UUID);
    video.currentTime = target;
    pill.remove();
    currentPillUuid = "";
    const msg =
      seg.actionType === "poi" ? "已跳至精彩时刻" : `已跳过 ${label}${aiSuffix}`;
    showToast(msg, {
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
  const video = document.querySelector<HTMLVideoElement>(".bpx-player-video-wrap video, video");
  if (!video) return;

  const t = video.currentTime;

  // Restore mute as soon as playback exits [start, end) or SponsorBlock is disabled/ignored
  if (activeMutedSegUuid) {
    const mutedSeg = s.sb_enabled
      ? activeSegments.find((seg) => seg.UUID === activeMutedSegUuid)
      : undefined;
    const mutedAction = mutedSeg ? (s.sb_category_actions[mutedSeg.category] ?? "manual_skip") : "ignore";
    const stillInside =
      mutedSeg &&
      mutedAction !== "ignore" &&
      t >= mutedSeg.segment[0] &&
      t < mutedSeg.segment[1];
    if (!stillInside) {
      video.muted = preMuteState;
      activeMutedSegUuid = "";
    }
  }

  if (!s.sb_enabled || !activeSegments.length || video.paused) return;

  let matchedManual: SponsorSegment | null = null;

  for (const seg of activeSegments) {
    const action = s.sb_category_actions[seg.category] ?? "manual_skip";
    if (action === "ignore") continue;
    const [start, end] = seg.segment;
    const actionType = seg.actionType ?? "skip";

    if (actionType === "full") {
      // Never seek on full-video tags
      continue;
    }

    if (actionType === "poi") {
      if (action === "auto_skip" && !skippedUuids.has(seg.UUID) && t < start - 0.5 && t < 5) {
        skippedUuids.add(seg.UUID);
        const prev = t;
        video.currentTime = start;
        if (s.sb_auto_skip_toast) {
          showToast("已跳至精彩时刻", {
            durationMs: 4200,
            actionLabel: "撤销",
            onAction: () => {
              video.currentTime = prev;
            },
          });
        }
        return;
      }
      if (
        (action === "manual_skip" || action === "highlight") &&
        !skippedUuids.has(seg.UUID) &&
        t < start - 0.5 &&
        t < Math.min(start, 15)
      ) {
        matchedManual = seg;
        break;
      }
      continue;
    }

    if (actionType === "mute") {
      if (t >= start && t < end) {
        if (action === "auto_skip") {
          if (activeMutedSegUuid !== seg.UUID && !muteDismissedUuids.has(seg.UUID)) {
            if (!activeMutedSegUuid) preMuteState = video.muted;
            activeMutedSegUuid = seg.UUID;
            video.muted = true;
            if (!muteToastShownUuids.has(seg.UUID)) {
              muteToastShownUuids.add(seg.UUID);
              const label = CATEGORY_LABEL_MAP.get(seg.category) ?? seg.category;
              const aiTag = seg.source === "ai-local" || seg.UUID.startsWith("ai-local-") ? " [AI]" : "";
              showToast(`已自动静音：${label}${aiTag}`, {
                durationMs: 3600,
                actionLabel: "取消静音",
                onAction: () => {
                  muteDismissedUuids.add(seg.UUID);
                  if (activeMutedSegUuid === seg.UUID) {
                    video.muted = preMuteState;
                    activeMutedSegUuid = "";
                  }
                },
              });
            }
          }
          continue;
        }
        if (
          action === "manual_skip" &&
          activeMutedSegUuid !== seg.UUID &&
          !muteDismissedUuids.has(seg.UUID)
        ) {
          matchedManual = seg;
          break;
        }
      }
      continue;
    }

    // Default "skip"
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
      restoreMutedIfActive();
      currentLoadedKey = key;
      activeSegments = res.data.segments ?? [];
      activeSource = res.data.source ?? "none";
      skippedUuids = new Set();
      muteToastShownUuids = new Set();
      muteDismissedUuids = new Set();
      runtimeState.activeSponsorSegments = activeSegments;
      runtimeState.activeSponsorSource = activeSource;

      renderProgressMarkers();
      maybeShowFullVideoToast();

      if (activeSource === "ai-local" && activeSegments.length > 0 && s.ext_ai_sb_toast) {
        showToast(`AI 字幕识别到 ${activeSegments.length} 个广告/推广片段`);
      }
    }
  } finally {
    if (fetchInProgressKey === key) fetchInProgressKey = "";
  }
}

function ensureVideoListeners(): void {
  const video = document.querySelector<HTMLVideoElement>(".bpx-player-video-wrap video, video");
  if (!video || video === boundVideoEl) return;
  boundVideoEl = video;
  video.addEventListener("timeupdate", () => {
    if (activeSegments.length > 0 || activeMutedSegUuid) {
      handlePlaybackTick();
    }
  });
  video.addEventListener("durationchange", () => {
    if (activeSegments.length > 0) {
      renderProgressMarkers();
    }
  });
}

export function initSponsorBlockUi(): void {
  onSettingsChange(() => {
    renderProgressMarkers();
    maybeShowFullVideoToast();
    void loadSegmentsForCurrentVideo(undefined, false);
  });

  // When /x/player/wbi/v2 arrives with subtitle tracks, retry AI fallback if remote had 0 segments
  onSubtitleTracks(({ tracks }) => {
    const id = getVideoIdentity();
    if (id && `${id.bvid}:${id.cid}` !== currentLoadedKey) {
      void loadSegmentsForCurrentVideo(tracks, false);
    } else if (activeSegments.length === 0 && tracks.length > 0) {
      void loadSegmentsForCurrentVideo(tracks, true);
    }
  });

  window.setInterval(() => {
    ensureVideoListeners();
    const bvFromUrl = location.href.match(BV_REGEX)?.[0] ?? "";
    if (
      currentLoadedKey &&
      ((!location.pathname.startsWith("/video/") && !location.pathname.startsWith("/bangumi/play/")) ||
        (bvFromUrl && !currentLoadedKey.startsWith(`${bvFromUrl}:`)))
    ) {
      currentLoadedKey = "";
      fullToastShownKey = "";
      activeSegments = [];
      activeSource = "none";
      skippedUuids = new Set();
      muteToastShownUuids = new Set();
      muteDismissedUuids = new Set();
      runtimeState.activeSponsorSegments = [];
      runtimeState.activeSponsorSource = "none";
      clearSponsorUi();
    }

    const id = getVideoIdentity();
    if (id && `${id.bvid}:${id.cid}` !== currentLoadedKey) {
      void loadSegmentsForCurrentVideo();
    }
    if (activeSegments.length > 0) {
      renderProgressMarkers();
      handlePlaybackTick();
    } else if (activeMutedSegUuid) {
      handlePlaybackTick();
    }
  }, 500);
}
