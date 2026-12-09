import {
  AiProviderConfigs,
  BSB_DEFAULT_BACKUP,
  BSB_DEFAULT_PRIMARY,
  DEFAULT_AI_PROVIDER_CONFIGS,
  DEFAULT_AI_SUBTITLE_PROMPT,
  SPONSOR_CATEGORIES,
  SponsorSkipAction,
} from "./constants.js";

export type ExternalDownloaderMode = "uri" | "aria2" | "copy_cmd";
export type AreaUnlockMode = "http_proxy" | "pac" | "both";
export type AreaCode = "cn" | "hk" | "tw" | "th";
export type AiSbMode = "off" | "fallback" | "always";
export type SubtitleTranslateServer = "microsoft" | "google" | "ai";

export interface RoamingSettings {
  // Meta & Debug
  debug: boolean;
  hidden_unlocked: boolean;

  // =========================================================================
  // 1. 播放器（含扩展功能 1：方案 2 去 PCDN + UPOS 优选 + 方案 1 多 UPOS 滑窗预取）
  // =========================================================================
  ext_mt_stream_enabled: boolean; // 方案 1：纯 JS fetch/XHR 并发滑窗预取
  ext_mt_stream_threads: number; // 2..12，默认 6
  ext_mt_stream_chunk_kb: number; // 256 / 512 / 1024，默认 512
  ext_mt_multi_upos: boolean; // 跨 UPOS 镜像域名轮询破单 TCP 限速
  ext_strip_pcdn: boolean; // 方案 2：屏蔽 PCDN (szbdyd / mcdn / IP节点)
  ext_auto_cdn_failover: boolean; // 方案 2：卡顿/403/5xx 自动切备用 UPOS
  upos_host: string; // "$1" 表示不替换，或具体 UPOS 域名

  full_screen_quality: string; // "0" | "127" | "126" | "125" | "120" | "116" | "112" | "80" ...
  prefer_hires: boolean;
  remember_lossless_setting: boolean;
  default_playback_speed: number; // 0 表示默认
  remember_playback_speed: boolean;
  selected_playback_speed: number;
  long_press_playback_speed: number; // 0 表示默认（长按空格倍速）
  playback_speed_override: string; // 空格分隔，如 "3 2 1.5 1.25 1 0.75 0.5"
  disable_player_long_press: boolean;
  disable_segmented_section: boolean;
  disable_auto_next_play: boolean;
  disable_p2p_upload: boolean;
  no_colorful_danmaku: boolean;

  // 字幕（含扩展功能 3：AI API 字幕翻译）
  auto_generate_subtitle: boolean;
  auto_select_ai_subtitle: boolean;
  add_close_subtitle: boolean;
  subtitle_translate_server: SubtitleTranslateServer;
  subtitle_import_save: boolean;
  custom_subtitle: boolean;
  subtitle_remove_bg: boolean;
  subtitle_bold: boolean;
  subtitle_font_size: number; // 0 表示默认，否则 px
  subtitle_font_color2: string; // AARRGGBB 或 #RRGGBB
  subtitle_stroke_color: string;
  subtitle_stroke_width: number;
  subtitle_offset: number; // px，正上负下

  // =========================================================================
  // 2. 首页
  // =========================================================================
  customize_home_recommend: string[];
  home_filter_apply_to_relate: boolean;
  home_filter_apply_to_popular: boolean;
  hide_low_play_count_recommend_limit: number;
  hide_short_duration_recommend_limit: number;
  hide_long_duration_recommend_limit: number;
  home_filter_keywords_title: string[];
  home_filter_title_regex_mode: boolean;
  home_filter_keywords_reason: string[];
  home_filter_reason_regex_mode: boolean;
  home_filter_keywords_uid: string[];
  home_filter_keywords_up: string[];
  home_filter_up_regex_mode: boolean;
  home_filter_keywords_category: string[];
  home_filter_keywords_channel: string[];
  disable_auto_refresh: boolean;
  purify_game: boolean;
  block_top_activity: boolean;
  block_recommend_guidance: boolean;
  block_popular_top_entrance: boolean;
  block_popular_topic_list: boolean;
  block_popular_rcmd_up: boolean;
  block_popular_live: boolean;

  // =========================================================================
  // 3. 动态页
  // =========================================================================
  prefer_video_tab: boolean;
  customize_dynamic_all_rm_topic: boolean;
  customize_dynamic_all_rm_up: boolean;
  customize_dynamic_video_rm_up: boolean;
  filter_apply_to_video: boolean;
  customize_dynamic_rm_blocked: boolean;
  customize_dynamic_rm_ad_link: boolean;
  customize_dynamic_rm_up_reservation: boolean;
  dynamic_rm_cm: boolean;
  dynamic_rm_story: boolean;
  customize_dynamic_type: string[];
  customize_dynamic_keyword_content: string[];
  dynamic_content_regex_mode: boolean;
  customize_dynamic_keyword_upname: string[];
  customize_dynamic_keyword_uid: string[];
  customize_dynamic_keyword_topic: string[];

  // =========================================================================
  // 4. 直播间
  // =========================================================================
  default_max_qn: boolean;
  remove_live_mask: boolean;
  remove_live_watermark: boolean;
  disable_live_room_double_click: boolean;
  purify_live_popups: string[];
  live_no_block: boolean;

  // =========================================================================
  // 5. 视频详情页（含扩展功能 2：外部视频下载器桌面端适配）
  // =========================================================================
  external_downloader: boolean;
  external_downloader_mode: ExternalDownloaderMode; // "uri" | "aria2" | "copy_cmd"
  external_downloader_uri_template: string; // 如 "motrix://new-task?url={encodedUrl}" / "bbdown://{url}"
  external_downloader_cmd_template: string; // 如 'BBDown "{url}"' 或 'yt-dlp "{url}"'
  external_downloader_aria2_rpc: string; // 默认 "http://127.0.0.1:6800/jsonrpc"
  external_downloader_aria2_secret: string;
  external_downloader_direct: boolean; // 跳过确认弹窗直接调用

  auto_like: boolean;
  play_arc_conf: boolean;
  remove_video_popups: string[];
  time_airborne: boolean;
  block_word_search: boolean;
  block_comment_guide: boolean;
  block_video_comment: boolean;
  block_up_rcmd_ads: boolean;
  block_bangumi_page_ads: boolean;
  block_pause_ads: boolean;
  remove_video_relate_promote: boolean;
  remove_video_relate_only_av: boolean;
  remove_video_relate_nothing: boolean;
  remove_video_relate_charge: boolean;
  disable_auto_select: boolean;
  disable_auto_subscribe: boolean;
  block_dm_feedback: boolean;
  block_fan_guide: boolean;
  remove_elec_button: boolean;
  block_live_order: boolean;
  block_activity_tab: boolean;
  block_comment_only_at: boolean;
  block_comment_goods: boolean;
  block_comment_uid: string[];
  block_comment_up: string[];
  block_comment_up_regex_mode: boolean;
  block_comment_content: string[];
  block_comment_content_regex_mode: boolean;
  block_comment_up_level: number;
  check_comment: boolean;
  comment_show_gender: boolean;
  save_comment_image: boolean;

  // =========================================================================
  // 6. 用户空间页（1.28.7 适配新版空间，含屏蔽「玩的游戏」）
  // =========================================================================
  fix_space: boolean;
  customize_space: string[];
  ignore_blacklist: boolean;
  uid_copy_no_prefix: boolean;

  // =========================================================================
  // 7. 搜索页
  // =========================================================================
  purify_search_types: string[];
  search_area_bangumi: boolean;
  search_area_movie: boolean;
  filter_search_type: string[];
  filter_search_content: string[];
  filter_search_content_regex: boolean;
  filter_search_up: string[];
  filter_search_up_regex: boolean;
  filter_search_uid: string[];

  // =========================================================================
  // 8. 【隐藏分区】解锁地区限制（3A 双模式：分地区 HTTP 解析反代 + 可选 PAC 分流）
  // =========================================================================
  main_func: boolean; // 解锁地区限制总开关
  area_unlock_mode: AreaUnlockMode;
  cn_server: string;
  hk_server: string;
  tw_server: string;
  th_server: string;
  area_pac_enabled: boolean; // 可选 chrome.proxy PAC 分流开关（默认 false）
  area_pac_active_region: AreaCode; // 当前 PAC 路由目标地区
  area_pac_hk_proxy: string; // 如 "http://127.0.0.1:17891"
  area_pac_tw_proxy: string; // 如 "http://127.0.0.1:17892"
  area_pac_th_proxy: string; // 如 "http://127.0.0.1:17893"
  area_pac_cn_proxy: string; // 默认留空直连
  allow_download: boolean;
  save_th_history: boolean;

  // =========================================================================
  // 9. 【隐藏分区】空降助手 / SponsorBlock（1.28.7 Re:BSB + 扩展功能 5：AI 本地空降兜底）
  // =========================================================================
  sb_enabled: boolean;
  sb_server: string;
  sb_backup_server: string;
  sb_disable_pgc: boolean;
  sb_show_vote: boolean;
  sb_hide_skip_btn: boolean;
  sb_auto_skip_toast: boolean;
  sb_show_net_duration: boolean;
  sb_min_segment_duration: number;
  sb_category_actions: Record<string, SponsorSkipAction>;
  sb_category_colors: Record<string, string>;

  // 扩展功能 5：AI 字幕本地空降兜底
  ext_ai_sb_mode: AiSbMode; // "off" | "fallback" | "always"
  ext_ai_sb_categories: string; // CSV: "sponsor,selfpromo,interaction"
  ext_ai_sb_toast: boolean;

  // =========================================================================
  // 10. AI 设置中心（漫游 1.28.7 内置 AISettingsFragment）
  // =========================================================================
  ai_provider_configs: AiProviderConfigs;
  ai_subtitle_translation_prompt: string;
  ai_video_filter_enabled: boolean;
  ai_video_filter_prompt: string;

  // =========================================================================
  // 11. 杂项（含扩展功能 4：大会员每月 5B 币自动充电）
  // =========================================================================
  ext_auto_charge_5b_enabled: boolean;
  ext_auto_charge_5b_uid: string;
  ext_auto_charge_5b_uname: string;
  ext_auto_charge_5b_last_log: string;

  auto_receive_coupon: boolean;
  purify_share: boolean;
  enable_av: boolean;
  disable_avif: boolean;
  disallow_collect_privacy_info: boolean;
  teenagers_mode_dialog: boolean;
  block_follow_button: string[];
  text_fold_comment_max_lines: number;
  text_fold_dyn_max_lines: number;
  comment_copy_enhance: boolean;
  number_format: boolean;
  custom_theme: boolean;
  biliroaming_custom_color: string; // "#fb7299" 等
}

function buildDefaultCategoryActions(): Record<string, SponsorSkipAction> {
  const map: Record<string, SponsorSkipAction> = {};
  for (const c of SPONSOR_CATEGORIES) {
    map[c.key] = c.defaultAction;
  }
  return map;
}

function buildDefaultCategoryColors(): Record<string, string> {
  const map: Record<string, string> = {};
  for (const c of SPONSOR_CATEGORIES) {
    map[c.key] = c.defaultColor;
  }
  return map;
}

export const DEFAULT_SETTINGS: RoamingSettings = {
  debug: false,
  hidden_unlocked: false,

  // 1. 播放器 + 方案 1 & 2
  ext_mt_stream_enabled: true,
  ext_mt_stream_threads: 6,
  ext_mt_stream_chunk_kb: 512,
  ext_mt_multi_upos: true,
  ext_strip_pcdn: true,
  ext_auto_cdn_failover: true,
  upos_host: "$1",

  full_screen_quality: "0",
  prefer_hires: false,
  remember_lossless_setting: false,
  default_playback_speed: 0,
  remember_playback_speed: false,
  selected_playback_speed: 1,
  long_press_playback_speed: 0,
  playback_speed_override: "",
  disable_player_long_press: false,
  disable_segmented_section: false,
  disable_auto_next_play: false,
  disable_p2p_upload: true,
  no_colorful_danmaku: false,

  auto_generate_subtitle: false,
  auto_select_ai_subtitle: false,
  add_close_subtitle: false,
  subtitle_translate_server: "microsoft",
  subtitle_import_save: true,
  custom_subtitle: false,
  subtitle_remove_bg: true,
  subtitle_bold: true,
  subtitle_font_size: 0,
  subtitle_font_color2: "#FFFFFF",
  subtitle_stroke_color: "#000000",
  subtitle_stroke_width: 3,
  subtitle_offset: 0,

  // 2. 首页
  customize_home_recommend: [],
  home_filter_apply_to_relate: false,
  home_filter_apply_to_popular: false,
  hide_low_play_count_recommend_limit: 0,
  hide_short_duration_recommend_limit: 0,
  hide_long_duration_recommend_limit: 0,
  home_filter_keywords_title: [],
  home_filter_title_regex_mode: false,
  home_filter_keywords_reason: [],
  home_filter_reason_regex_mode: false,
  home_filter_keywords_uid: [],
  home_filter_keywords_up: [],
  home_filter_up_regex_mode: false,
  home_filter_keywords_category: [],
  home_filter_keywords_channel: [],
  disable_auto_refresh: false,
  purify_game: false,
  block_top_activity: false,
  block_recommend_guidance: false,
  block_popular_top_entrance: false,
  block_popular_topic_list: false,
  block_popular_rcmd_up: false,
  block_popular_live: false,

  // 3. 动态页
  prefer_video_tab: false,
  customize_dynamic_all_rm_topic: false,
  customize_dynamic_all_rm_up: false,
  customize_dynamic_video_rm_up: false,
  filter_apply_to_video: false,
  customize_dynamic_rm_blocked: false,
  customize_dynamic_rm_ad_link: false,
  customize_dynamic_rm_up_reservation: false,
  dynamic_rm_cm: false,
  dynamic_rm_story: false,
  customize_dynamic_type: [],
  customize_dynamic_keyword_content: [],
  dynamic_content_regex_mode: false,
  customize_dynamic_keyword_upname: [],
  customize_dynamic_keyword_uid: [],
  customize_dynamic_keyword_topic: [],

  // 4. 直播间
  default_max_qn: false,
  remove_live_mask: false,
  remove_live_watermark: false,
  disable_live_room_double_click: false,
  purify_live_popups: [],
  live_no_block: false,

  // 5. 视频详情页 + 外部下载器
  external_downloader: true,
  external_downloader_mode: "copy_cmd",
  external_downloader_uri_template: "motrix://new-task?url={encodedUrl}",
  external_downloader_cmd_template: 'BBDown "{url}"',
  external_downloader_aria2_rpc: "http://127.0.0.1:6800/jsonrpc",
  external_downloader_aria2_secret: "",
  external_downloader_direct: false,

  auto_like: false,
  play_arc_conf: false,
  remove_video_popups: [],
  time_airborne: false,
  block_word_search: false,
  block_comment_guide: false,
  block_video_comment: false,
  block_up_rcmd_ads: false,
  block_bangumi_page_ads: false,
  block_pause_ads: false,
  remove_video_relate_promote: false,
  remove_video_relate_only_av: false,
  remove_video_relate_nothing: false,
  remove_video_relate_charge: false,
  disable_auto_select: false,
  disable_auto_subscribe: false,
  block_dm_feedback: false,
  block_fan_guide: false,
  remove_elec_button: false,
  block_live_order: false,
  block_activity_tab: false,
  block_comment_only_at: false,
  block_comment_goods: false,
  block_comment_uid: [],
  block_comment_up: [],
  block_comment_up_regex_mode: false,
  block_comment_content: [],
  block_comment_content_regex_mode: false,
  block_comment_up_level: 0,
  check_comment: false,
  comment_show_gender: false,
  save_comment_image: false,

  // 6. 用户空间页
  fix_space: true,
  customize_space: [],
  ignore_blacklist: false,
  uid_copy_no_prefix: false,

  // 7. 搜索页
  purify_search_types: [],
  search_area_bangumi: false,
  search_area_movie: false,
  filter_search_type: [],
  filter_search_content: [],
  filter_search_content_regex: false,
  filter_search_up: [],
  filter_search_up_regex: false,
  filter_search_uid: [],

  // 8. 解锁地区限制（隐藏）
  main_func: false,
  area_unlock_mode: "http_proxy",
  cn_server: "",
  hk_server: "",
  tw_server: "",
  th_server: "",
  area_pac_enabled: false,
  area_pac_active_region: "hk",
  area_pac_hk_proxy: "http://127.0.0.1:17891",
  area_pac_tw_proxy: "http://127.0.0.1:17892",
  area_pac_th_proxy: "http://127.0.0.1:17893",
  area_pac_cn_proxy: "",
  allow_download: false,
  save_th_history: true,

  // 9. 空降助手（隐藏）+ AI 本地空降兜底
  sb_enabled: false,
  sb_server: BSB_DEFAULT_PRIMARY,
  sb_backup_server: BSB_DEFAULT_BACKUP,
  sb_disable_pgc: true,
  sb_show_vote: true,
  sb_hide_skip_btn: false,
  sb_auto_skip_toast: true,
  sb_show_net_duration: true,
  sb_min_segment_duration: 3,
  sb_category_actions: buildDefaultCategoryActions(),
  sb_category_colors: buildDefaultCategoryColors(),

  ext_ai_sb_mode: "fallback",
  ext_ai_sb_categories: "sponsor,selfpromo,interaction",
  ext_ai_sb_toast: true,

  // 10. AI 设置中心
  ai_provider_configs: structuredClone(DEFAULT_AI_PROVIDER_CONFIGS),
  ai_subtitle_translation_prompt: DEFAULT_AI_SUBTITLE_PROMPT,
  ai_video_filter_enabled: false,
  ai_video_filter_prompt: "",

  // 11. 杂项 + 5B 币自动充电
  ext_auto_charge_5b_enabled: false,
  ext_auto_charge_5b_uid: "",
  ext_auto_charge_5b_uname: "",
  ext_auto_charge_5b_last_log: "",

  auto_receive_coupon: false,
  purify_share: false,
  enable_av: false,
  disable_avif: false,
  disallow_collect_privacy_info: false,
  teenagers_mode_dialog: false,
  block_follow_button: [],
  text_fold_comment_max_lines: 0,
  text_fold_dyn_max_lines: 0,
  comment_copy_enhance: false,
  number_format: false,
  custom_theme: false,
  biliroaming_custom_color: "#fb7299",
};

export function normalizeSettings(partial: Partial<RoamingSettings> | null | undefined): RoamingSettings {
  const base: RoamingSettings = {
    ...structuredClone(DEFAULT_SETTINGS),
    ...(partial ?? {}),
  };

  // Clamp numeric ranges safely (matching ExtPrefs.java)
  base.ext_mt_stream_threads = Math.max(2, Math.min(12, Math.round(Number(base.ext_mt_stream_threads) || 6)));
  base.ext_mt_stream_chunk_kb = Math.max(128, Math.min(2048, Math.round(Number(base.ext_mt_stream_chunk_kb) || 512)));
  base.sb_min_segment_duration = Math.max(1, Math.min(60, Number(base.sb_min_segment_duration) || 3));

  if (!["off", "fallback", "always"].includes(base.ext_ai_sb_mode)) {
    base.ext_ai_sb_mode = "fallback";
  }
  if (!["microsoft", "google", "ai"].includes(base.subtitle_translate_server)) {
    base.subtitle_translate_server = "microsoft";
  }
  if (!base.sb_server?.trim()) {
    base.sb_server = BSB_DEFAULT_PRIMARY;
  }
  if (!base.sb_backup_server?.trim()) {
    base.sb_backup_server = BSB_DEFAULT_BACKUP;
  }

  // Deep merge maps so new categories are never missing
  base.sb_category_actions = {
    ...buildDefaultCategoryActions(),
    ...(partial?.sb_category_actions ?? {}),
  };
  base.sb_category_colors = {
    ...buildDefaultCategoryColors(),
    ...(partial?.sb_category_colors ?? {}),
  };

  if (!base.ai_provider_configs || !Array.isArray(base.ai_provider_configs.providers) || base.ai_provider_configs.providers.length === 0) {
    base.ai_provider_configs = structuredClone(DEFAULT_AI_PROVIDER_CONFIGS);
  }

  return base;
}

export type RedactedSettingKeys =
  | "ai_provider_configs"
  | "ai_subtitle_translation_prompt"
  | "ai_video_filter_prompt"
  | "external_downloader_aria2_rpc"
  | "external_downloader_aria2_secret"
  | "cn_server"
  | "hk_server"
  | "tw_server"
  | "th_server"
  | "area_pac_hk_proxy"
  | "area_pac_tw_proxy"
  | "area_pac_th_proxy"
  | "area_pac_cn_proxy"
  | "ext_auto_charge_5b_uid"
  | "ext_auto_charge_5b_uname"
  | "ext_auto_charge_5b_last_log";

export interface PublicPageSettings extends Omit<RoamingSettings, RedactedSettingKeys> {
  has_ai_configured: boolean;
  has_ai_video_filter_prompt: boolean;
  has_area_servers: boolean;
}

const REDACTED_KEYS: readonly RedactedSettingKeys[] = [
  "ai_provider_configs",
  "ai_subtitle_translation_prompt",
  "ai_video_filter_prompt",
  "external_downloader_aria2_rpc",
  "external_downloader_aria2_secret",
  "cn_server",
  "hk_server",
  "tw_server",
  "th_server",
  "area_pac_hk_proxy",
  "area_pac_tw_proxy",
  "area_pac_th_proxy",
  "area_pac_cn_proxy",
  "ext_auto_charge_5b_uid",
  "ext_auto_charge_5b_uname",
  "ext_auto_charge_5b_last_log",
];

function isLocalPrivateHttpEndpoint(raw: string): boolean {
  return /^http:\/\/(127\.0\.0\.1|localhost|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(raw.trim());
}

export function sanitizeSettingsForPage(raw: Partial<RoamingSettings> | RoamingSettings): PublicPageSettings {
  const s = normalizeSettings(raw);
  const active =
    s.ai_provider_configs.providers.find((p) => p.id === s.ai_provider_configs.selectedId) ??
    s.ai_provider_configs.providers[0];
  const hasAiConfigured = Boolean(
    active &&
      active.baseUrl?.trim() &&
      active.model?.trim() &&
      (active.apiKey?.trim() || isLocalPrivateHttpEndpoint(active.baseUrl))
  );

  const clone = { ...s } as Record<string, unknown>;
  for (const key of REDACTED_KEYS) {
    delete clone[key];
  }

  return {
    ...(clone as Omit<RoamingSettings, RedactedSettingKeys>),
    has_ai_configured: hasAiConfigured,
    has_ai_video_filter_prompt: Boolean(s.ai_video_filter_prompt?.trim()),
    has_area_servers: Boolean(
      s.cn_server?.trim() || s.hk_server?.trim() || s.tw_server?.trim() || s.th_server?.trim()
    ),
  };
}

export const STORAGE_KEY_SETTINGS = "biliroamingx_ext_settings_v1";
export const STORAGE_KEY_CHARGE_DONE_PREFIX = "ext_auto_charge_done_";
export const STORAGE_KEY_TH_HISTORY = "biliroamingx_th_history_v1";
export const STORAGE_KEY_AI_SB_CACHE = "biliroamingx_ai_sb_cache_v1";
export const STORAGE_KEY_DEBUG_LOGS = "biliroamingx_debug_logs_v1";
