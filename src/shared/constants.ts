export interface LabeledOption {
  value: string;
  label: string;
  summary?: string;
}

export const SECRET_UNLOCK_KEYWORDS = ["蒙古上单", "hidden"] as const;

export const QUALITY_OPTIONS: LabeledOption[] = [
  { value: "0", label: "默认" },
  { value: "127", label: "8K 超高清" },
  { value: "126", label: "杜比视界" },
  { value: "125", label: "HDR 真彩" },
  { value: "120", label: "4K 超清" },
  { value: "116", label: "1080P 60帧" },
  { value: "112", label: "1080P 高码率" },
  { value: "80", label: "1080P 高清" },
  { value: "74", label: "720P 60帧" },
  { value: "64", label: "720P 高清" },
  { value: "32", label: "480P 清晰" },
  { value: "16", label: "360P 流畅" },
  { value: "6", label: "240P 极速" },
];

export const UPOS_SERVERS: LabeledOption[] = [
  { value: "$1", label: "不替换（自动去 PCDN）" },
  { value: "upos-sz-mirrorali.bilivideo.com", label: "ali（阿里）" },
  { value: "upos-sz-mirroralib.bilivideo.com", label: "alib（阿里）" },
  { value: "upos-sz-mirroralio1.bilivideo.com", label: "alio1（阿里）" },
  { value: "upos-sz-mirrorbos.bilivideo.com", label: "bos（百度）" },
  { value: "upos-sz-mirrorcos.bilivideo.com", label: "cos（腾讯）" },
  { value: "upos-sz-mirrorcosb.bilivideo.com", label: "cosb（腾讯）" },
  { value: "upos-sz-mirrorcoso1.bilivideo.com", label: "coso1（腾讯）" },
  { value: "upos-sz-mirrorhw.bilivideo.com", label: "hw（华为）" },
  { value: "upos-sz-mirrorhwb.bilivideo.com", label: "hwb（华为）" },
  { value: "upos-sz-mirrorhwo1.bilivideo.com", label: "hwo1（华为）" },
  { value: "upos-sz-mirror08c.bilivideo.com", label: "08c（华为）" },
  { value: "upos-sz-mirror08h.bilivideo.com", label: "08h（华为）" },
  { value: "upos-sz-mirror08ct.bilivideo.com", label: "08ct（华为）" },
  { value: "upos-tf-all-hw.bilivideo.com", label: "tf_hw（华为）" },
  { value: "upos-tf-all-tx.bilivideo.com", label: "tf_tx（腾讯）" },
  { value: "upos-hz-mirrorakam.akamaized.net", label: "akamai（Akamai海外）" },
  { value: "upos-sz-mirroraliov.bilivideo.com", label: "aliov（阿里海外）" },
  { value: "upos-sz-mirrorcosov.bilivideo.com", label: "cosov（腾讯海外）" },
  { value: "upos-sz-mirrorhwov.bilivideo.com", label: "hwov（华为海外）" },
  { value: "cn-hk-eq-bcache-01.bilivideo.com", label: "hk_bcache（Bilibili海外）" },
];

export const DEFAULT_UPOS_MIRROR_POOL = [
  "upos-sz-mirrorali.bilivideo.com",
  "upos-sz-mirrorcos.bilivideo.com",
  "upos-sz-mirror08c.bilivideo.com",
  "upos-sz-mirrorbos.bilivideo.com",
];

export const BSB_DEFAULT_PRIMARY = "https://bsb.prts.cc";
export const BSB_DEFAULT_BACKUP = "https://bsb.mugendaimewtype.com";

export const BSB_SERVER_MIRRORS: LabeledOption[] = [
  { value: "https://bsb.prts.cc", label: "官方主服 (SG) — bsb.prts.cc" },
  { value: "https://bsb.mugendaimewtype.com", label: "官方备服 (CF) — bsb.mugendaimewtype.com" },
  { value: "https://bili.vps-hz2-ali.wzjer.com", label: "国内杭州镜像 — bili.vps-hz2-ali.wzjer.com" },
  { value: "https://eo.bsb.9612306.xyz", label: "EdgeOne 镜像 1 — eo.bsb.9612306.xyz" },
  { value: "https://bsb.nkbe.top", label: "EdgeOne 镜像 2 — bsb.nkbe.top" },
  { value: "https://bsb.nekoha149.dpdns.org", label: "香港镜像 — bsb.nekoha149.dpdns.org" },
];

export type SponsorSkipAction = "auto_skip" | "manual_skip" | "highlight" | "ignore";

export interface SponsorCategoryMeta {
  key: string;
  label: string;
  defaultColor: string;
  defaultAction: SponsorSkipAction;
}

export const SPONSOR_CATEGORIES: SponsorCategoryMeta[] = [
  { key: "sponsor", label: "赞助广告（恰饭）", defaultColor: "#00d400", defaultAction: "auto_skip" },
  { key: "selfpromo", label: "无偿/自我推广", defaultColor: "#ffff00", defaultAction: "manual_skip" },
  { key: "interaction", label: "三连/订阅提醒", defaultColor: "#cc00ff", defaultAction: "manual_skip" },
  { key: "poi_highlight", label: "精彩时刻", defaultColor: "#ff1684", defaultAction: "highlight" },
  { key: "intro", label: "开场动画/过场", defaultColor: "#00ffff", defaultAction: "manual_skip" },
  { key: "outro", label: "片尾/鸣谢", defaultColor: "#0202ed", defaultAction: "manual_skip" },
  { key: "preview", label: "预告/回顾", defaultColor: "#008fd6", defaultAction: "manual_skip" },
  { key: "filler", label: "填充/切题外话", defaultColor: "#7300ff", defaultAction: "ignore" },
  { key: "exclusive_access", label: "独家/闲聊", defaultColor: "#008a5c", defaultAction: "ignore" },
  { key: "music_offtopic", label: "非音乐部分", defaultColor: "#ff9900", defaultAction: "manual_skip" },
];

export const HOME_RECOMMEND_TYPES: LabeledOption[] = [
  { value: "advertisement", label: "广告", summary: "包含轮播图的广告" },
  { value: "game", label: "游戏" },
  { value: "banner", label: "轮播图" },
  { value: "notify", label: "通知", summary: "追番更新、活动提示" },
  { value: "article", label: "文章" },
  { value: "picture", label: "动态", summary: "一般带有图文标签" },
  { value: "vertical", label: "竖屏视频" },
  { value: "live", label: "直播" },
  { value: "inline", label: "内联视频" },
  { value: "bangumi", label: "PGC 内容", summary: "番剧、电影、电视剧、纪录片" },
  { value: "course", label: "课堂" },
  { value: "comic", label: "漫画" },
  { value: "cannot_play", label: "无权查看视频", summary: "例如充电专属" },
  { value: "large_cover", label: "大卡" },
  { value: "middle_cover", label: "中卡" },
  { value: "small_cover", label: "小卡" },
];

export const DYNAMIC_TYPES: LabeledOption[] = [
  { value: "1", label: "转发" },
  { value: "2", label: "投稿视频" },
  { value: "3", label: "番剧、电影等" },
  { value: "4", label: "付费内容 1" },
  { value: "14", label: "付费内容 2" },
  { value: "5", label: "折叠" },
  { value: "6", label: "文字" },
  { value: "7", label: "图文" },
  { value: "8", label: "文章" },
  { value: "9", label: "音频" },
  { value: "10", label: "通用 方形" },
  { value: "11", label: "通用 竖形" },
  { value: "12", label: "直播" },
  { value: "13", label: "播放列表" },
  { value: "15", label: "广告" },
  { value: "16", label: "小程序" },
  { value: "17", label: "订阅" },
  { value: "21", label: "新订阅" },
  { value: "18", label: "直播推荐" },
  { value: "19", label: "横幅", summary: "你可能感兴趣的UP主" },
  { value: "20", label: "合集" },
  { value: "22", label: "故事" },
  { value: "23", label: "话题推荐" },
  { value: "24", label: "付费更新" },
  { value: "25", label: "话题集合" },
  { value: "26", label: "通知" },
];

export const LIVE_POPUP_TYPES: LabeledOption[] = [
  { value: "shoppingCard", label: "购物卡片" },
  { value: "shoppingSelected", label: "购物精选" },
  { value: "follow", label: "关注提醒" },
  { value: "reserve", label: "直播预约" },
  { value: "gift", label: "投喂支持" },
  { value: "banner", label: "滚动横幅" },
  { value: "task", label: "电池任务" },
  { value: "gotoBuy", label: "正在去买" },
  { value: "giftStar", label: "礼物星球" },
  { value: "playTogether", label: "主播帮玩" },
  { value: "plusOne", label: "各种+1" },
  { value: "wish", label: "心愿助力" },
  { value: "qoe", label: "直播效果打分" },
];

export const VIDEO_POPUP_TYPES: LabeledOption[] = [
  { value: "vote", label: "投票弹幕" },
  { value: "attention", label: "三连关注弹幕" },
  { value: "grade", label: "评分弹幕" },
  { value: "gradeSummary", label: "评分总结弹幕" },
  { value: "link", label: "关联视频弹幕" },
  { value: "other", label: "其它", summary: "云视听小电视、免流引导、投资UP主、跳转应用等" },
];

export const SPACE_MODULE_TYPES: LabeledOption[] = [
  { value: "tab.home", label: "分页：主页" },
  { value: "tab.dynamic", label: "分页：动态" },
  { value: "tab.contribute", label: "分页：投稿" },
  { value: "tab.shop", label: "分页：商品" },
  { value: "tab.bangumi", label: "分页：追番" },
  { value: "tab.cheese", label: "分页：课堂" },
  { value: "liveEntry", label: "直播" },
  { value: "chargeResult", label: "充电" },
  { value: "guard", label: "大航海" },
  { value: "adV2", label: "推广橱窗" },
  { value: "archiveVideo", label: "视频" },
  { value: "article", label: "专栏" },
  { value: "audio", label: "音频" },
  { value: "season", label: "最近追番" },
  { value: "coinVideo", label: "最近投币" },
  { value: "recommendVideo", label: "最近点赞" },
  { value: "followComicList", label: "最近追漫" },
  { value: "spaceGame", label: "玩的游戏（1.28.7 新增）" },
  { value: "cheeseVideo", label: "课堂" },
  { value: "fansDress", label: "粉丝装扮" },
  { value: "favoriteBox", label: "收藏夹" },
  { value: "comicList", label: "漫画列表" },
  { value: "ugcSeasonList", label: "视频合集列表" },
  { value: "contractResource", label: "数字藏品展现" },
  { value: "nftShowModule", label: "NFT头像" },
];

export const SEARCH_PURIFY_TYPES: LabeledOption[] = [
  { value: "words", label: "默认关键词" },
  { value: "trending", label: "热搜" },
  { value: "recommend", label: "发现 / 推荐词" },
];

export const SEARCH_RESULT_TYPES: LabeledOption[] = [
  { value: "hot_banner", label: "热搜横幅" },
  { value: "video", label: "投稿视频" },
  { value: "related_search", label: "相关搜索" },
  { value: "game", label: "游戏" },
  { value: "user", label: "UP主" },
  { value: "ad", label: "广告" },
  { value: "comic", label: "漫画" },
  { value: "channel", label: "频道" },
  { value: "bangumi", label: "番剧" },
  { value: "subject", label: "话题" },
  { value: "collection", label: "合集" },
  { value: "article", label: "专栏" },
  { value: "twitter", label: "动态" },
  { value: "live", label: "直播" },
  { value: "ketang", label: "课堂" },
];

export const BLOCK_FOLLOW_BUTTON_TYPES: LabeledOption[] = [
  { value: "comment", label: "评论" },
  { value: "dynamic", label: "动态" },
];

export type AiResponseFormatMode = "auto" | "json_schema" | "json_object" | "off";

export interface AiProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  responseFormat: AiResponseFormatMode;
}

export interface AiProviderConfigs {
  selectedId: string;
  providers: AiProviderConfig[];
}

export const DEFAULT_AI_PROVIDER_CONFIGS: AiProviderConfigs = {
  selectedId: "deepseek",
  providers: [
    {
      id: "deepseek",
      name: "DeepSeek",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "",
      model: "deepseek-chat",
      responseFormat: "json_object",
    },
    {
      id: "openai",
      name: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      model: "gpt-4o-mini",
      responseFormat: "json_object",
    },
    {
      id: "gemini",
      name: "Gemini (OpenAI 兼容)",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: "",
      model: "gemini-2.5-flash",
      responseFormat: "json_object",
    },
    {
      id: "custom",
      name: "自定义 OpenAI 兼容接口",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "",
      responseFormat: "auto",
    },
  ],
};

export const ALLOWED_ARIA2_MEDIA_HOST_SUFFIXES = [
  ".bilivideo.com",
  ".bilivideo.cn",
  ".akamaized.net",
  ".hdslb.com",
] as const;

export const DEFAULT_AI_SUBTITLE_PROMPT =
  "请结合视频主标题和分 P 或剧集标题理解语境，将外文字幕翻译为自然、简洁的简体中文。\n" +
  "统一人名、术语和专有名词的译法，保留原意、语气与称谓，不要添加解释，也不要自行合并或拆分字幕。";
