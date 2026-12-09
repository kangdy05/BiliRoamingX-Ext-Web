/**
 * MAIN-world DOM & CSS Purifier (with full Shadow DOM bili-comments & 2025/2026 Vue3 Space support)
 *
 * Fixed & hardened:
 * - Zero Vue SSR hydration interference (DOM mutations wait until window.load)
 * - Real Dynamic page tab text ("视频投稿" / "投稿视频") & topic panels
 * - Real 2025/2026 Vue3 Space page tabs (.nav-tab__item) & sections (.home-section / .section-wrap)
 * - Full Shadow DOM traversal into <bili-comments> for gender badges, text fold, copy enhance,
 *   hide follow button, time airborne, and shift+click original image save
 * - Wires fix_space, live_no_block, and number_format
 */

import type { PublicPageSettings, RoamingSettings } from "../shared/settings.js";
import { getSettings, onSettingsChange, showToast } from "./bridge-client.js";
import { decorateElementTimestamps } from "./player-hook.js";
import { onCommentsUpdated, runtimeState } from "./runtime-state.js";

const STYLE_ELEMENT_ID = "brx-dynamic-css";
const SHADOW_STYLE_ID = "brx-shadow-css";

type PageSettings = RoamingSettings | PublicPageSettings;

let dynamicVideoTabSwitched = false;
let liveDblClickBound = false;
let domHydrated = false;
let lastCssScopeKey = "";
let shadowPassScheduled = false;
const observedShadowRoots = new WeakSet<ShadowRoot>();

const SHADOW_AIRBORNE_CHIP_CSS = `
.brx-airborne-chip {
  display: inline-flex;
  align-items: center;
  margin-left: 6px;
  margin-right: 4px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(251, 114, 153, 0.14);
  color: #fb7299;
  font-size: 11.5px;
  line-height: 1.4;
  vertical-align: middle;
  cursor: pointer;
  border: none;
}
.brx-airborne-chip:hover {
  background: #fb7299;
  color: #ffffff;
}
`;

function normalizeCssColor(input: string, fallback: string): string {
  const raw = (input || "").trim();
  if (!raw) return fallback;
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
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

function buildDynamicCss(s: PageSettings): string {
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
      .brx-floating-entry { border-color: ${c} !important; color: ${c} !important; }
      .brx-floating-entry:hover { background: ${c} !important; color: #fff !important; }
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
    const fontSize =
      s.subtitle_font_size > 0 ? `font-size: ${s.subtitle_font_size}px !important;` : "";
    const fontWeight = s.subtitle_bold
      ? "font-weight: 700 !important;"
      : "font-weight: 400 !important;";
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
      .bili-danmaku-x-dm *,
      .b-danmaku,
      .b-danmaku * {
        color: #ffffff !important;
        -webkit-text-fill-color: #ffffff !important;
        background: none !important;
        background-image: none !important;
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
      [class*="mediainfo_mediaBanner"] { display: none !important; }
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
    if (popupSet.has("attention")) {
      rules.push(`.bpx-player-guide-follow, .bpx-player-cmd-dm-inside .bpx-player-attention { display: none !important; }`);
    }
    if (popupSet.has("grade") || popupSet.has("gradeSummary")) {
      rules.push(`.bpx-player-score-panel, .bpx-player-grade-panel { display: none !important; }`);
    }
    if (popupSet.has("link")) {
      rules.push(`.bpx-player-link-panel, .bpx-player-cmd-dm-inside .bpx-player-link { display: none !important; }`);
    }
    if (popupSet.has("other")) {
      rules.push(`.bpx-player-cmd-dm-wrap, .bpx-player-dialog-wrap { display: none !important; }`);
    }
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
  if (location.pathname.startsWith("/v/popular")) {
    if (s.block_popular_top_entrance) {
      rules.push(`.nav-tabs, .popular-nav-tabs { display: none !important; }`);
    }
    if (s.block_popular_topic_list) {
      rules.push(`.popular-topic-list { display: none !important; }`);
    }
    if (s.block_popular_live) {
      rules.push(`.popular-live-card, .live-card { display: none !important; }`);
    }
  }

  // 6. Dynamic Page
  if (location.hostname === "t.bilibili.com") {
    if (s.customize_dynamic_all_rm_topic) {
      rules.push(`
        .bili-dyn-topic-list,
        .topic-panel,
        .bili-dyn-topic-box,
        aside.right .topic-panel,
        section.right .bili-dyn-topic { display: none !important; }
      `);
    }
    if (s.customize_dynamic_all_rm_up || s.customize_dynamic_video_rm_up) {
      rules.push(`
        .bili-dyn-up-list,
        .bili-dyn-up-list__window { display: none !important; }
      `);
    }
  } else {
    if (s.customize_dynamic_all_rm_topic) {
      rules.push(`
        .bili-dyn-topic-list,
        .bili-dyn-topic-box,
        section.right .bili-dyn-topic { display: none !important; }
      `);
    }
    if (s.customize_dynamic_all_rm_up || s.customize_dynamic_video_rm_up) {
      rules.push(`
        .bili-dyn-up-list,
        .bili-dyn-up-list__window { display: none !important; }
      `);
    }
  }

  // 7. Live Room
  if (location.hostname === "live.bilibili.com") {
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
    if (s.live_no_block) {
      rules.push(`
        .live-room-app .blocked-tip,
        .room-block-mask { display: none !important; }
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
      if (lp.has("plusOne")) {
        rules.push(`.danmaku-plus-one, .brush-prompt, .combo-danmaku-box, .hot-words-popover, [class*="plus-one"], [class*="plusOne"] { display: none !important; }`);
      }
      if (lp.has("qoe")) rules.push(`.qoe-panel, .live-qoe-dialog { display: none !important; }`);
    }
  }

  // 8. Space Page (legacy + 2025/2026 Vue3 Space selectors)
  if (location.hostname === "space.bilibili.com" && s.customize_space.length > 0) {
    const sp = new Set(s.customize_space);
    if (sp.has("liveEntry")) rules.push(`.section.live, .i-live, .space-live-card, .live-section { display: none !important; }`);
    if (sp.has("chargeResult")) rules.push(`.section.elec, .i-elec, .elec-section, .charge-section { display: none !important; }`);
    if (sp.has("guard")) rules.push(`.section.guard, .space-guard { display: none !important; }`);
    if (sp.has("adV2")) rules.push(`.section.ad, .space-ad-card { display: none !important; }`);
    if (sp.has("archiveVideo")) rules.push(`.video-section { display: none !important; }`);
    if (sp.has("article")) rules.push(`.section.article, .article-section { display: none !important; }`);
    if (sp.has("audio")) rules.push(`.section.audio, .audio-section { display: none !important; }`);
    if (sp.has("season")) rules.push(`.section.bangumi, .bangumi-section { display: none !important; }`);
    if (sp.has("coinVideo")) rules.push(`.section.coin, .coin-section { display: none !important; }`);
    if (sp.has("recommendVideo")) rules.push(`.section.like, .like-section { display: none !important; }`);
    if (sp.has("comicList")) rules.push(`.section.comic, .comic-section { display: none !important; }`);
    if (sp.has("ugcSeasonList")) rules.push(`.section.ugc-season, .ugc-season-section { display: none !important; }`);
    if (sp.has("spaceGame")) {
      rules.push(`.section.game, .space-game-section, .game-section, [class*="space-game"], [class*="play-game"] { display: none !important; }`);
    }
    if (sp.has("fansDress")) rules.push(`.h-f-btn.fans-dress, .space-garb { display: none !important; }`);
    if (sp.has("favoriteBox")) rules.push(`.section.fav, .fav-section { display: none !important; }`);
    if (sp.has("contractResource") || sp.has("nftShowModule")) {
      rules.push(`.nft-icon, .nft-badge, .contract-section { display: none !important; }`);
    }
  }

  // 8.5 Search Page
  if (location.hostname === "search.bilibili.com") {
    if (s.filter_search_type.includes("hot_banner")) {
      rules.push(`.search-activity-card, .search-banner-card { display: none !important; }`);
    }
    if (s.filter_search_type.includes("related_search")) {
      rules.push(`.search-related, .related-search-wrap { display: none !important; }`);
    }
    if (s.purify_search_types.includes("recommend")) {
      rules.push(`.search-discover, .suggestions-recommend, [class*="search_recommend"] { display: none !important; }`);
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

function applyDynamicStyle(settings: PageSettings): void {
  const target = document.head || document.documentElement;
  if (!target) return;
  lastCssScopeKey = `${location.hostname}${location.pathname}`;
  let el = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = STYLE_ELEMENT_ID;
    target.appendChild(el);
  }
  const nextCss = buildDynamicCss(settings);
  if (el.textContent !== nextCss) {
    el.textContent = nextCss;
  }
}

// =========================================================================
// Shadow DOM Support for Modern Bilibili <bili-comments>
// =========================================================================
function ensureShadowStyle(root: ShadowRoot, cssText: string): void {
  let st = root.getElementById(SHADOW_STYLE_ID) as HTMLStyleElement | null;
  if (!cssText) {
    st?.remove();
    return;
  }
  if (!st) {
    st = document.createElement("style");
    st.id = SHADOW_STYLE_ID;
    root.appendChild(st);
  }
  if (st.textContent !== cssText) {
    st.textContent = cssText;
  }
}

function scheduleShadowCommentsPass(): void {
  if (!domHydrated || shadowPassScheduled) return;
  shadowPassScheduled = true;
  window.setTimeout(() => {
    shadowPassScheduled = false;
    processShadowComments(getSettings());
  }, 150);
}

function observeShadowRoot(sr: ShadowRoot | null | undefined): void {
  if (!sr || observedShadowRoots.has(sr)) return;
  observedShadowRoots.add(sr);
  const obs = new MutationObserver(() => {
    scheduleShadowCommentsPass();
  });
  obs.observe(sr, { childList: true, subtree: true });
}

function processShadowComments(s: PageSettings): void {
  const bc = document.querySelector("bili-comments");
  const root = bc?.shadowRoot;
  if (!root) return;
  observeShadowRoot(root);

  // Hide comment notice/guide inside bili-comments header if enabled
  const headerCss: string[] = [];
  if (s.block_comment_guide) {
    headerCss.push(`#notice, .notice { display: none !important; }`);
  }
  ensureShadowStyle(root, headerCss.join("\n"));

  const threads = root.querySelectorAll("bili-comment-thread-renderer");
  const rendererCssParts: string[] = [];
  if (s.comment_copy_enhance) {
    rendererCssParts.push(
      `#content, bili-rich-text { user-select: text !important; -webkit-user-select: text !important; }`
    );
  }
  if (s.block_follow_button.includes("comment")) {
    rendererCssParts.push(
      `#follow, .follow-btn, bili-comment-user-info::part(follow) { display: none !important; }`
    );
  }
  if (s.text_fold_comment_max_lines > 0) {
    rendererCssParts.push(
      `#content:not(.brx-expanded), bili-rich-text:not(.brx-expanded) { display: -webkit-box !important; -webkit-box-orient: vertical !important; -webkit-line-clamp: ${s.text_fold_comment_max_lines} !important; overflow: hidden !important; cursor: pointer; }`
    );
  }
  if (s.time_airborne) {
    rendererCssParts.push(SHADOW_AIRBORNE_CHIP_CSS);
  }
  const rendererCss = rendererCssParts.join("\n");

  const richTextCssParts: string[] = [];
  if (s.comment_copy_enhance) {
    richTextCssParts.push(
      `#contents, #contents * { user-select: text !important; -webkit-user-select: text !important; }`
    );
  }
  if (s.text_fold_comment_max_lines > 0) {
    richTextCssParts.push(
      `#contents:not(.brx-expanded) { display: -webkit-box !important; -webkit-box-orient: vertical !important; -webkit-line-clamp: ${s.text_fold_comment_max_lines} !important; overflow: hidden !important; cursor: pointer; }`
    );
  }
  if (s.time_airborne) {
    richTextCssParts.push(SHADOW_AIRBORNE_CHIP_CSS);
  }
  const richTextCss = richTextCssParts.join("\n");

  const decorateCommentRenderer = (renderer: Element) => {
    const rRoot = renderer.shadowRoot;
    if (!rRoot) return;
    observeShadowRoot(rRoot);
    ensureShadowStyle(rRoot, rendererCss);

    const contentEl = rRoot.getElementById("content");
    const richTexts = Array.from(rRoot.querySelectorAll<HTMLElement>("bili-rich-text"));

    const expandAll = () => {
      contentEl?.classList.add("brx-expanded");
      for (const rt of richTexts) {
        rt.classList.add("brx-expanded");
        rt.shadowRoot?.getElementById("contents")?.classList.add("brx-expanded");
      }
    };

    // Click-to-expand folded comment on #content (bili-comment-renderer) and bili-rich-text (bili-comment-reply-renderer)
    if (s.text_fold_comment_max_lines > 0) {
      if (contentEl && !contentEl.dataset.brxFoldBound) {
        contentEl.dataset.brxFoldBound = "1";
        contentEl.addEventListener("click", expandAll);
      }
      for (const rt of richTexts) {
        if (!rt.dataset.brxFoldBound) {
          rt.dataset.brxFoldBound = "1";
          rt.addEventListener("click", expandAll);
        }
      }
    }

    // Time airborne on direct #content text (if any)
    if (s.time_airborne && contentEl) {
      decorateElementTimestamps(contentEl);
    }

    // Decorate each bili-rich-text and its shadowRoot (#contents)
    for (const rt of richTexts) {
      const rtRoot = rt.shadowRoot;
      if (!rtRoot) {
        if (s.time_airborne) decorateElementTimestamps(rt);
        continue;
      }
      observeShadowRoot(rtRoot);
      ensureShadowStyle(rtRoot, richTextCss);

      const contentsEl = rtRoot.getElementById("contents");
      if (contentsEl && s.text_fold_comment_max_lines > 0 && !contentsEl.dataset.brxFoldBound) {
        contentsEl.dataset.brxFoldBound = "1";
        contentsEl.addEventListener("click", expandAll);
      }
      if (s.time_airborne) {
        decorateElementTimestamps(contentsEl || rtRoot);
      }
    }

    // Hide follow button & gender badge inside bili-comment-user-info shadowRoot
    const userInfo = rRoot.querySelector("bili-comment-user-info");
    const uRoot = userInfo?.shadowRoot;
    if (uRoot) {
      observeShadowRoot(uRoot);
      if (s.block_follow_button.includes("comment")) {
        ensureShadowStyle(uRoot, `#follow, .follow-btn { display: none !important; }`);
      } else {
        ensureShadowStyle(uRoot, "");
      }

      // Gender badge decoration inside Shadow DOM
      if (s.comment_show_gender && runtimeState.commentGenderMap.size > 0) {
        const nameLink = uRoot.querySelector<HTMLAnchorElement>(
          "#user-name a, a[data-user-profile-id]"
        );
        if (nameLink && !nameLink.dataset.brxGenderDone) {
          const mid =
            nameLink.dataset.userProfileId ||
            nameLink.href?.match(/space\.bilibili\.com\/(\d+)/)?.[1] ||
            "";
          const sex = mid ? runtimeState.commentGenderMap.get(mid) : undefined;
          if (sex === "男" || sex === "女") {
            const badge = document.createElement("span");
            badge.textContent = sex === "男" ? " ♂" : " ♀";
            badge.style.color = sex === "男" ? "#00aeec" : "#fb7299";
            badge.style.fontWeight = "700";
            badge.style.fontSize = "11px";
            badge.title = `性别：${sex}`;
            nameLink.insertAdjacentElement("afterend", badge);
            nameLink.dataset.brxGenderDone = "1";
          }
        }
      }
    } else if (s.comment_show_gender && runtimeState.commentGenderMap.size > 0) {
      const nameLink = rRoot.querySelector<HTMLAnchorElement>(
        "#user-name a, a[data-user-profile-id]"
      );
      if (nameLink && !nameLink.dataset.brxGenderDone) {
        const mid =
          nameLink.dataset.userProfileId ||
          nameLink.href?.match(/space\.bilibili\.com\/(\d+)/)?.[1] ||
          "";
        const sex = mid ? runtimeState.commentGenderMap.get(mid) : undefined;
        if (sex === "男" || sex === "女") {
          const badge = document.createElement("span");
          badge.textContent = sex === "男" ? " ♂" : " ♀";
          badge.style.color = sex === "男" ? "#00aeec" : "#fb7299";
          badge.style.fontWeight = "700";
          badge.style.fontSize = "11px";
          badge.title = `性别：${sex}`;
          nameLink.insertAdjacentElement("afterend", badge);
          nameLink.dataset.brxGenderDone = "1";
        }
      }
    }

    // Save comment image inside Shadow DOM (Shift + click)
    if (s.save_comment_image) {
      const picHost = rRoot.querySelector("bili-comment-pictures-renderer");
      const picRoot = picHost?.shadowRoot;
      if (picRoot) observeShadowRoot(picRoot);
      const imgs = picRoot?.querySelectorAll<HTMLImageElement>("img") ?? [];
      for (const img of imgs) {
        if (img.dataset.brxSaveBound) continue;
        img.dataset.brxSaveBound = "1";
        img.title = "Shift+点击 保存原图（漫游X）";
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
  };

  for (const th of threads) {
    const tRoot = th.shadowRoot;
    if (!tRoot) continue;
    observeShadowRoot(tRoot);
    const mainComment = tRoot.querySelector("bili-comment-renderer");
    if (mainComment) decorateCommentRenderer(mainComment);
    const repliesBox = tRoot.querySelector("bili-comment-replies-renderer");
    const repRoot = repliesBox?.shadowRoot;
    if (repRoot) {
      observeShadowRoot(repRoot);
      const subReplies = repRoot.querySelectorAll("bili-comment-reply-renderer");
      for (const sr of subReplies) decorateCommentRenderer(sr);
    }
  }
}

// =========================================================================
// 2025/2026 Vue3 Space Page Tab & Section Filtering
// =========================================================================
const SPACE_TAB_TEXT_MAP: Record<string, string[]> = {
  "tab.home": ["主页"],
  "tab.dynamic": ["动态"],
  "tab.contribute": ["投稿"],
  "tab.shop": ["商品", "橱窗"],
  "tab.bangumi": ["追番", "追番追剧"],
  "tab.cheese": ["课堂", "课程"],
};

const SPACE_SECTION_HEADING_MAP: Record<string, string[]> = {
  liveEntry: ["直播"],
  chargeResult: ["充电"],
  guard: ["大航海"],
  archiveVideo: ["视频", "TA的视频"],
  article: ["专栏"],
  audio: ["音频"],
  season: ["订阅追番", "最近追番"],
  coinVideo: ["最近投币"],
  recommendVideo: ["最近点赞"],
  followComicList: ["最近追漫"],
  spaceGame: ["玩的游戏"],
  cheeseVideo: ["课堂", "课程"],
  favoriteBox: ["收藏夹"],
  comicList: ["漫画", "TA的漫画"],
  ugcSeasonList: ["合集", "合集和列表", "视频合集"],
};

function applySpaceCustomization(s: PageSettings): void {
  if (location.hostname !== "space.bilibili.com") return;

  // fix_space: remove overlay restriction banners if any
  const emptyRestrict = document.querySelector<HTMLElement>(".space-error-mask, .privacy-empty-mask");
  if (emptyRestrict) {
    if (s.fix_space) {
      emptyRestrict.dataset.brxHidden = "1";
      emptyRestrict.style.display = "none";
    } else if (emptyRestrict.dataset.brxHidden === "1") {
      emptyRestrict.style.display = "";
      delete emptyRestrict.dataset.brxHidden;
    }
  }

  const blocked = new Set(s.customize_space);

  // Filter Vue3 Space navigation tabs (.nav-tab__item)
  const tabs = document.querySelectorAll<HTMLElement>(".nav-tab__item, .n-tab-links a");
  for (const tab of tabs) {
    const label =
      tab.querySelector(".nav-tab__item-text")?.textContent?.trim() ||
      tab.textContent?.trim() ||
      "";
    let shouldHide = false;
    for (const [key, labels] of Object.entries(SPACE_TAB_TEXT_MAP)) {
      if (blocked.has(key) && labels.some((t) => label === t || label.startsWith(t))) {
        shouldHide = true;
        break;
      }
    }
    if (shouldHide) {
      tab.dataset.brxHidden = "1";
      tab.style.display = "none";
    } else if (tab.dataset.brxHidden === "1") {
      tab.style.display = "";
      delete tab.dataset.brxHidden;
    }
  }

  // Filter Vue3 Space home sections (.home-section / .section-wrap) by heading text
  const sections = document.querySelectorAll<HTMLElement>(".home-section, .section-wrap, .section");
  for (const sec of sections) {
    const heading =
      sec.querySelector(".section-wrap__title, h2, h3, .section-title")?.textContent?.trim() || "";
    if (!heading) continue;
    let shouldHide = false;
    for (const [key, labels] of Object.entries(SPACE_SECTION_HEADING_MAP)) {
      if (blocked.has(key) && labels.some((t) => heading === t || heading.includes(t))) {
        shouldHide = true;
        break;
      }
    }
    if (shouldHide) {
      sec.dataset.brxHidden = "1";
      sec.style.display = "none";
    } else if (sec.dataset.brxHidden === "1") {
      sec.style.display = "";
      delete sec.dataset.brxHidden;
    }
  }
}

function applyExactNumbers(s: PageSettings): void {
  if (!s.number_format) return;
  const counters = document.querySelectorAll<HTMLElement>(
    ".view-text[title], .dm-text[title], .video-like-info[title], .video-coin-info[title], .video-fav-info[title], .n-data-v[title]"
  );
  for (const el of counters) {
    if (el.dataset.brxNumDone) continue;
    const rawTitle = el.getAttribute("title") || "";
    const digits = rawTitle.match(/\d[\d,]*/)?.[0];
    if (digits && el.textContent?.includes("万")) {
      el.textContent = digits;
      el.dataset.brxNumDone = "1";
    }
  }
}

function runDomPass(settings: PageSettings): void {
  if (!domHydrated) return;

  const curScopeKey = `${location.hostname}${location.pathname}`;
  if (curScopeKey !== lastCssScopeKey) {
    applyDynamicStyle(settings);
  }

  // 1. Dynamic page: prefer "视频投稿" tab once (real 2026 label is "视频投稿")
  if (
    settings.prefer_video_tab &&
    !dynamicVideoTabSwitched &&
    location.hostname === "t.bilibili.com"
  ) {
    const tabs = document.querySelectorAll<HTMLElement>(".bili-dyn-list-tabs__item");
    for (const tab of tabs) {
      const txt = tab.textContent?.trim() ?? "";
      if (txt === "视频投稿" || txt === "投稿视频") {
        if (!tab.classList.contains("active")) {
          tab.click();
        }
        dynamicVideoTabSwitched = true;
        break;
      }
    }
  }

  // 2. Space page customization (tabs + sections incl. 1.28.7 spaceGame)
  applySpaceCustomization(settings);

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

  // 4. Live room disable double-click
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

  // 5. Shadow DOM <bili-comments> + legacy comments
  processShadowComments(settings);

  // 6. Exact number display
  applyExactNumbers(settings);
}

export function initDomPurifier(): void {
  const applyAll = () => {
    const s = getSettings();
    applyDynamicStyle(s);
    runDomPass(s);
  };

  // Safe CSS injection (only when head/documentElement exists)
  applyDynamicStyle(getSettings());
  onSettingsChange(applyAll);
  onCommentsUpdated(() => {
    scheduleShadowCommentsPass();
  });

  // Click-to-expand folded legacy comments / dynamics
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

  const bootPostLoad = (delayMs: number) => {
    window.setTimeout(() => {
      if (domHydrated) return;
      domHydrated = true;
      applyAll();
      let scheduled = false;
      const obs = new MutationObserver(() => {
        if (scheduled) return;
        scheduled = true;
        window.setTimeout(() => {
          scheduled = false;
          runDomPass(getSettings());
        }, 300);
      });
      obs.observe(document.documentElement, { childList: true, subtree: true });
    }, delayMs);
  };

  if (document.readyState === "complete") {
    bootPostLoad(350);
  } else {
    if (document.readyState === "interactive") {
      bootPostLoad(1800);
    } else {
      document.addEventListener("DOMContentLoaded", () => bootPostLoad(1800), { once: true });
    }
    window.addEventListener("load", () => bootPostLoad(350), { once: true });
  }
}
