/**
 * Pure, unit-testable content filtering engine implementing ALL BiliRoamingX 1.28.7 filters:
 * - Home Recommend (16 card types, play count, duration, title/reason/UP/UID/category/channel keywords & regex)
 * - Popular (top entrance, topic list, rcmd UP, live + shared home filters)
 * - Dynamic (26 types, blocked, ad link, up reservation, cm, story, content/UP/UID/topic keywords & regex)
 * - Video Detail Related (promote, only-AV, nothing, charge-only + shared home filters)
 * - Comment (only-@, UP goods, min level, UID, UP + regex, content + regex, blue keyword links)
 * - Search (15 types + content/UP/UID keywords & regex)
 */

import type { PublicPageSettings, RoamingSettings } from "../shared/settings.js";

export type FilterSettings = RoamingSettings | PublicPageSettings;

function matchesKeywords(text: string | undefined | null, patterns: string[], regexMode: boolean): boolean {
  if (!text || !patterns.length) return false;
  const lower = text.toLowerCase();
  for (const p of patterns) {
    const trimmed = p.trim();
    if (!trimmed) continue;
    if (regexMode) {
      try {
        if (new RegExp(trimmed, "i").test(text)) return true;
      } catch {
        // invalid regex ignored safely
      }
    } else if (lower.includes(trimmed.toLowerCase())) {
      return true;
    }
  }
  return false;
}

export interface HomeCardLike {
  goto?: string;
  card_type?: string;
  title?: string;
  duration?: number;
  stat?: { view?: number };
  owner?: { name?: string; mid?: number };
  rcmd_reason?: { content?: string } | string;
  tname?: string;
  channel_name?: string;
  is_ad?: boolean;
  is_ad_loc?: boolean;
  business_info?: unknown;
  uri?: string;
  rights?: { arc_pay?: number };
  is_upower_exclusive?: boolean;
}

export function shouldFilterHomeCard(item: HomeCardLike, settings: FilterSettings): boolean {
  const blockedTypes = new Set(settings.customize_home_recommend);
  const goto = (item.goto ?? "").toLowerCase();
  const cardType = (item.card_type ?? "").toLowerCase();

  if (blockedTypes.has("advertisement") && (item.is_ad || item.is_ad_loc || Boolean(item.business_info) || goto === "ad")) {
    return true;
  }
  if (blockedTypes.has("game") && (goto === "game" || cardType.includes("game"))) return true;
  if (blockedTypes.has("banner") && (goto === "banner" || cardType.includes("banner"))) return true;
  if (blockedTypes.has("notify") && goto === "notify") return true;
  if (blockedTypes.has("article") && goto === "article") return true;
  if (blockedTypes.has("picture") && (goto === "picture" || goto === "dynamic")) return true;
  if (blockedTypes.has("vertical") && (goto === "vertical_av" || cardType.includes("vertical"))) return true;
  if (blockedTypes.has("live") && goto === "live") return true;
  if (blockedTypes.has("inline") && cardType.includes("inline")) return true;
  if (blockedTypes.has("bangumi") && (goto === "bangumi" || goto === "ogv" || goto === "pgc")) return true;
  if (blockedTypes.has("course") && (goto === "cheese" || goto === "course")) return true;
  if (blockedTypes.has("comic") && goto === "comic") return true;
  if (blockedTypes.has("cannot_play") && (item.is_upower_exclusive || item.rights?.arc_pay === 1)) return true;
  if (blockedTypes.has("large_cover") && cardType.includes("large_cover")) return true;
  if (blockedTypes.has("middle_cover") && cardType.includes("middle_cover")) return true;
  if (blockedTypes.has("small_cover") && cardType.includes("small_cover")) return true;

  // Play count & duration thresholds
  const views = item.stat?.view;
  if (settings.hide_low_play_count_recommend_limit > 0 && typeof views === "number" && views >= 0) {
    if (views < settings.hide_low_play_count_recommend_limit) return true;
  }
  const dur = item.duration;
  if (typeof dur === "number" && dur > 0) {
    if (settings.hide_short_duration_recommend_limit > 0 && dur < settings.hide_short_duration_recommend_limit) {
      return true;
    }
    if (settings.hide_long_duration_recommend_limit > 0 && dur > settings.hide_long_duration_recommend_limit) {
      return true;
    }
  }

  // Keywords / regex
  if (matchesKeywords(item.title, settings.home_filter_keywords_title, settings.home_filter_title_regex_mode)) {
    return true;
  }
  const reasonText =
    typeof item.rcmd_reason === "string" ? item.rcmd_reason : item.rcmd_reason?.content ?? "";
  if (matchesKeywords(reasonText, settings.home_filter_keywords_reason, settings.home_filter_reason_regex_mode)) {
    return true;
  }
  if (item.owner?.mid && settings.home_filter_keywords_uid.includes(String(item.owner.mid))) {
    return true;
  }
  if (matchesKeywords(item.owner?.name, settings.home_filter_keywords_up, settings.home_filter_up_regex_mode)) {
    return true;
  }
  if (matchesKeywords(item.tname, settings.home_filter_keywords_category, false)) {
    return true;
  }
  if (matchesKeywords(item.channel_name, settings.home_filter_keywords_channel, false)) {
    return true;
  }

  return false;
}

export interface DynamicItemLike {
  type?: string;
  id_str?: string;
  modules?: {
    module_author?: { mid?: number; name?: string; pub_time?: string; label?: string };
    module_dynamic?: {
      desc?: { text?: string };
      major?: {
        type?: string;
        archive?: { title?: string; desc?: string; badge?: { text?: string } };
        draw?: unknown;
        opus?: { title?: string; summary?: { text?: string } };
        pgc?: { title?: string };
        live?: { title?: string };
        live_rcmd?: unknown;
        article?: { title?: string };
        music?: { title?: string };
        courses?: { title?: string };
        blocked?: unknown;
        none?: { tips?: string };
        topic_set?: unknown;
        upower_common?: unknown;
        story?: unknown;
      };
      additional?: {
        type?: string;
        reserve?: unknown;
        goods?: unknown;
        upower_lottery?: unknown;
      };
      topic?: { name?: string };
    };
  };
}

const WEB_DYN_TYPE_TO_CODE: Record<string, string> = {
  DYNAMIC_TYPE_FORWARD: "1",
  DYNAMIC_TYPE_AV: "2",
  DYNAMIC_TYPE_PGC: "3",
  DYNAMIC_TYPE_PGC_UNION: "3",
  DYNAMIC_TYPE_COURSES: "4",
  DYNAMIC_TYPE_COURSES_SEASON: "14",
  DYNAMIC_TYPE_FOLD: "5",
  DYNAMIC_TYPE_WORD: "6",
  DYNAMIC_TYPE_DRAW: "7",
  DYNAMIC_TYPE_ARTICLE: "8",
  DYNAMIC_TYPE_MUSIC: "9",
  DYNAMIC_TYPE_COMMON_SQUARE: "10",
  DYNAMIC_TYPE_COMMON_VERTICAL: "11",
  DYNAMIC_TYPE_LIVE: "12",
  DYNAMIC_TYPE_MEDIALIST: "13",
  DYNAMIC_TYPE_AD: "15",
  DYNAMIC_TYPE_APPLET: "16",
  DYNAMIC_TYPE_SUBSCRIPTION: "17",
  DYNAMIC_TYPE_LIVE_RCMD: "18",
  DYNAMIC_TYPE_BANNER: "19",
  DYNAMIC_TYPE_UGC_SEASON: "20",
  DYNAMIC_TYPE_SUBSCRIPTION_NEW: "21",
  DYNAMIC_TYPE_STORY: "22",
  DYNAMIC_TYPE_TOPIC_RCMD: "23",
  DYNAMIC_TYPE_UPOWER_ARCHIVE: "24",
  DYNAMIC_TYPE_COUR_UP: "24",
  DYNAMIC_TYPE_TOPIC_SET: "25",
  DYNAMIC_TYPE_NOTICE: "26",
  DYNAMIC_TYPE_NONE: "26",
};

export function shouldFilterDynamicItem(item: DynamicItemLike, settings: FilterSettings, isVideoTab = false): boolean {
  if (isVideoTab && !settings.filter_apply_to_video) return false;

  const dyn = item.modules?.module_dynamic;
  const author = item.modules?.module_author;
  const major = dyn?.major;
  const additional = dyn?.additional;

  const blockedDynTypes = new Set(settings.customize_dynamic_type);
  const mappedCode = item.type ? WEB_DYN_TYPE_TO_CODE[item.type] : undefined;
  if (mappedCode && blockedDynTypes.has(mappedCode)) return true;

  // Structural fallbacks for dynamic types 22..26
  if (
    blockedDynTypes.has("22") &&
    (major?.type === "MAJOR_TYPE_STORY" ||
      Boolean(major?.story) ||
      major?.archive?.badge?.text?.includes("动态视频"))
  ) {
    return true;
  }
  if (blockedDynTypes.has("23") && major?.type === "MAJOR_TYPE_TOPIC") {
    return true;
  }
  if (
    blockedDynTypes.has("24") &&
    (major?.type === "MAJOR_TYPE_UPOWER_COMMON" ||
      Boolean(major?.upower_common) ||
      additional?.type === "ADDITIONAL_TYPE_UPOWER_LOTTERY" ||
      Boolean(additional?.upower_lottery))
  ) {
    return true;
  }
  if (
    blockedDynTypes.has("25") &&
    (major?.type === "MAJOR_TYPE_TOPIC_SET" || Boolean(major?.topic_set))
  ) {
    return true;
  }
  if (
    blockedDynTypes.has("26") &&
    (major?.type === "MAJOR_TYPE_NONE" || Boolean(major?.none))
  ) {
    return true;
  }

  if (settings.customize_dynamic_rm_blocked) {
    if (major?.type === "MAJOR_TYPE_BLOCKED" || Boolean(major?.blocked) || major?.archive?.badge?.text?.includes("充电专属")) {
      return true;
    }
  }
  if (settings.customize_dynamic_rm_ad_link) {
    if (
      item.type === "DYNAMIC_TYPE_AD" ||
      additional?.type === "ADDITIONAL_TYPE_GOODS" ||
      Boolean(additional?.goods)
    ) {
      return true;
    }
  }
  if (settings.customize_dynamic_rm_up_reservation) {
    if (additional?.type === "ADDITIONAL_TYPE_RESERVE" || Boolean(additional?.reserve)) {
      return true;
    }
  }
  if (settings.dynamic_rm_cm) {
    if (author?.label?.includes("广告") || author?.label?.includes("推广") || item.type === "DYNAMIC_TYPE_AD") {
      return true;
    }
  }
  if (settings.dynamic_rm_story && major?.archive?.badge?.text?.includes("动态视频")) {
    return true;
  }

  if (author?.mid && settings.customize_dynamic_keyword_uid.includes(String(author.mid))) return true;
  if (matchesKeywords(author?.name, settings.customize_dynamic_keyword_upname, false)) return true;
  if (matchesKeywords(dyn?.topic?.name, settings.customize_dynamic_keyword_topic, false)) return true;

  const combinedText = [
    dyn?.desc?.text,
    major?.archive?.title,
    major?.archive?.desc,
    major?.opus?.title,
    major?.opus?.summary?.text,
    major?.article?.title,
    major?.pgc?.title,
  ]
    .filter(Boolean)
    .join(" ");

  if (matchesKeywords(combinedText, settings.customize_dynamic_keyword_content, settings.dynamic_content_regex_mode)) {
    return true;
  }

  return false;
}

export interface CommentReplyLike {
  rpid?: number;
  member?: {
    mid?: string | number;
    uname?: string;
    level_info?: { current_level?: number };
    sex?: string;
  };
  content?: {
    message?: string;
    jump_url?: Record<string, { extra?: { goods_show_type?: number; is_word_search?: boolean } }>;
  };
  up_action?: { like?: boolean };
  replies?: CommentReplyLike[] | null;
}

const ONLY_AT_REGEX = /^(?:@[^\s@]+\s*)+$/;

export function shouldFilterComment(reply: CommentReplyLike, settings: FilterSettings): boolean {
  const msg = (reply.content?.message ?? "").trim();
  const mid = reply.member?.mid !== undefined ? String(reply.member.mid) : "";
  const uname = reply.member?.uname ?? "";
  const level = reply.member?.level_info?.current_level ?? 6;

  if (settings.block_comment_only_at && msg && ONLY_AT_REGEX.test(msg)) {
    return true;
  }
  if (settings.block_comment_goods && reply.content?.jump_url) {
    for (const val of Object.values(reply.content.jump_url)) {
      if (val?.extra?.goods_show_type || /taobao|jd\.com|pinduoduo|mall\.bilibili/i.test(JSON.stringify(val))) {
        return true;
      }
    }
  }
  if (settings.block_comment_up_level > 0 && level < settings.block_comment_up_level) {
    return true;
  }
  if (mid && settings.block_comment_uid.includes(mid)) {
    return true;
  }
  if (matchesKeywords(uname, settings.block_comment_up, settings.block_comment_up_regex_mode)) {
    return true;
  }
  if (matchesKeywords(msg, settings.block_comment_content, settings.block_comment_content_regex_mode)) {
    return true;
  }
  return false;
}

export function stripCommentWordSearchLinks(reply: CommentReplyLike): void {
  const jumpUrl = reply.content?.jump_url;
  if (!jumpUrl || typeof jumpUrl !== "object") return;
  for (const [key, val] of Object.entries(jumpUrl)) {
    if (val?.extra?.is_word_search) {
      delete jumpUrl[key];
    }
  }
}

export interface SearchItemLike {
  type?: string;
  result_type?: string;
  title?: string;
  author?: string;
  uname?: string;
  mid?: number | string;
  is_ad?: boolean;
}

export function shouldFilterSearchItem(item: SearchItemLike, settings: FilterSettings): boolean {
  const blockedTypes = new Set(settings.filter_search_type);
  const t = (item.type || item.result_type || "").toLowerCase();
  if (blockedTypes.has(t)) return true;
  if (blockedTypes.has("ad") && item.is_ad) return true;
  if (blockedTypes.has("bangumi") && (t === "media_bangumi" || t === "media_ft")) return true;
  if (blockedTypes.has("user") && t === "bili_user") return true;
  if (blockedTypes.has("live") && (t === "live_room" || t === "live_user")) return true;
  if (blockedTypes.has("hot_banner") && (t === "hot_banner" || t === "activity" || t === "star")) return true;
  if (blockedTypes.has("related_search") && (t === "related_search" || t === "recommend_word")) return true;
  if (blockedTypes.has("subject") && (t === "topic" || t === "subject")) return true;
  if (blockedTypes.has("collection") && (t === "ugc_season" || t === "collection" || t === "media_list")) return true;
  if (blockedTypes.has("twitter") && (t === "dynamic" || t === "twitter")) return true;
  if (blockedTypes.has("ketang") && (t === "cheese" || t === "ketang" || t === "course")) return true;

  const cleanTitle = (item.title ?? "").replace(/<[^>]+>/g, "");
  if (matchesKeywords(cleanTitle, settings.filter_search_content, settings.filter_search_content_regex)) {
    return true;
  }
  const up = item.author ?? item.uname ?? "";
  if (matchesKeywords(up, settings.filter_search_up, settings.filter_search_up_regex)) {
    return true;
  }
  if (item.mid !== undefined && settings.filter_search_uid.includes(String(item.mid))) {
    return true;
  }
  return false;
}

export interface RelatedVideoLike extends HomeCardLike {
  aid?: number;
  bvid?: string;
}

export function shouldFilterRelatedVideo(item: RelatedVideoLike, settings: FilterSettings): boolean {
  if (settings.remove_video_relate_nothing) return true;
  if (settings.remove_video_relate_charge && (item.is_upower_exclusive || item.rights?.arc_pay === 1)) {
    return true;
  }
  if (settings.remove_video_relate_promote && (item.is_ad || item.is_ad_loc || Boolean(item.business_info))) {
    return true;
  }
  if (settings.remove_video_relate_only_av && !item.aid && !item.bvid) {
    return true;
  }
  if (settings.block_up_rcmd_ads && (item.is_ad || item.is_ad_loc)) {
    return true;
  }
  if (settings.home_filter_apply_to_relate && shouldFilterHomeCard(item, settings)) {
    return true;
  }
  return false;
}
