/**
 * MAIN-world DOM & CSS Purifier
 * Implements all Web-applicable UI/DOM settings across BiliRoamingX 1.28.7:
 * - Custom theme color
 * - Custom subtitle appearance (font size, bold, remove bg, fill/stroke color & width, vertical offset)
 * - No colorful danmaku
 * - Home, Popular, Dynamic, Live, Video Detail, Space (incl. 1.28.7 spaceGame) element hiding
 * - Block follow buttons (comment / dynamic)
 * - Comment / Dynamic text fold max lines (with click-to-expand)
 * - Free comment copy enhancement
 * - Teenagers mode dialog auto-suppression
 * - Comment gender tag decoration
 * - Comment image one-click save helper
 * - Live double-click suppression & dynamic prefer video tab
 */

import type { RoamingSettings } from "../shared/settings.js";
import { getSettings, onSettingsChange, showToast } from "./bridge-client.js";
import { runtimeState } from "./runtime-state.js";

const STYLE_ELEMENT_ID = "brx-dynamic-css";
let dynamicVideoTabSwitched = false;
let liveDblClickBound = false;

function normalizeCssColor(input: string, fallback: string): string {
  const raw = (input || "").trim();
  if (!raw) return fallback;
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
  // Support Android AARRGGBB (8 hex digits) from mother backups
  const m8 = raw.match(/^#?([0-9a-fA-F]{2})([0-9a-fA-F]{6})$/);
  if (m8) {
    const a = parseInt(m8[1], 16) / 255;
    const hex = m8[2];
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`;
  }
  return fallback;
}

function buildDynamicCss(s: RoamingSettings): string {
  const rules: string[] = [];

  // 1. Custom Theme Color
  if (s.custom_theme && s.biliroaming_custom_color) {
    const c = normalizeCssColor(s.biliroaming_custom_color, "#fb7299");
    rules.push(`
      :root {
        --brand_pink: ${c} !important;
        --Pi5: ${c} !important;
        --bpx-primary-color: ${c} !important;
      }
      .brx-nav-btn { border-color: ${c} !important; color: ${c} !important; }
      .brx-nav-btn:hover { background: ${c} !important; color: #fff !important; }
    `);
  }

  // 2. Custom Subtitle Style
  if (s.custom_subtitle) {
    const fg = normalizeCssColor(s.subtitle_font_color2, "#ffffff");
    const stroke = normalizeCssColor(s.subtitle_stroke_color, "#000000");
    const sw = Math.max(0, Math.min(12, Number(s.subtitle_stroke_width) || 0));
    const shadow =
      sw > 0
        ? `0 0 ${sw}px ${stroke}, 0 0 ${Math.max(1, Math.round(sw * 0.7))}px ${stroke}, ${Math.min(2, sw * 0.5)}px ${Math.min(2, sw * 0.5)}px ${sw}px ${stroke}`
        : "none";
    const fontSize = s.subtitle_font_size > 0 ? `font-size: ${s.subtitle_font_size}px !important;` : "";
    const fontWeight = s.subtitle_bold ? "font-weight: 700 !important;" : "font-weight: 400 !important;";
    const bg = s.subtitle_remove_bg ? "background: transparent !important;" : "";
    const offset =
      s.subtitle_offset !== 0
        ? `transform: translateY(${-s.subtitle_offset}px) !important;`
        : "";

    rules.push(`
      .bpx-player-subtitle-panel-text,
      .bili-subtitle-x-subtitle-panel-text,
      .brx-custom-sub-overlay {
        color: ${fg} !important;
        ${fontSize}
        ${fontWeight}
        ${bg}
        text-shadow: ${shadow} !important;
      }
      .bpx-player-subtitle-panel-position,
      .bili-subtitle-x-subtitle-panel-major-group {
        ${offset}
      }
    `);
  }

  // 3. No Colorful Danmaku
  if (s.no_colorful_danmaku) {
    rules.push(`
      .bili-danmaku-x-dm,
      .b-danmaku {
        color: #ffffff !important;
      }
    `);
  }

  // 4. Player / Video Detail Purification
  if (s.disable_segmented_section) {
    rules.push(`
      .bpx-player-progress-point-wrap,
      .bpx-player-viewpoint-btn,
      .bpx-player-progress-chapter { display: none !important; }
    `);
  }
  if (s.block_pause_ads) {
    rules.push(`
      .bpx-player-ending-panel .bpx-player-ending-related-item-ad,
      .bpx-player-pause-ad,
      .bpx-player-ad-panel,
      .ad-report,
      .video-card-ad-small { display: none !important; }
    `);
  }
  if (s.block_bangumi_page_ads) {
    rules.push(`
      .pay-bar-banner,
      .activity-banner,
      .vip-pay-banner,
      .mediainfo_mediaBanner__ { display: none !important; }
    `);
  }
  if (s.block_up_rcmd_ads) {
    rules.push(`
      #slide_ad,
      .ad-floor-cover,
      .vcd,
      .video-page-special-card-small,
      .video-page-game-card-small,
      .ad-report-card { display: none !important; }
    `);
  }
  if (s.block_video_comment) {
    rules.push(`
      #commentapp,
      #comment,
      bili-comments { display: none !important; }
    `);
  }
  if (s.block_comment_guide) {
    rules.push(`
      .reply-notice,
      .comment-tip,
      .login-tip { display: none !important; }
    `);
  }
  if (s.remove_elec_button) {
    rules.push(`
      .charge-btn,
      .new-charge-btn,
      .up-panel-container .charge-btn-wrap { display: none !important; }
    `);
  }
  if (s.block_fan_guide) {
    rules.push(`
      .bpx-player-cmd-dm-inside .bpx-player-guide-follow,
      .bpx-player-follow-guide { display: none !important; }
    `);
  }
  if (s.block_dm_feedback) {
    rules.push(`
      .bpx-player-dm-feedback,
      .bpx-player-sending-feedback { display: none !important; }
    `);
  }
  if (s.block_live_order) {
    rules.push(`
      .up-live-reserve,
      .video-live-order { display: none !important; }
    `);
  }
  if (s.block_activity_tab) {
    rules.push(`
      .activity-m-v1,
      #activity_vote { display: none !important; }
    `);
  }
  if (s.remove_video_relate_nothing) {
    rules.push(`
      .recommend-list-v1,
      #reco_list { display: none !important; }
    `);
  }
  if (s.remove_video_popups.length > 0) {
    const popupSet = new Set(s.remove_video_popups);
    if (popupSet.has("vote")) rules.push(`.bpx-player-vote-panel { display: none !important; }`);
    if (popupSet.has("attention")) rules.push(`.bpx-player-guide-follow, .bpx-player-cmd-dm-inside .bpx-player-attention { display: none !important; }`);
    if (popupSet.has("grade") || popupSet.has("gradeSummary")) rules.push(`.bpx-player-score-panel, .bpx-player-grade-panel { display: none !important; }`);
    if (popupSet.has("link")) rules.push(`.bpx-player-link-panel, .bpx-player-cmd-dm-inside .bpx-player-link { display: none !important; }`);
    if (popupSet.has("other")) rules.push(`.bpx-player-cmd-dm-wrap, .bpx-player-dialog-wrap { display: none !important; }`);
  }

  // 5. Home & Popular
  if (s.purify_game) {
    rules.push(`
      a[href*="game.bilibili.com"],
      .left-entry a[href*="game.bilibili.com"] { display: none !important; }
    `);
  }
  if (s.block_top_activity) {
    rules.push(`
      .bili-header__banner .banner-link,
      .recommended-swipe .carousel-ad,
      .floor-single-card[data-ad="true"],
      .palette-button-wrap .ad-btn { display: none !important; }
    `);
  }
  if (s.block_recommend_guidance) {
    rules.push(`
      .login-panel-popover,
      .bili-mini-login-right-wp,
      .desktop-download-tip,
      .feed-roll-tip { display: none !important; }
    `);
  }
  if (s.block_popular_top_entrance) {
    rules.push(`.nav-tabs, .popular-nav-tabs { display: none !important; }`);
  }
  if (s.block_popular_topic_list) {
    rules.push(`.popular-topic-list { display: none !important; }`);
  }
  if (s.block_popular_live) {
    rules.push(`.popular-live-card, .live-card { display: none !important; }`);
  }

  // 6. Dynamic Page
  if (s.customize_dynamic_all_rm_topic) {
    rules.push(`
      .bili-dyn-topic-list,
      .topic-panel,
      section.right .bili-dyn-topic { display: none !important; }
    `);
  }
  if (s.customize_dynamic_all_rm_up || s.customize_dynamic_video_rm_up) {
    rules.push(`
      .bili-dyn-up-list,
      .bili-dyn-up-list__window { display: none !important; }
    `);
  }

  // 7. Live Room
  if (s.remove_live_mask) {
    rules.push(`
      #web-player-module-area-mask-panel,
      .web-player-module-area-mask,
      .web-player-blur-area { display: none !important; opacity: 0 !important; pointer-events: none !important; }
    `);
  }
  if (s.remove_live_watermark) {
    rules.push(`
      .web-player-icon-roomStatus,
      .web-player-icon-feedback,
      .live-player-mounter .watermark,
      .room-watermark { display: none !important; }
    `);
  }
  if (s.purify_live_popups.length > 0) {
    const lp = new Set(s.purify_live_popups);
    if (lp.has("shoppingCard") || lp.has("shoppingSelected") || lp.has("gotoBuy")) {
      rules.push(`.shop-popover, .shopping-card, .live-skin-highlight-button-bg.shop-btn, .ec-card-container { display: none !important; }`);
    }
    if (lp.has("follow")) rules.push(`.follow-guide-card, .room-follow-tip { display: none !important; }`);
    if (lp.has("reserve")) rules.push(`.reserve-card, .live-reserve-banner { display: none !important; }`);
    if (lp.has("gift") || lp.has("giftStar")) rules.push(`#gift-control-vm, .gift-star-panel, .combo-panel { display: none !important; }`);
    if (lp.has("banner")) rules.push(`.activity-gather-entry, .live-top-banner, .room-banner-entry { display: none !important; }`);
    if (lp.has("task") || lp.has("wish")) rules.push(`.battery-task-entry, .wish-bottle-entry, .popular-rank-entry { display: none !important; }`);
    if (lp.has("playTogether")) rules.push(`.play-together-card { display: none !important; }`);
    if (lp.has("qoe")) rules.push(`.qoe-panel, .live-qoe-dialog { display: none !important; }`);
  }

  // 8. Space Page (incl. 1.28.7 spaceGame "玩的游戏")
  if (s.customize_space.length > 0) {
    const sp = new Set(s.customize_space);
    if (sp.has("tab.home")) rules.push(`.n-tab-links a[href*="/home"], .nav-tab__item[data-tab="home"] { display: none !important; }`);
    if (sp.has("tab.dynamic")) rules.push(`.n-tab-links a[href*="/dynamic"], .nav-tab__item[data-tab="dynamic"] { display: none !important; }`);
    if (sp.has("tab.contribute")) rules.push(`.n-tab-links a[href*="/video"], .n-tab-links a[href*="/upload"] { display: none !important; }`);
    if (sp.has("tab.shop")) rules.push(`.n-tab-links a[href*="/shop"], .n-tab-links a[href*="/mall"] { display: none !important; }`);
    if (sp.has("tab.bangumi")) rules.push(`.n-tab-links a[href*="/bangumi"] { display: none !important; }`);
    if (sp.has("tab.cheese")) rules.push(`.n-tab-links a[href*="/cheese"] { display: none !important; }`);
    if (sp.has("liveEntry")) rules.push(`.section.live, .i-live, .space-live-card { display: none !important; }`);
    if (sp.has("chargeResult")) rules.push(`.section.elec, .i-elec, .elec-section { display: none !important; }`);
    if (sp.has("guard")) rules.push(`.section.guard, .space-guard { display: none !important; }`);
    if (sp.has("adV2")) rules.push(`.section.ad, .space-ad-card { display: none !important; }`);
    if (sp.has("article")) rules.push(`.section.article { display: none !important; }`);
    if (sp.has("audio")) rules.push(`.section.audio { display: none !important; }`);
    if (sp.has("season")) rules.push(`.section.bangumi { display: none !important; }`);
    if (sp.has("coinVideo")) rules.push(`.section.coin { display: none !important; }`);
    if (sp.has("recommendVideo")) rules.push(`.section.like { display: none !important; }`);
    if (sp.has("spaceGame")) {
      rules.push(`.section.game, .space-game-section, [class*="space-game"], [class*="play-game"] { display: none !important; }`);
    }
    if (sp.has("fansDress")) rules.push(`.h-f-btn.fans-dress, .space-garb { display: none !important; }`);
    if (sp.has("favoriteBox")) rules.push(`.section.fav { display: none !important; }`);
    if (sp.has("contractResource") || sp.has("nftShowModule")) {
      rules.push(`.nft-icon, .nft-badge, .contract-section { display: none !important; }`);
    }
  }

  // 9. Misc: Follow Buttons, Free Copy, Teenagers Mode, Text Fold
  if (s.block_follow_button.includes("comment")) {
    rules.push(`.reply-item .follow-btn, .user-info .follow-btn { display: none !important; }`);
  }
  if (s.block_follow_button.includes("dynamic")) {
    rules.push(`.bili-dyn-item .bili-dyn-item__following, .bili-dyn-follow-btn { display: none !important; }`);
  }
  if (s.comment_copy_enhance) {
    rules.push(`
      .reply-content,
      .bili-rich-text,
      .bili-dyn-content,
      .desc-info-text {
        user-select: text !important;
        -webkit-user-select: text !important;
      }
    `);
  }
  if (s.teenagers_mode_dialog) {
    rules.push(`
      .teenager-mode-dialog,
      .bili-teenager-dialog,
      .young-mode-modal { display: none !important; }
    `);
  }
  if (s.text_fold_comment_max_lines > 0) {
    rules.push(`
      .reply-content:not(.brx-expanded) {
        display: -webkit-box !important;
        -webkit-box-orient: vertical !important;
        -webkit-line-clamp: ${s.text_fold_comment_max_lines} !important;
        overflow: hidden !important;
        cursor: pointer;
      }
    `);
  }
  if (s.text_fold_dyn_max_lines > 0) {
    rules.push(`
      .bili-dyn-content__orig__desc:not(.brx-expanded) .bili-rich-text__content {
        display: -webkit-box !important;
        -webkit-box-orient: vertical !important;
        -webkit-line-clamp: ${s.text_fold_dyn_max_lines} !important;
        overflow: hidden !important;
        cursor: pointer;
      }
    `);
  }

  return rules.join("\n");
}

function applyDynamicStyle(settings: RoamingSettings): void {
  let el = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = STYLE_ELEMENT_ID;
    (document.head || document.documentElement).appendChild(el);
  }
  el.textContent = buildDynamicCss(settings);
}

function runDomPass(settings: RoamingSettings): void {
  // 1. Dynamic page: prefer "投稿视频" tab once
  if (
    settings.prefer_video_tab &&
    !dynamicVideoTabSwitched &&
    location.hostname === "t.bilibili.com"
  ) {
    const tabs = document.querySelectorAll<HTMLElement>(".bili-dyn-list-tabs__item");
    for (const tab of tabs) {
      if (tab.textContent?.trim() === "投稿视频") {
        if (!tab.classList.contains("active")) {
          tab.click();
        }
        dynamicVideoTabSwitched = true;
        break;
      }
    }
  }

  // 2. Space page 1.28.7: hide "玩的游戏" section by heading text if class names changed
  if (
    settings.customize_space.includes("spaceGame") &&
    location.hostname === "space.bilibili.com"
  ) {
    const sections = document.querySelectorAll<HTMLElement>("section, .section, .space-home-section");
    for (const sec of sections) {
      if (sec.dataset.brxSpaceChecked) continue;
      const heading = sec.querySelector("h2, h3, .section-title, .title")?.textContent?.trim();
      if (heading && (heading === "玩的游戏" || heading.includes("玩的游戏"))) {
        sec.style.display = "none";
      }
      sec.dataset.brxSpaceChecked = "1";
    }
  }

  // 3. Hide cards flagged by AI video filter
  if (runtimeState.aiBlockedBvs.size > 0) {
    const links = document.querySelectorAll<HTMLAnchorElement>('a[href*="/video/BV"]');
    for (const a of links) {
      const m = a.href.match(/BV1[1-9A-NP-Za-km-z]{9}/);
      if (m && runtimeState.aiBlockedBvs.has(m[0])) {
        const card = a.closest<HTMLElement>(".bili-video-card, .feed-card, .video-card");
        if (card) card.style.display = "none";
      }
    }
  }

  // 4. Live room disable double-click fullscreen / like
  if (
    settings.disable_live_room_double_click &&
    !liveDblClickBound &&
    location.hostname === "live.bilibili.com"
  ) {
    const player = document.querySelector("#live-player");
    if (player) {
      liveDblClickBound = true;
      player.addEventListener(
        "dblclick",
        (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
        },
        true
      );
    }
  }

  // 5. Comment show gender badge (non-intrusive DOM decoration)
  if (settings.comment_show_gender && runtimeState.commentGenderMap.size > 0) {
    const nameEls = document.querySelectorAll<HTMLElement>(
      ".user-name[data-user-id], .sub-user-name[data-user-id]"
    );
    for (const el of nameEls) {
      if (el.dataset.brxGenderDone) continue;
      const mid = el.dataset.userId;
      const sex = mid ? runtimeState.commentGenderMap.get(mid) : undefined;
      if (sex === "男" || sex === "女") {
        const badge = document.createElement("span");
        badge.className = `brx-gender-tag ${sex === "男" ? "brx-gender-male" : "brx-gender-female"}`;
        badge.textContent = sex === "男" ? "♂" : "♀";
        badge.title = `性别：${sex}`;
        el.insertAdjacentElement("afterend", badge);
      }
      el.dataset.brxGenderDone = "1";
    }
  }

  // 6. Save comment image quick button
  if (settings.save_comment_image) {
    const imgs = document.querySelectorAll<HTMLImageElement>(
      ".image-item-wrap img, .note-picture img"
    );
    for (const img of imgs) {
      if (img.dataset.brxSaveBound) continue;
      img.dataset.brxSaveBound = "1";
      img.title = "右键或 Shift+点击 保存原图（漫游X）";
      img.addEventListener("click", (e) => {
        if (!e.shiftKey) return;
        e.preventDefault();
        e.stopPropagation();
        const rawUrl = img.src.replace(/@\d+w.*$/, "");
        const a = document.createElement("a");
        a.href = rawUrl;
        a.target = "_blank";
        a.download = rawUrl.split("/").pop() || "bili-comment-img.jpg";
        a.click();
        showToast("已打开原图保存链接");
      });
    }
  }
}

export function initDomPurifier(): void {
  const applyAll = () => {
    const s = getSettings();
    applyDynamicStyle(s);
    runDomPass(s);
  };

  // Apply CSS immediately at document_start to prevent FOUC
  applyDynamicStyle(getSettings());
  onSettingsChange(applyAll);

  // Click-to-expand folded comments / dynamics
  document.addEventListener(
    "click",
    (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const folded = target.closest(".reply-content, .bili-dyn-content__orig__desc");
      if (folded && !folded.classList.contains("brx-expanded")) {
        const s = getSettings();
        if (s.text_fold_comment_max_lines > 0 || s.text_fold_dyn_max_lines > 0) {
          folded.classList.add("brx-expanded");
        }
      }
    },
    true
  );

  const bootObserver = () => {
    applyAll();
    let scheduled = false;
    const obs = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      window.setTimeout(() => {
        scheduled = false;
        runDomPass(getSettings());
      }, 250);
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootObserver, { once: true });
  } else {
    bootObserver();
  }
}
