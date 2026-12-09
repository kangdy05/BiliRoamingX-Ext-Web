/**
 * MAIN-world Player Enhancement, Subtitle Import/Save & Desktop External Downloader (2A)
 *
 * Implements:
 * - Default / remembered / custom playback speed list + Spacebar long-press speed override
 * - Quality & Hi-Res preference sync
 * - Auto-like on play, disable auto next play
 * - AV number badge display (enable_av)
 * - Time airborne timestamp jump chips (time_airborne)
 * - Local subtitle import (ASS / SRT / VTT / BCC) with live overlay + save current subtitle (SRT / BCC)
 * - Feature 2 (2A): External Video Downloader toolbar button + confirmation modal / direct launch
 *   supporting Custom URI protocol template, Copy URL / CLI command (BBDown/yt-dlp), and Aria2/Motrix JSON-RPC
 */

import { renderDownloadTemplate } from "../core/downloader.js";
import { cleanBiliUrlSync } from "../core/share-purify.js";
import { assToBcc, bccToSrt, vttOrSrtToBcc } from "../core/translators.js";
import { bv2av, BV_REGEX } from "../shared/bv-av.js";
import type { SubtitleCue } from "../shared/messages.js";
import {
  callBg,
  getSettings,
  onSettingsChange,
  showToast,
} from "./bridge-client.js";
import {
  onImportedSubtitle,
  runtimeState,
  setImportedSubtitle,
} from "./runtime-state.js";

let lastVideoKey = "";
let autoLikedKey = "";
let activeVideoEl: HTMLVideoElement | null = null;
let importedOverlayEl: HTMLDivElement | null = null;
let longPressActive = false;
let preLongPressRate = 1;
let longPressTimer: number | null = null;

function getCurrentVideoMeta(): {
  bvid: string;
  aid: number;
  title: string;
  cleanUrl: string;
} {
  const bvMatch = location.href.match(BV_REGEX);
  const bvid = bvMatch ? bvMatch[0] : "";
  let aid = 0;
  if (bvid) {
    try {
      aid = bv2av(bvid);
    } catch {
      aid = 0;
    }
  }
  const title =
    runtimeState.latestVideoTitle ||
    document.querySelector<HTMLElement>("h1.video-title, .video-title, h1")?.textContent?.trim() ||
    document.title.replace(/_哔哩哔哩_bilibili$/, "").trim();
  const cleanUrl = cleanBiliUrlSync(location.href, getSettings().enable_av);
  return { bvid, aid, title, cleanUrl };
}

function copyTextSafe(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  return ok;
}

function triggerUriProtocol(uri: string): void {
  const a = document.createElement("a");
  a.href = uri;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => a.remove(), 300);
}

// =========================================================================
// Feature 2 (2A): External Video Downloader
// =========================================================================
async function executeExternalDownload(
  mode: "uri" | "copy_cmd" | "copy_url" | "aria2"
): Promise<void> {
  const s = getSettings();
  const meta = getCurrentVideoMeta();
  const vars = { url: meta.cleanUrl, bvid: meta.bvid, title: meta.title };

  if (mode === "uri") {
    const uri = renderDownloadTemplate(
      s.external_downloader_uri_template || "motrix://new-task?url={encodedUrl}",
      vars
    );
    triggerUriProtocol(uri);
    showToast(`已尝试通过协议唤起外部下载器：${uri.slice(0, 48)}…`);
    return;
  }

  if (mode === "copy_cmd") {
    const cmd = renderDownloadTemplate(
      s.external_downloader_cmd_template || 'BBDown "{url}"',
      vars
    );
    await copyTextSafe(cmd);
    showToast(`已复制下载命令：${cmd.slice(0, 60)}`);
    return;
  }

  if (mode === "copy_url") {
    await copyTextSafe(meta.cleanUrl);
    showToast(`已复制视频链接：${meta.cleanUrl}`);
    return;
  }

  if (mode === "aria2") {
    const targetUrl = runtimeState.latestPlayableStreamUrl || meta.cleanUrl;
    const safeName = `${(meta.title || meta.bvid || "bilibili_video").replace(/[\\/:*?"<>|]/g, "_")}.m4s`;
    showToast("正在推送下载任务到 Aria2 / Motrix RPC…", { durationMs: 2200 });
    const res = await callBg<{ ok: boolean; message: string }>({
      type: "EXTERNAL_DOWNLOAD_ARIA2",
      url: targetUrl,
      filename: runtimeState.latestPlayableStreamUrl ? safeName : undefined,
      referer: "https://www.bilibili.com/",
    });
    showToast(res.data?.message || res.error || "Aria2 推送完成", { durationMs: 4200 });
  }
}

function openExternalDownloaderModal(): void {
  document.getElementById("brx-dl-modal")?.remove();
  const s = getSettings();
  const meta = getCurrentVideoMeta();
  const vars = { url: meta.cleanUrl, bvid: meta.bvid, title: meta.title };
  const previewUri = renderDownloadTemplate(s.external_downloader_uri_template, vars);
  const previewCmd = renderDownloadTemplate(s.external_downloader_cmd_template, vars);

  const backdrop = document.createElement("div");
  backdrop.id = "brx-dl-modal";
  backdrop.className = "brx-modal-backdrop";

  const modal = document.createElement("div");
  modal.className = "brx-modal";
  modal.innerHTML = `
    <h3>
      <span>外部视频下载器（漫游X）</span>
      <button type="button" class="brx-modal-close" aria-label="关闭">×</button>
    </h3>
    <div class="brx-modal-meta">
      <div><strong>标题：</strong>${escapeHtml(meta.title || "当前视频")}</div>
      <div><strong>链接：</strong>${escapeHtml(meta.cleanUrl)}</div>
      <div><strong>命令预览：</strong><code>${escapeHtml(previewCmd)}</code></div>
      <div><strong>协议预览：</strong><code>${escapeHtml(previewUri)}</code></div>
    </div>
    <div class="brx-modal-actions">
      <button type="button" class="brx-btn-secondary" data-act="copy_url">复制纯净链接</button>
      <button type="button" class="brx-btn-secondary" data-act="copy_cmd">复制下载命令</button>
      <button type="button" class="brx-btn-secondary" data-act="aria2">推送 Aria2 / Motrix</button>
      <button type="button" class="brx-btn-primary" data-act="uri">协议唤起下载器</button>
    </div>
  `;

  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);

  const close = () => backdrop.remove();
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  modal.querySelector(".brx-modal-close")?.addEventListener("click", close);
  modal.querySelectorAll<HTMLButtonElement>("[data-act]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const act = btn.dataset.act as "uri" | "copy_cmd" | "copy_url" | "aria2";
      close();
      void executeExternalDownload(act);
    });
  });
}

function onExternalDownloaderClick(): void {
  const s = getSettings();
  if (s.external_downloader_direct) {
    void executeExternalDownload(s.external_downloader_mode);
  } else {
    openExternalDownloaderModal();
  }
}

// =========================================================================
// Subtitle Import (ASS/SRT/VTT/BCC) & Save (SRT/BCC)
// =========================================================================
function triggerFileDownload(filename: string, content: string, mime = "text/plain;charset=utf-8"): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 500);
}

function openSubtitleModal(): void {
  document.getElementById("brx-sub-modal")?.remove();
  const meta = getCurrentVideoMeta();
  const currentCues = runtimeState.importedSubtitleBcc ?? runtimeState.latestSubtitleBcc;

  const backdrop = document.createElement("div");
  backdrop.id = "brx-sub-modal";
  backdrop.className = "brx-modal-backdrop";

  const modal = document.createElement("div");
  modal.className = "brx-modal";
  modal.innerHTML = `
    <h3>
      <span>字幕导入 / 保存（漫游X）</span>
      <button type="button" class="brx-modal-close" aria-label="关闭">×</button>
    </h3>
    <div class="brx-modal-meta">
      <div>支持导入本地 <code>.ass</code> / <code>.srt</code> / <code>.vtt</code> / <code>.bcc</code>(.json) 字幕文件，立即叠加显示在播放器中。</div>
      <div style="margin-top:6px;">当前可导出字幕条数：<strong>${currentCues?.length ?? 0}</strong></div>
    </div>
    <input type="file" id="brx-sub-file-input" accept=".ass,.srt,.vtt,.bcc,.json" style="width:100%;margin-bottom:8px;" />
    <div class="brx-modal-actions">
      <button type="button" class="brx-btn-secondary" data-sub="clear">清除导入字幕</button>
      <button type="button" class="brx-btn-secondary" data-sub="save_bcc">保存 BCC</button>
      <button type="button" class="brx-btn-primary" data-sub="save_srt">保存 SRT</button>
    </div>
  `;

  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);

  const close = () => backdrop.remove();
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  modal.querySelector(".brx-modal-close")?.addEventListener("click", close);

  const fileInput = modal.querySelector<HTMLInputElement>("#brx-sub-file-input");
  fileInput?.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const text = await file.text();
    const ext = file.name.toLowerCase();
    let cues: SubtitleCue[] = [];
    try {
      if (ext.endsWith(".ass")) {
        cues = assToBcc(text).body;
      } else if (ext.endsWith(".srt") || ext.endsWith(".vtt")) {
        cues = vttOrSrtToBcc(text).body;
      } else {
        const parsed = JSON.parse(text) as { body?: SubtitleCue[] } | SubtitleCue[];
        cues = Array.isArray(parsed) ? parsed : parsed.body ?? [];
      }
      if (!cues.length) {
        showToast("未能从文件中解析出有效字幕条目");
        return;
      }
      setImportedSubtitle(cues);
      showToast(`已导入本地字幕：${file.name}（${cues.length} 条）`);
      close();
    } catch {
      showToast("字幕文件解析失败，请检查编码与格式");
    }
  });

  modal.querySelector('[data-sub="clear"]')?.addEventListener("click", () => {
    setImportedSubtitle(null);
    showToast("已清除本地导入字幕");
    close();
  });

  modal.querySelector('[data-sub="save_srt"]')?.addEventListener("click", () => {
    const cues = runtimeState.importedSubtitleBcc ?? runtimeState.latestSubtitleBcc;
    if (!cues?.length) {
      showToast("当前视频尚未加载字幕，请先在播放器内开启一条字幕");
      return;
    }
    const baseName = (meta.title || meta.bvid || "subtitle").replace(/[\\/:*?"<>|]/g, "_");
    triggerFileDownload(`${baseName}.srt`, bccToSrt(cues));
    showToast(`已导出 SRT 字幕（${cues.length} 条）`);
    close();
  });

  modal.querySelector('[data-sub="save_bcc"]')?.addEventListener("click", () => {
    const cues = runtimeState.importedSubtitleBcc ?? runtimeState.latestSubtitleBcc;
    if (!cues?.length) {
      showToast("当前视频尚未加载字幕，请先在播放器内开启一条字幕");
      return;
    }
    const baseName = (meta.title || meta.bvid || "subtitle").replace(/[\\/:*?"<>|]/g, "_");
    triggerFileDownload(`${baseName}.bcc.json`, JSON.stringify({ body: cues }, null, 2), "application/json");
    showToast(`已导出 BCC 字幕（${cues.length} 条）`);
    close();
  });
}

function updateImportedSubtitleOverlay(video: HTMLVideoElement): void {
  const cues = runtimeState.importedSubtitleBcc;
  if (!cues?.length) {
    importedOverlayEl?.remove();
    importedOverlayEl = null;
    return;
  }
  const container =
    video.closest<HTMLElement>(".bpx-player-video-area") || video.parentElement;
  if (!container) return;

  if (!importedOverlayEl || !importedOverlayEl.isConnected) {
    importedOverlayEl = document.createElement("div");
    importedOverlayEl.className = "brx-custom-sub-overlay";
    container.appendChild(importedOverlayEl);
  }

  const t = video.currentTime;
  const active = cues.filter((c) => t >= c.from && t <= c.to);
  if (active.length) {
    importedOverlayEl.textContent = active.map((c) => c.content).join("\n");
    importedOverlayEl.style.display = "block";
  } else {
    importedOverlayEl.style.display = "none";
  }
}

// =========================================================================
// Toolbar Injection (External Downloader + Subtitle Import/Save + AV Badge)
// =========================================================================
function injectVideoToolbarWidgets(): void {
  if (!location.pathname.startsWith("/video/") && !location.pathname.startsWith("/bangumi/play/")) {
    return;
  }
  const s = getSettings();
  const toolbar =
    document.querySelector(".video-toolbar-left") ||
    document.querySelector(".toolbar-left") ||
    document.querySelector(".media-tool-bar");

  if (toolbar) {
    // External Downloader button
    const existingDl = document.getElementById("brx-ext-dl-btn");
    if (s.external_downloader && !existingDl) {
      const btn = document.createElement("button");
      btn.id = "brx-ext-dl-btn";
      btn.type = "button";
      btn.className = "brx-toolbar-btn";
      btn.title = "使用外部视频下载器下载当前视频（漫游X）";
      btn.textContent = "⬇ 外部下载";
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        onExternalDownloaderClick();
      });
      toolbar.appendChild(btn);
    } else if (!s.external_downloader && existingDl) {
      existingDl.remove();
    }

    // Subtitle Import / Save button
    const existingSub = document.getElementById("brx-sub-io-btn");
    if (s.subtitle_import_save && !existingSub) {
      const btn = document.createElement("button");
      btn.id = "brx-sub-io-btn";
      btn.type = "button";
      btn.className = "brx-toolbar-btn";
      btn.title = "导入本地字幕 (ASS/SRT/VTT/BCC) 或保存当前字幕";
      btn.textContent = "字幕导入/保存";
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openSubtitleModal();
      });
      toolbar.appendChild(btn);
    } else if (!s.subtitle_import_save && existingSub) {
      existingSub.remove();
    }
  }

  // AV Number Badge (enable_av)
  const existingAv = document.getElementById("brx-av-badge");
  const meta = getCurrentVideoMeta();
  if (s.enable_av && meta.aid > 0) {
    const infoBar = document.querySelector(".video-info-detail-list, .video-data");
    if (infoBar) {
      const badge = existingAv || document.createElement("span");
      badge.id = "brx-av-badge";
      badge.className = "brx-av-badge";
      badge.textContent = `av${meta.aid}`;
      badge.title = "点击复制 AV 号";
      if (!existingAv) {
        badge.addEventListener("click", () => {
          void copyTextSafe(`av${meta.aid}`);
          showToast(`已复制 av${meta.aid}`);
        });
        infoBar.appendChild(badge);
      }
    }
  } else if (!s.enable_av && existingAv) {
    existingAv.remove();
  }
}

// =========================================================================
// Playback Speed, Custom Speed Menu, Long-Press, Auto-Like, Disable Auto Next
// =========================================================================
function applyCustomSpeedMenu(): void {
  const s = getSettings();
  if (!s.playback_speed_override.trim()) return;
  const menu = document.querySelector(".bpx-player-ctrl-playbackrate-menu");
  if (!menu || (menu as HTMLElement).dataset.brxSpeedDone === s.playback_speed_override) return;

  const speeds = s.playback_speed_override
    .split(/[\s,]+/)
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n) && n >= 0.1 && n <= 16);
  if (!speeds.length) return;

  const existingRates = new Set(
    Array.from(menu.querySelectorAll<HTMLElement>("[data-value]")).map((el) =>
      Number(el.dataset.value)
    )
  );

  for (const sp of speeds) {
    if (existingRates.has(sp)) continue;
    const li = document.createElement("li");
    li.className = "bpx-player-ctrl-playbackrate-menu-item";
    li.dataset.value = String(sp);
    li.textContent = `${sp}x`;
    li.addEventListener("click", () => {
      const v = document.querySelector<HTMLVideoElement>("video");
      if (v) {
        v.playbackRate = sp;
        showToast(`倍速已切换为 ${sp}x`, { durationMs: 1500 });
      }
    });
    menu.prepend(li);
  }
  (menu as HTMLElement).dataset.brxSpeedDone = s.playback_speed_override;
}

function bindVideoElement(video: HTMLVideoElement): void {
  if (activeVideoEl === video) return;
  activeVideoEl = video;

  const applyInitialSpeed = () => {
    const s = getSettings();
    const targetSpeed = s.remember_playback_speed
      ? s.selected_playback_speed
      : s.default_playback_speed;
    if (targetSpeed > 0 && Math.abs(video.playbackRate - targetSpeed) > 0.01) {
      video.playbackRate = targetSpeed;
    }
  };

  video.addEventListener("loadedmetadata", applyInitialSpeed);
  video.addEventListener("playing", () => {
    applyInitialSpeed();
    const s = getSettings();
    const key = location.pathname;
    if (s.auto_like && autoLikedKey !== key) {
      autoLikedKey = key;
      const likeBtn = document.querySelector<HTMLElement>(
        ".video-like:not(.on), .toolbar-left-item-wrap .video-like:not(.on)"
      );
      if (likeBtn) {
        likeBtn.click();
        showToast("漫游X 已自动点赞", { durationMs: 1800 });
      }
    }
  });

  video.addEventListener("ratechange", () => {
    if (longPressActive) return;
    const s = getSettings();
    if (s.remember_playback_speed && video.playbackRate > 0) {
      if (Math.abs(s.selected_playback_speed - video.playbackRate) > 0.01) {
        void callBg({
          type: "SAVE_SETTINGS",
          patch: { selected_playback_speed: video.playbackRate },
        });
      }
    }
  });

  video.addEventListener("timeupdate", () => {
    updateImportedSubtitleOverlay(video);
  });

  video.addEventListener("ended", () => {
    const s = getSettings();
    if (s.disable_auto_next_play) {
      // Cancel Bilibili's auto-play countdown if present
      const cancelBtn = document.querySelector<HTMLElement>(
        ".bpx-player-ending-related-item-cancel, .next-play .switch-button.on"
      );
      if (cancelBtn) cancelBtn.click();
    }
  });

  applyInitialSpeed();
}

function bindLongPressControls(): void {
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.code !== "Space" || e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const s = getSettings();
      if (s.disable_player_long_press) {
        return;
      }
      if (s.long_press_playback_speed > 0 && activeVideoEl) {
        longPressTimer = window.setTimeout(() => {
          if (!activeVideoEl) return;
          longPressActive = true;
          preLongPressRate = activeVideoEl.playbackRate;
          activeVideoEl.playbackRate = s.long_press_playback_speed;
          showToast(`长按倍速 ${s.long_press_playback_speed}x`, { durationMs: 1200 });
        }, 320);
      }
    },
    true
  );

  document.addEventListener(
    "keyup",
    (e) => {
      if (e.code !== "Space") return;
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      if (longPressActive && activeVideoEl) {
        activeVideoEl.playbackRate = preLongPressRate || 1;
        longPressActive = false;
      }
    },
    true
  );
}

// =========================================================================
// Time Airborne (clickable timestamp jumps in description & comments)
// =========================================================================
function bindTimeAirborne(): void {
  const s = getSettings();
  if (!s.time_airborne) return;
  const targets = document.querySelectorAll<HTMLElement>(
    ".desc-info-text, .reply-content"
  );
  const tsRegex = /\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/;

  for (const el of targets) {
    if (el.dataset.brxAirborneDone) continue;
    el.dataset.brxAirborneDone = "1";
    const text = el.textContent ?? "";
    const m = text.match(tsRegex);
    if (!m) continue;
    const sec = m[3]
      ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
      : Number(m[1]) * 60 + Number(m[2]);
    if (!Number.isFinite(sec) || sec <= 0) continue;

    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "brx-airborne-chip";
    chip.textContent = `✈ 空降 ${m[0]}`;
    chip.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const v = document.querySelector<HTMLVideoElement>("video");
      if (v) {
        v.currentTime = sec;
        void v.play().catch(() => {});
        showToast(`已空降至 ${m[0]}`);
      }
    });
    el.appendChild(chip);
  }
}

function syncBiliPlayerProfilePrefs(): void {
  const s = getSettings();
  if (!s.disable_auto_next_play && s.full_screen_quality === "0" && !s.prefer_hires) return;
  try {
    const raw = localStorage.getItem("bpx_player_profile");
    if (!raw) return;
    const prof = JSON.parse(raw) as Record<string, unknown>;
    let changed = false;
    if (s.disable_auto_next_play && prof.media && typeof prof.media === "object") {
      const m = prof.media as Record<string, unknown>;
      if (m.handOff !== 0) {
        m.handOff = 0;
        changed = true;
      }
    }
    if (s.full_screen_quality !== "0" && prof.media && typeof prof.media === "object") {
      const m = prof.media as Record<string, unknown>;
      const qn = Number(s.full_screen_quality);
      if (qn > 0 && m.quality !== qn) {
        m.quality = qn;
        changed = true;
      }
    }
    if (changed) {
      localStorage.setItem("bpx_player_profile", JSON.stringify(prof));
    }
  } catch {
    // ignore
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function initPlayerHook(): void {
  bindLongPressControls();
  syncBiliPlayerProfilePrefs();

  onSettingsChange(() => {
    syncBiliPlayerProfilePrefs();
    injectVideoToolbarWidgets();
    applyCustomSpeedMenu();
  });

  onImportedSubtitle(() => {
    if (activeVideoEl) updateImportedSubtitleOverlay(activeVideoEl);
  });

  const tick = () => {
    const key = `${location.pathname}${location.search}`;
    if (key !== lastVideoKey) {
      lastVideoKey = key;
      runtimeState.latestPlayableStreamUrl = "";
      runtimeState.latestSubtitleBcc = null;
    }

    const v = document.querySelector<HTMLVideoElement>(".bpx-player-video-wrap video, video");
    if (v) bindVideoElement(v);
    injectVideoToolbarWidgets();
    applyCustomSpeedMenu();
    bindTimeAirborne();
  };

  window.setInterval(tick, 1200);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", tick, { once: true });
  } else {
    tick();
  }
}
