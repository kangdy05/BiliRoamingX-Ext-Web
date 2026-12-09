/**
 * BiliRoamingX-Ext Web — Full Options / Settings Center
 * Faithfully mirrors modified BiliRoamingX (v1.28.7 + 5 extensions) across all Web-applicable sections.
 *
 * Hardened UX:
 * - Debounced input + change persistence AND live-input flush before Test/Verify/Apply/Run buttons
 * - Clicking sidebar tabs clears active search query cleanly
 * - Search hides unmatched group titles and auxiliary widgets cleanly
 * - Bidirectional sync between Re:BSB mirror preset <select> and custom server <input>
 * - UPOS Speed Test "Apply" preserves the speed table in-place
 * - step="any" on decimal number inputs + color picker synced with HEX input for theme color
 */

import {
  BLOCK_FOLLOW_BUTTON_TYPES,
  BSB_SERVER_MIRRORS,
  DEFAULT_AI_SUBTITLE_PROMPT,
  DYNAMIC_TYPES,
  HOME_RECOMMEND_TYPES,
  type LabeledOption,
  LIVE_POPUP_TYPES,
  QUALITY_OPTIONS,
  SEARCH_PURIFY_TYPES,
  SEARCH_RESULT_TYPES,
  SECRET_UNLOCK_KEYWORDS,
  SPACE_MODULE_TYPES,
  SPONSOR_CATEGORIES,
  type SponsorSkipAction,
  UPOS_SERVERS,
  VIDEO_POPUP_TYPES,
} from "../shared/constants.js";
import { resolveBiliRouteToWebUrl } from "../shared/bv-av.js";
import type { BgRequest, BgResponse, DebugLogEntry, SponsorSegment } from "../shared/messages.js";
import type { RoamingSettings } from "../shared/settings.js";

type SectionId =
  | "ext_hub"
  | "player"
  | "home"
  | "dynamic"
  | "live"
  | "video"
  | "space"
  | "search"
  | "area"
  | "sponsorblock"
  | "ai"
  | "misc"
  | "tools";

interface SectionMeta {
  id: SectionId;
  title: string;
  tag?: string;
  secret?: boolean;
}

const SECTIONS: SectionMeta[] = [
  { id: "ext_hub", title: "扩展增强总览", tag: "5项扩展" },
  { id: "player", title: "播放器与字幕", tag: "方案1+2" },
  { id: "home", title: "首页净化" },
  { id: "dynamic", title: "动态页净化" },
  { id: "live", title: "直播间净化" },
  { id: "video", title: "视频详情与下载" },
  { id: "space", title: "用户空间页", tag: "1.28.7" },
  { id: "search", title: "搜索页净化" },
  { id: "area", title: "解锁地区限制", tag: "隐藏", secret: true },
  { id: "sponsorblock", title: "空降助手 (Re:BSB+AI)", tag: "隐藏", secret: true },
  { id: "ai", title: "AI 设置中心", tag: "1.28.7" },
  { id: "misc", title: "杂项与自动充电" },
  { id: "tools", title: "工具 / 备份 / 日志" },
];

let settings!: RoamingSettings;
let activeSection: SectionId = "ext_hub";
let searchQuery = "";
let toastTimer: number | null = null;

function sendBg<T = unknown>(req: BgRequest): Promise<BgResponse<T>> {
  return chrome.runtime.sendMessage(req);
}

function toast(msg: string, ms = 3200): void {
  const el = document.getElementById("options-toast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.hidden = true;
  }, ms);
}

async function patchSettings(patch: Partial<RoamingSettings>, silent = false): Promise<void> {
  const res = await sendBg<RoamingSettings>({ type: "SAVE_SETTINGS", patch });
  if (res.ok && res.data) {
    settings = res.data;
    if (!silent) toast("设置已保存并实时生效", 1800);
  } else {
    toast(res.error || "保存失败", 3500);
  }
}

function isSearching(): boolean {
  return searchQuery.trim().length > 0;
}

// =========================================================================
// Reusable DOM Control Builders
// =========================================================================
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function makeCard(title: string, desc: string): HTMLElement {
  const card = el("section", "section-card");
  card.appendChild(el("h2", undefined, title));
  if (desc && !isSearching()) card.appendChild(el("p", "section-desc", desc));
  return card;
}

function makeGroupTitle(title: string): HTMLElement | null {
  if (isSearching()) return null;
  return el("div", "group-title", title);
}

function matchesSearch(label: string, summary = ""): boolean {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return true;
  return label.toLowerCase().includes(q) || summary.toLowerCase().includes(q);
}

function makeSwitchRow<K extends keyof RoamingSettings>(
  key: K,
  label: string,
  summary = "",
  onAfterSave?: (val: boolean) => void
): HTMLElement | null {
  if (!matchesSearch(label, summary)) return null;
  const row = el("div", "setting-row");
  const info = el("div", "setting-info");
  info.appendChild(el("div", "setting-label", label));
  if (summary) info.appendChild(el("div", "setting-summary", summary));

  const sw = el("label", "switch");
  const input = el("input");
  input.type = "checkbox";
  input.checked = Boolean(settings[key]);
  input.addEventListener("change", async () => {
    await patchSettings({ [key]: input.checked } as Partial<RoamingSettings>);
    onAfterSave?.(input.checked);
  });
  sw.append(input, el("span", "slider"));
  row.append(info, sw);
  return row;
}

function makeSelectRow<K extends keyof RoamingSettings>(
  key: K,
  label: string,
  options: Array<{ value: string; label: string }>,
  summary = "",
  asNumber = false,
  onAfterSave?: (val: string) => void,
  selectId?: string
): HTMLElement | null {
  if (!matchesSearch(label, summary)) return null;
  const row = el("div", "setting-row");
  const info = el("div", "setting-info");
  info.appendChild(el("div", "setting-label", label));
  if (summary) info.appendChild(el("div", "setting-summary", summary));

  const sel = el("select", "w-md");
  if (selectId) sel.id = selectId;
  for (const opt of options) {
    const o = el("option", undefined, opt.label);
    o.value = opt.value;
    if (String(settings[key]) === opt.value) o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener("change", async () => {
    const val = asNumber ? Number(sel.value) : sel.value;
    await patchSettings({ [key]: val } as Partial<RoamingSettings>);
    onAfterSave?.(sel.value);
  });
  row.append(info, sel);
  return row;
}

function makeTextRow<K extends keyof RoamingSettings>(
  key: K,
  label: string,
  summary = "",
  placeholder = "",
  inputType: "text" | "number" | "password" = "text",
  opts?: { step?: string; inputId?: string; onAfterSave?: (val: string) => void }
): HTMLElement | null {
  if (!matchesSearch(label, summary)) return null;
  const row = el("div", "setting-row");
  const info = el("div", "setting-info");
  info.appendChild(el("div", "setting-label", label));
  if (summary) info.appendChild(el("div", "setting-summary", summary));

  const inp = el("input", inputType === "number" ? "w-sm" : "w-md");
  inp.type = inputType;
  if (inputType === "number") inp.step = opts?.step ?? "any";
  if (opts?.inputId) inp.id = opts.inputId;
  inp.placeholder = placeholder;
  inp.value = String(settings[key] ?? "");

  let debounceTimer: number | null = null;
  const commit = async (silent: boolean) => {
    const val = inputType === "number" ? Number(inp.value || 0) : inp.value.trim();
    await patchSettings({ [key]: val } as Partial<RoamingSettings>, silent);
    opts?.onAfterSave?.(inp.value.trim());
  };

  inp.addEventListener("input", () => {
    if (debounceTimer) window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => void commit(true), 350);
  });
  inp.addEventListener("change", () => {
    if (debounceTimer) window.clearTimeout(debounceTimer);
    void commit(false);
  });
  row.append(info, inp);
  return row;
}

function makeKeywordsRow<K extends keyof RoamingSettings>(
  key: K,
  label: string,
  summary = "",
  placeholder = "每行或逗号分隔多个关键词"
): HTMLElement | null {
  if (!matchesSearch(label, summary)) return null;
  const row = el("div", "setting-row vertical");
  const info = el("div", "setting-info");
  info.appendChild(el("div", "setting-label", label));
  if (summary) info.appendChild(el("div", "setting-summary", summary));

  const ta = el("textarea", "w-full");
  ta.placeholder = placeholder;
  const arr = (settings[key] as string[]) ?? [];
  ta.value = arr.join("\n");
  ta.addEventListener("change", async () => {
    const list = ta.value
      .split(/[\r\n,，]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    await patchSettings({ [key]: list } as Partial<RoamingSettings>);
  });
  row.append(info, ta);
  return row;
}

function makeChipMultiSelectRow<K extends keyof RoamingSettings>(
  key: K,
  label: string,
  options: LabeledOption[],
  summary = ""
): HTMLElement | null {
  if (!matchesSearch(label, summary)) return null;
  const row = el("div", "setting-row vertical");
  const info = el("div", "setting-info");
  info.appendChild(el("div", "setting-label", label));
  if (summary) info.appendChild(el("div", "setting-summary", summary));

  const grid = el("div", "chip-grid");
  const selected = new Set<string>((settings[key] as string[]) ?? []);

  for (const opt of options) {
    const chip = el("button", `chip ${selected.has(opt.value) ? "selected" : ""}`, opt.label);
    chip.type = "button";
    if (opt.summary) chip.title = opt.summary;
    chip.addEventListener("click", async () => {
      if (selected.has(opt.value)) {
        selected.delete(opt.value);
        chip.classList.remove("selected");
      } else {
        selected.add(opt.value);
        chip.classList.add("selected");
      }
      await patchSettings({ [key]: Array.from(selected) } as Partial<RoamingSettings>);
    });
    grid.appendChild(chip);
  }

  row.append(info, grid);
  return row;
}

function appendNonNull(parent: HTMLElement, nodes: Array<HTMLElement | null>): void {
  for (const n of nodes) {
    if (n) parent.appendChild(n);
  }
}

// =========================================================================
// Section Renderers
// =========================================================================
function renderExtHub(): HTMLElement {
  const card = makeCard(
    "修改版扩展增强总览（BiliRoamingX-Ext 5 项扩展功能）",
    "以下 5 项为修改版哔哩漫游X 相对原版新增的全部增强模块，已针对桌面浏览器完整适配。"
  );

  const grid = el("div", "hub-grid");

  const items: Array<{
    title: string;
    status: string;
    desc: string;
    target: SectionId;
    needsUnlock?: boolean;
  }> = [
    {
      title: "1. 视频流并发加速（方案 1+2）",
      status: settings.ext_mt_stream_enabled ? "已开启" : "已关闭",
      desc: `去 PCDN + 智能 UPOS 优选 + 纯 JS fetch/XHR ${settings.ext_mt_stream_threads} 线程滑窗预取（${settings.ext_mt_stream_chunk_kb} KB 分片）。`,
      target: "player",
    },
    {
      title: "2. 外部视频下载器（桌面端 2A）",
      status: settings.external_downloader ? "已开启" : "已关闭",
      desc: "视频详情页一键协议唤起（Motrix/BBDown）、复制下载命令/纯净链接，或推送 Aria2/Motrix JSON-RPC。",
      target: "video",
    },
    {
      title: "3. AI API 字幕翻译",
      status:
        settings.subtitle_translate_server === "ai"
          ? "AI 引擎"
          : settings.subtitle_translate_server,
      desc: "支持英/日/韩等全外语字幕 50 行×3 并发批量翻译，自动剥离 <think> 推理块并兼容各类 OpenAI 接口。",
      target: "ai",
    },
    {
      title: "4. 大会员 5B 币自动充电",
      status: settings.ext_auto_charge_5b_enabled ? "已开启" : "已关闭",
      desc: "每月自动检查免费赠送的 5B 币券（coupon_balance ≥ 5）并给指定 UP 充电，绝不动用付费 B 币余额。",
      target: "misc",
    },
    {
      title: "5. AI 字幕本地空降兜底",
      status: settings.sb_enabled ? `空降开 (${settings.ext_ai_sb_mode})` : "空降关",
      desc: "Re:BSB 主备服无数据时自动拉取字幕送 AI 识别恰饭/推广片段，内置防误杀护栏与 BV 号实时测试。",
      target: "sponsorblock",
      needsUnlock: !settings.hidden_unlocked,
    },
  ];

  for (const it of items) {
    const box = el("div", "hub-card");
    const h3 = el("h3");
    h3.append(el("span", undefined, it.title), el("span", "nav-tag", it.status));
    const p = el("p", undefined, it.desc);
    const btn = el("button", "btn", it.needsUnlock ? "先解锁隐藏分区" : "前往配置 →");
    btn.type = "button";
    btn.addEventListener("click", () => {
      if (it.needsUnlock) {
        toast("请在顶部搜索框输入隐藏口令（如 蒙古上单 或 Hidden）解锁空降助手与地区解锁分区");
        document.getElementById("global-search")?.focus();
      } else {
        switchSection(it.target);
      }
    });
    box.append(h3, p, btn);
    grid.appendChild(box);
  }

  card.appendChild(grid);
  return card;
}

function renderPlayerSection(): HTMLElement {
  const card = makeCard(
    "播放器与字幕设置",
    "包含方案 2（去 PCDN + UPOS 优选与测速）、方案 1（纯 JS 多 UPOS 滑窗预取）、播放体验及字幕翻译/样式。"
  );

  appendNonNull(card, [
    makeGroupTitle("视频流加速（方案 2 去 PCDN + 方案 1 多 UPOS 滑窗并发预取）"),
    makeSwitchRow(
      "ext_mt_stream_enabled",
      "启用纯 JS 多线程滑窗流加速（方案 1）",
      "拦截播放器 DASH .m4s 分段请求，维护滑动窗口分片缓存并提前并发预取后续分段，拖动进度条秒取消旧任务。"
    ),
    makeSelectRow(
      "ext_mt_stream_threads",
      "并发预取线程数",
      [2, 3, 4, 6, 8, 10, 12].map((n) => ({
        value: String(n),
        label: `${n} 线程${n === 6 ? "（推荐）" : ""}`,
      })),
      "建议 4~8 线程，避免过高触发节点频控。",
      true
    ),
    makeSelectRow(
      "ext_mt_stream_chunk_kb",
      "分片大小",
      [
        { value: "256", label: "256 KB（低延迟起播）" },
        { value: "512", label: "512 KB（均衡推荐）" },
        { value: "1024", label: "1024 KB（高码率 4K/8K）" },
      ],
      "每个并发 Range 分片的字节大小。",
      true
    ),
    makeSwitchRow(
      "ext_mt_multi_upos",
      "多 UPOS 镜像轮询并发",
      "将并发分片轮流派发到 ali / hw / cos / bos 等不同官方 UPOS 域名，强迫建立多条独立 TCP/HTTP2 连接以突破单连接限速。"
    ),
    makeSwitchRow(
      "ext_strip_pcdn",
      "强制屏蔽 PCDN 节点（方案 2）",
      "过滤 *.szbdyd.com、*.mcdn.bilivideo.* 及纯 IP 节点，优先保留并替换为高速官方 UPOS 节点。"
    ),
    makeSwitchRow(
      "ext_auto_cdn_failover",
      "卡顿 / 403 / 5xx 自动切换备用 UPOS",
      "单节点异常或掉速低于 350 KB/s 时自动降权 60 秒并无缝切换到池内健康镜像。"
    ),
    makeSelectRow(
      "upos_host",
      "首选 UPOS 服务器",
      UPOS_SERVERS,
      "可配合下方测速选择最快节点。",
      false,
      undefined,
      "sel-upos-host"
    ),
  ]);

  // UPOS Speed Test Panel (hidden during unrelated search)
  if (!isSearching() || matchesSearch("UPOS 测速 节点 速度", "speed test")) {
    const speedBox = el("div", "setting-row vertical");
    const speedHeader = el("div", "btn-row");
    const btnSpeed = el("button", "btn btn-primary", "🚀 开始全部 UPOS 节点测速");
    btnSpeed.type = "button";
    const speedInfo = el(
      "span",
      "setting-summary",
      "从 B 站官方测试视频拉取 1.5 MB 样本实测各节点真实下载速度。"
    );
    speedHeader.append(btnSpeed, speedInfo);
    const speedResultWrap = el("div");
    speedBox.append(speedHeader, speedResultWrap);

    btnSpeed.addEventListener("click", async () => {
      btnSpeed.disabled = true;
      btnSpeed.textContent = "测速中…";
      speedResultWrap.innerHTML = "";
      const sampleRes = await sendBg<{ url: string }>({ type: "UPOS_GET_SAMPLE_URL" });
      if (!sampleRes.ok || !sampleRes.data?.url) {
        speedInfo.textContent = sampleRes.error || "获取测速样本流失败";
        btnSpeed.disabled = false;
        btnSpeed.textContent = "🚀 重新测速";
        return;
      }
      const sampleUrl = sampleRes.data.url;
      const table = el("table", "speed-table");
      table.innerHTML =
        "<thead><tr><th>节点</th><th>域名</th><th>实测速度</th><th>操作</th></tr></thead><tbody></tbody>";
      const tbody = table.querySelector("tbody")!;
      speedResultWrap.appendChild(table);

      for (const srv of UPOS_SERVERS.slice(1)) {
        const tr = el("tr");
        const tdName = el("td", undefined, srv.label);
        const tdHost = el("td", undefined, srv.value);
        const tdSpd = el("td", undefined, "测速中…");
        const tdAct = el("td");
        tr.append(tdName, tdHost, tdSpd, tdAct);
        tbody.appendChild(tr);

        const r = await sendBg<{ host: string; speedKBps: number; ok: boolean; error?: string }>({
          type: "UPOS_SPEED_TEST_SINGLE",
          host: srv.value,
          sampleUrl,
        });
        if (r.ok && r.data?.ok) {
          tdSpd.textContent = `${(r.data.speedKBps / 1024).toFixed(2)} MB/s (${r.data.speedKBps} KB/s)`;
          tdSpd.style.color = r.data.speedKBps >= 3000 ? "#16a34a" : "#18191c";
          const useBtn = el("button", "btn", "应用");
          useBtn.type = "button";
          useBtn.addEventListener("click", async () => {
            await patchSettings({ upos_host: srv.value });
            // Sync select in-place WITHOUT wiping speed test results!
            const sel = document.getElementById("sel-upos-host") as HTMLSelectElement | null;
            if (sel) sel.value = srv.value;
            toast(`已应用首选 UPOS：${srv.label}`);
          });
          tdAct.appendChild(useBtn);
        } else {
          tdSpd.textContent = `失败 (${r.data?.error || r.error || "超时"})`;
          tdSpd.style.color = "#e53935";
        }
      }
      btnSpeed.disabled = false;
      btnSpeed.textContent = "🚀 重新测速";
    });
    card.appendChild(speedBox);
  }

  appendNonNull(card, [
    makeGroupTitle("画质、倍速与播放体验"),
    makeSelectRow("full_screen_quality", "默认最高画质", QUALITY_OPTIONS, "同步到 B 站播放器首选画质配置。"),
    makeSwitchRow("prefer_hires", "优先 Hi-Res 无损音频", "优先选择无损/高码率音轨。"),
    makeSwitchRow("remember_lossless_setting", "记忆无损音频开关"),
    makeTextRow("default_playback_speed", "默认播放倍速（0 表示不干预）", "如 1.25 或 1.5", "0", "number", { step: "0.25" }),
    makeSwitchRow("remember_playback_speed", "记忆上次播放倍速"),
    makeTextRow("selected_playback_speed", "当前记忆的播放倍速", "开启「记忆上次播放倍速」后自动同步播放器倍速，也可在此预设", "1", "number", { step: "0.25" }),
    makeTextRow("long_press_playback_speed", "长按右方向键倍速（0 表示默认）", "长按 → 键临时切换的倍速，如 3（不冲突空格键暂停）", "0", "number", { step: "0.25" }),
    makeTextRow("playback_speed_override", "自定义倍速菜单列表", "空格分隔，如：3 2.5 2 1.5 1.25 1 0.75 0.5", "3 2.5 2 1.5 1.25 1 0.75 0.5"),
    makeSwitchRow("disable_player_long_press", "禁用播放器长按右方向键倍速"),
    makeSwitchRow("disable_segmented_section", "隐藏进度条分段看点（章节条）"),
    makeSwitchRow("disable_auto_next_play", "关闭播完自动连播下一集/推荐视频"),
    makeSwitchRow("disable_p2p_upload", "禁用 WebRTC P2P 上传", "拦截播放器尝试建立的 PCDN/WebRTC 上传通道，节省上行带宽。"),
    makeSwitchRow("no_colorful_danmaku", "屏蔽彩色弹幕", "将彩色弹幕统一强制显示为白色。"),
    makeGroupTitle("字幕增强与翻译（含扩展功能 3：AI 字幕翻译）"),
    makeSwitchRow(
      "auto_generate_subtitle",
      "自动生成简体中文字幕",
      "无简中字幕时自动繁转简，或使用下方选定引擎将外文字幕翻译为简体中文。"
    ),
    makeSwitchRow("auto_select_ai_subtitle", "自动选中中文 / AI 字幕"),
    makeSwitchRow("add_close_subtitle", "字幕列表追加「关闭字幕」选项"),
    makeSelectRow(
      "subtitle_translate_server",
      "字幕翻译服务商",
      [
        { value: "microsoft", label: "微软翻译（免费，支持英文）" },
        { value: "google", label: "谷歌翻译（支持英文）" },
        { value: "ai", label: "AI API 翻译（支持英/日/韩等全外语，需先配置 AI 设置中心）" },
      ],
      "选为 AI 时将自动使用「AI 设置中心」的当前激活模型进行 50 行×3 并发翻译。"
    ),
    makeSwitchRow("subtitle_import_save", "启用字幕导入（ASS/SRT/VTT/BCC）与保存按钮"),
    makeSwitchRow("custom_subtitle", "启用自定义字幕样式"),
    makeSwitchRow("subtitle_remove_bg", "去除字幕半透明黑底"),
    makeSwitchRow("subtitle_bold", "字幕文字加粗"),
    makeTextRow("subtitle_font_size", "字幕字号（px，0 为默认）", "", "0", "number", { step: "1" }),
    makeTextRow("subtitle_font_color2", "字幕填充颜色", "支持 #RRGGBB 或 AARRGGBB", "#FFFFFF"),
    makeTextRow("subtitle_stroke_color", "字幕描边颜色", "支持 #RRGGBB", "#000000"),
    makeTextRow("subtitle_stroke_width", "字幕描边宽度（px）", "", "3", "number", { step: "0.5" }),
    makeTextRow("subtitle_offset", "字幕垂直偏移（px，正数上移、负数下移）", "", "0", "number", { step: "1" }),
  ]);

  return card;
}

function renderHomeSection(): HTMLElement {
  const card = makeCard("首页与热门净化", "过滤首页推荐流卡片、低播放/时长阈值、关键词/正则与热门模块。");
  appendNonNull(card, [
    makeChipMultiSelectRow("customize_home_recommend", "屏蔽首页推荐类型", HOME_RECOMMEND_TYPES),
    makeSwitchRow("home_filter_apply_to_relate", "将首页过滤规则同时应用到视频相关推荐"),
    makeSwitchRow("home_filter_apply_to_popular", "将首页过滤规则同时应用到热门页"),
    makeTextRow("hide_low_play_count_recommend_limit", "屏蔽播放量低于（0 为不限）", "", "0", "number", { step: "100" }),
    makeTextRow("hide_short_duration_recommend_limit", "屏蔽时长短于（秒，0 为不限）", "", "0", "number", { step: "1" }),
    makeTextRow("hide_long_duration_recommend_limit", "屏蔽时长长于（秒，0 为不限）", "", "0", "number", { step: "1" }),
    makeKeywordsRow("home_filter_keywords_title", "标题过滤关键词"),
    makeSwitchRow("home_filter_title_regex_mode", "标题关键词启用正则模式"),
    makeKeywordsRow("home_filter_keywords_reason", "推荐理由过滤关键词"),
    makeSwitchRow("home_filter_reason_regex_mode", "推荐理由启用正则模式"),
    makeKeywordsRow("home_filter_keywords_up", "UP 主名称过滤"),
    makeSwitchRow("home_filter_up_regex_mode", "UP 主名称启用正则模式"),
    makeKeywordsRow("home_filter_keywords_uid", "UP 主 UID 过滤"),
    makeKeywordsRow("home_filter_keywords_category", "分区名称过滤"),
    makeKeywordsRow("home_filter_keywords_channel", "频道标签过滤"),
    makeGroupTitle("首页与热门界面元素"),
    makeSwitchRow("disable_auto_refresh", "禁用首页切回标签页自动刷新"),
    makeSwitchRow("purify_game", "隐藏顶栏游戏中心入口"),
    makeSwitchRow("block_top_activity", "屏蔽顶部活动与广告轮播"),
    makeSwitchRow("block_recommend_guidance", "屏蔽登录弹窗与客户端下载引导"),
    makeSwitchRow("block_popular_top_entrance", "隐藏热门顶部入口"),
    makeSwitchRow("block_popular_topic_list", "隐藏热门话题列表"),
    makeSwitchRow("block_popular_rcmd_up", "隐藏热门 UP 主推荐"),
    makeSwitchRow("block_popular_live", "隐藏热门直播卡片"),
  ]);
  return card;
}

function renderDynamicSection(): HTMLElement {
  const card = makeCard("动态页净化", "过滤动态类型、充电专属、商品广告、预约抽奖、关键词/UP/UID/话题。");
  appendNonNull(card, [
    makeSwitchRow("prefer_video_tab", "进入动态页默认切换到「视频投稿」标签"),
    makeSwitchRow("customize_dynamic_all_rm_topic", "隐藏动态页右侧话题榜单"),
    makeSwitchRow("customize_dynamic_all_rm_up", "隐藏「综合」动态顶部最常访问 UP 主"),
    makeSwitchRow("customize_dynamic_video_rm_up", "隐藏「视频」动态顶部最常访问 UP 主"),
    makeSwitchRow("filter_apply_to_video", "将下方过滤规则同时应用到「视频投稿」动态"),
    makeSwitchRow("customize_dynamic_rm_blocked", "屏蔽充电专属 / 受限动态"),
    makeSwitchRow("customize_dynamic_rm_ad_link", "屏蔽动态带货 / 商品推广卡片"),
    makeSwitchRow("customize_dynamic_rm_up_reservation", "屏蔽 UP 主直播预约卡片"),
    makeSwitchRow("dynamic_rm_cm", "屏蔽广告与商业推广动态"),
    makeSwitchRow("dynamic_rm_story", "屏蔽动态视频（Story）"),
    makeChipMultiSelectRow("customize_dynamic_type", "屏蔽指定动态类型（26 种）", DYNAMIC_TYPES),
    makeKeywordsRow("customize_dynamic_keyword_content", "动态内容关键词过滤"),
    makeSwitchRow("dynamic_content_regex_mode", "动态内容启用正则模式"),
    makeKeywordsRow("customize_dynamic_keyword_upname", "动态 UP 主名称过滤"),
    makeKeywordsRow("customize_dynamic_keyword_uid", "动态 UP 主 UID 过滤"),
    makeKeywordsRow("customize_dynamic_keyword_topic", "动态话题名称过滤"),
  ]);
  return card;
}

function renderLiveSection(): HTMLElement {
  const card = makeCard("直播间净化", "默认原画质、去马赛克遮罩、去水印与全 13 类直播弹窗屏蔽。");
  appendNonNull(card, [
    makeSwitchRow("default_max_qn", "直播间默认最高画质（原画 qn=10000）"),
    makeSwitchRow("remove_live_mask", "去除直播间区域马赛克遮罩（web-player-module-area-mask）"),
    makeSwitchRow("remove_live_watermark", "去除直播间画面水印"),
    makeSwitchRow("disable_live_room_double_click", "禁用直播间双击触发操作"),
    makeSwitchRow("live_no_block", "解除直播间部分屏蔽提示"),
    makeChipMultiSelectRow("purify_live_popups", "净化直播间弹窗与浮层（13 类）", LIVE_POPUP_TYPES),
  ]);
  return card;
}

function renderVideoSection(): HTMLElement {
  const card = makeCard(
    "视频详情页与外部下载器",
    "包含扩展功能 2（桌面端外部下载器 2A 适配）、广告/推荐/评论过滤、评论发送审核检测等。"
  );

  appendNonNull(card, [
    makeGroupTitle("外部视频下载器（扩展功能 2 — 桌面端适配）"),
    makeSwitchRow("external_downloader", "在视频详情页显示「⬇ 外部下载」按钮"),
    makeSwitchRow(
      "external_downloader_direct",
      "跳过确认弹窗直接执行默认模式",
      "关闭时点击按钮弹出确认框，可任选协议唤起 / 复制命令 / 复制链接 / 推送 Aria2。"
    ),
    makeSelectRow(
      "external_downloader_mode",
      "直接调用默认模式",
      [
        { value: "copy_cmd", label: "复制命令行（BBDown / yt-dlp）" },
        { value: "uri", label: "自定义协议唤起（motrix:// / bbdown://）" },
        { value: "aria2", label: "推送至 Aria2 / Motrix JSON-RPC（DASH 双流）" },
      ],
      "Aria2 模式会将 DASH 视频轨 + 音频轨双流同时推送至 Aria2 / Motrix。"
    ),
    makeTextRow(
      "external_downloader_uri_template",
      "自定义 URI 协议模板",
      "支持变量：{url}、{encodedUrl}、{bvid}、{title}、{encodedTitle}",
      "motrix://new-task?url={encodedUrl}"
    ),
    makeTextRow(
      "external_downloader_cmd_template",
      "一键复制命令行模板",
      "例：BBDown \"{url}\" 或 yt-dlp \"{url}\"",
      'BBDown "{url}"'
    ),
    makeTextRow(
      "external_downloader_aria2_rpc",
      "Aria2 / Motrix JSON-RPC 地址",
      "Motrix 默认端口 16800（http://127.0.0.1:16800/jsonrpc），Aria2 默认 6800；将 DASH 视频轨 + 音频轨双流同时推送至 Aria2 / Motrix。",
      "http://127.0.0.1:6800/jsonrpc"
    ),
    makeTextRow(
      "external_downloader_aria2_secret",
      "Aria2 / Motrix RPC 密钥（可选）",
      "如未设置密钥留空即可。",
      "",
      "password"
    ),
    makeGroupTitle("详情页互动、广告与相关推荐"),
    makeSwitchRow("auto_like", "播放视频自动点赞"),
    makeSwitchRow("play_arc_conf", "解除视频详情页部分下载/转载权限标记"),
    makeSwitchRow("disable_auto_select", "关闭合集/分 P 自动连播选集"),
    makeSwitchRow("disable_auto_subscribe", "取消默认勾选自动订阅/追番"),
    makeSwitchRow("time_airborne", "启用简介/评论时间点「空降」快捷跳转"),
    makeChipMultiSelectRow("remove_video_popups", "屏蔽播放器互动弹窗", VIDEO_POPUP_TYPES),
    makeSwitchRow("block_pause_ads", "屏蔽暂停与播完推广广告"),
    makeSwitchRow("block_up_rcmd_ads", "屏蔽详情页右侧与 UP 主推广广告"),
    makeSwitchRow("block_bangumi_page_ads", "屏蔽番剧详情页横幅广告"),
    makeSwitchRow("remove_video_relate_promote", "屏蔽相关推荐中的商业推广"),
    makeSwitchRow("remove_video_relate_only_av", "相关推荐仅保留普通视频（过滤直播/课堂/专栏）"),
    makeSwitchRow("remove_video_relate_charge", "屏蔽相关推荐中的充电专属视频"),
    makeSwitchRow("remove_video_relate_nothing", "彻底隐藏右侧相关推荐列表"),
    makeSwitchRow("remove_elec_button", "隐藏充电按钮"),
    makeSwitchRow("block_fan_guide", "屏蔽播放器内关注引导弹幕"),
    makeSwitchRow("block_dm_feedback", "屏蔽弹幕反馈提示"),
    makeSwitchRow("block_live_order", "屏蔽直播预约卡片"),
    makeSwitchRow("block_activity_tab", "屏蔽视频页活动卡片"),
    makeGroupTitle("评论区净化与审核检测（支持新版 Shadow DOM 评论区）"),
    makeSwitchRow("block_video_comment", "隐藏整个评论区"),
    makeSwitchRow("block_word_search", "去除评论蓝色放大镜搜索关键词链接"),
    makeSwitchRow("block_comment_guide", "屏蔽评论区顶部公告与引导提示"),
    makeSwitchRow("block_comment_only_at", "屏蔽纯 @ 艾特评论"),
    makeSwitchRow("block_comment_goods", "屏蔽评论区带货商品链接"),
    makeTextRow("block_comment_up_level", "屏蔽评论者等级低于（0 为不限）", "", "0", "number", { step: "1" }),
    makeKeywordsRow("block_comment_uid", "屏蔽指定 UID 评论"),
    makeKeywordsRow("block_comment_up", "屏蔽评论者用户名关键词"),
    makeSwitchRow("block_comment_up_regex_mode", "评论者用户名启用正则模式"),
    makeKeywordsRow("block_comment_content", "屏蔽评论正文关键词"),
    makeSwitchRow("block_comment_content_regex_mode", "评论正文启用正则模式"),
    makeSwitchRow("check_comment", "发评后自动匿名检测是否被吞/仅自己可见"),
    makeSwitchRow("comment_show_gender", "评论区用户名旁显示性别标识（♂ / ♀）"),
    makeSwitchRow("save_comment_image", "评论图片 Shift+点击 保存原图"),
  ]);

  return card;
}

function renderSpaceSection(): HTMLElement {
  const card = makeCard(
    "用户空间页（适配 1.28.7 新版 Vue3 空间）",
    "自定义隐藏空间模块与分页，包含 1.28.7 新增的屏蔽「玩的游戏（spaceGame）」。"
  );
  appendNonNull(card, [
    makeSwitchRow("fix_space", "修复部分异常/受限空间页展示"),
    makeSwitchRow("ignore_blacklist", "忽略拉黑/封禁空间前端限制提示"),
    makeSwitchRow("uid_copy_no_prefix", "复制空间 UID 时自动去除 \"UID:\" 前缀"),
    makeChipMultiSelectRow("customize_space", "隐藏空间分页与模块（25 项）", SPACE_MODULE_TYPES),
  ]);
  return card;
}

function renderSearchSection(): HTMLElement {
  const card = makeCard("搜索页净化", "净化默认搜索词/热搜/推荐词，并按类型/关键词/UP/UID 过滤搜索结果。");
  appendNonNull(card, [
    makeChipMultiSelectRow("purify_search_types", "净化搜索框与热搜", SEARCH_PURIFY_TYPES),
    makeSwitchRow("search_area_bangumi", "启用跨区搜索番剧（需在解锁地区限制中配置解析服务器）"),
    makeSwitchRow("search_area_movie", "启用跨区搜索影视（需在解锁地区限制中配置解析服务器）"),
    makeChipMultiSelectRow("filter_search_type", "屏蔽搜索结果类型（15 种）", SEARCH_RESULT_TYPES),
    makeKeywordsRow("filter_search_content", "搜索标题关键词过滤"),
    makeSwitchRow("filter_search_content_regex", "搜索标题启用正则模式"),
    makeKeywordsRow("filter_search_up", "搜索结果 UP 主过滤"),
    makeSwitchRow("filter_search_up_regex", "搜索结果 UP 主启用正则模式"),
    makeKeywordsRow("filter_search_uid", "搜索结果 UID 过滤"),
  ]);
  return card;
}

function renderAreaSection(): HTMLElement {
  const card = makeCard(
    "【隐藏分区】解锁地区限制（3A 双模式）",
    "同时支持①分地区 HTTP 解析/反代服务器 与 ②可选 chrome.proxy PAC 分流（默认关闭，绝不干扰本地现有代理软件）。"
  );

  appendNonNull(card, [
    makeSwitchRow("main_func", "启用解锁地区限制总开关"),
    makeSelectRow("area_unlock_mode", "解锁工作模式", [
      { value: "http_proxy", label: "模式 A：分地区 HTTP 解析反代服务器（推荐，零代理冲突）" },
      { value: "pac", label: "模式 B：仅 chrome.proxy PAC 路由分流" },
      { value: "both", label: "模式 A + B 协同" },
    ]),
    makeGroupTitle("分地区 HTTP 解析服务器（填入域名或完整 https:// 地址）"),
    makeTextRow("hk_server", "香港解析服务器 (HK)", "港澳台番剧优先使用", "https://your-hk-parser.example.com"),
    makeTextRow("tw_server", "台湾解析服务器 (TW)", "", "https://your-tw-parser.example.com"),
    makeTextRow("th_server", "泰国/东南亚解析服务器 (TH)", "", "https://your-th-parser.example.com"),
    makeTextRow("cn_server", "大陆解析服务器 (CN)", "海外用户回看大陆版权番剧使用", "https://your-cn-parser.example.com"),
    makeSwitchRow("allow_download", "允许解除番剧下载限制标志"),
    makeSwitchRow("save_th_history", "保存泰区观看历史记录"),
    makeGroupTitle("可选 chrome.proxy PAC 分流（仅代理 B 站 PGC/番剧接口，指向本地 Clash 分地区端口）"),
  ]);

  if (!isSearching()) {
    card.appendChild(
      el(
        "div",
        "callout warn",
        "注意：PAC 分流默认关闭。仅当你在 Clash / Mihomo 中为不同地区配置了独立监听端口（例如 HK=17891, TW=17892, TH=17893）且希望由扩展接管 B 站番剧接口分流时再开启。"
      )
    );
  }

  appendNonNull(card, [
    makeSwitchRow("area_pac_enabled", "启用 chrome.proxy PAC 分流（默认关闭）"),
    makeSelectRow("area_pac_active_region", "当前 PAC 目标地区", [
      { value: "hk", label: "香港 (HK)" },
      { value: "tw", label: "台湾 (TW)" },
      { value: "th", label: "泰国 (TH)" },
      { value: "cn", label: "大陆 (CN)" },
    ]),
    makeTextRow("area_pac_hk_proxy", "香港代理端口", "", "http://127.0.0.1:17891", "text", { inputId: "inp-pac-hk" }),
    makeTextRow("area_pac_tw_proxy", "台湾代理端口", "", "http://127.0.0.1:17892", "text", { inputId: "inp-pac-tw" }),
    makeTextRow("area_pac_th_proxy", "泰国代理端口", "", "http://127.0.0.1:17893", "text", { inputId: "inp-pac-th" }),
    makeTextRow("area_pac_cn_proxy", "大陆代理端口（留空直连）", "", "", "text", { inputId: "inp-pac-cn" }),
  ]);

  if (!isSearching()) {
    const btnRow = el("div", "btn-row");
    btnRow.style.marginTop = "10px";
    const applyBtn = el("button", "btn btn-primary", "立即应用 / 刷新 PAC 规则");
    applyBtn.type = "button";
    applyBtn.addEventListener("click", async () => {
      // Flush live proxy inputs before applying PAC
      await patchSettings(
        {
          area_pac_hk_proxy: (document.getElementById("inp-pac-hk") as HTMLInputElement | null)?.value.trim() ?? settings.area_pac_hk_proxy,
          area_pac_tw_proxy: (document.getElementById("inp-pac-tw") as HTMLInputElement | null)?.value.trim() ?? settings.area_pac_tw_proxy,
          area_pac_th_proxy: (document.getElementById("inp-pac-th") as HTMLInputElement | null)?.value.trim() ?? settings.area_pac_th_proxy,
          area_pac_cn_proxy: (document.getElementById("inp-pac-cn") as HTMLInputElement | null)?.value.trim() ?? settings.area_pac_cn_proxy,
        },
        true
      );
      const r = await sendBg<{ applied: boolean; detail: string }>({ type: "AREA_PAC_APPLY" });
      toast(r.data?.detail || r.error || "PAC 已同步");
    });
    btnRow.appendChild(applyBtn);
    card.appendChild(btnRow);
  }

  return card;
}

function renderSponsorBlockSection(): HTMLElement {
  const card = makeCard(
    "【隐藏分区】空降助手（1.28.7 Re:BSB + 扩展功能 5：AI 字幕本地空降）",
    "内置 Re:BilibiliSponsorBlock 主备双服容灾 + 6 节点镜像 + AI 字幕本地兜底识别与 BV 号实时测试。"
  );

  const mirrorOptions = [
    ...BSB_SERVER_MIRRORS.map((m) => ({ value: m.value, label: m.label })),
    { value: "__custom__", label: "自定义地址（使用下方输入框）" },
  ];

  appendNonNull(card, [
    makeSwitchRow("sb_enabled", "启用空降助手"),
  ]);

  // Synchronized preset select + custom input for sb_server
  if (matchesSearch("主服务器 镜像 Re:BSB", "bsb.prts.cc")) {
    const presetRow = el("div", "setting-row");
    const info = el("div", "setting-info");
    info.append(
      el("div", "setting-label", "主服务器镜像预设"),
      el("div", "setting-summary", "默认官方主服 bsb.prts.cc，国内可切换杭州或 EdgeOne 镜像。")
    );
    const sel = el("select", "w-md");
    sel.id = "sel-sb-preset";
    const isPreset = BSB_SERVER_MIRRORS.some((m) => m.value === settings.sb_server);
    for (const opt of mirrorOptions) {
      const o = el("option", undefined, opt.label);
      o.value = opt.value;
      if ((isPreset && settings.sb_server === opt.value) || (!isPreset && opt.value === "__custom__")) {
        o.selected = true;
      }
      sel.appendChild(o);
    }
    sel.addEventListener("change", async () => {
      if (sel.value !== "__custom__") {
        await patchSettings({ sb_server: sel.value });
        const customInp = document.getElementById("inp-sb-server") as HTMLInputElement | null;
        if (customInp) customInp.value = sel.value;
      }
    });
    presetRow.append(info, sel);
    card.appendChild(presetRow);
  }

  const syncSbPresetSelect = (val: string) => {
    const sel =
      (card.querySelector("#sel-sb-preset") as HTMLSelectElement | null) ??
      (document.getElementById("sel-sb-preset") as HTMLSelectElement | null);
    if (!sel) return;
    sel.value = BSB_SERVER_MIRRORS.some((m) => m.value === val) ? val : "__custom__";
  };

  appendNonNull(card, [
    makeTextRow("sb_server", "主服务器完整地址", "可手动填写镜像域名", "https://bsb.prts.cc", "text", {
      inputId: "inp-sb-server",
      onAfterSave: syncSbPresetSelect,
    }),
    makeTextRow("sb_backup_server", "备用服务器地址", "主服超时或 5xx 时自动降级至备服", "https://bsb.mugendaimewtype.com", "text", {
      inputId: "inp-sb-backup",
    }),
  ]);

  const sbServerInp =
    (card.querySelector("#inp-sb-server") as HTMLInputElement | null) ??
    (document.getElementById("inp-sb-server") as HTMLInputElement | null);
  sbServerInp?.addEventListener("input", () => {
    syncSbPresetSelect(sbServerInp.value.trim());
  });

  // Live server health check row (reads live DOM values directly!)
  if (!isSearching() || matchesSearch("服务器健康检测", "uptime")) {
    const srvCheckRow = el("div", "setting-row");
    const srvCheckInfo = el("div", "setting-info");
    srvCheckInfo.append(
      el("div", "setting-label", "服务器健康检测（/api/status/uptime）"),
      el("div", "setting-summary", "实测当前主服与备服的连通性和响应延迟。")
    );
    const srvCheckBtn = el("button", "btn", "检测主备服状态");
    srvCheckBtn.type = "button";
    srvCheckBtn.addEventListener("click", async () => {
      const livePrimary =
        (document.getElementById("inp-sb-server") as HTMLInputElement | null)?.value.trim() ||
        settings.sb_server;
      const liveBackup =
        (document.getElementById("inp-sb-backup") as HTMLInputElement | null)?.value.trim() ||
        settings.sb_backup_server;
      await patchSettings({ sb_server: livePrimary, sb_backup_server: liveBackup }, true);

      srvCheckBtn.disabled = true;
      srvCheckBtn.textContent = "检测中…";
      const [r1, r2] = await Promise.all([
        sendBg<{ ok: boolean; latencyMs: number; detail?: string }>({
          type: "SB_CHECK_SERVER_STATUS",
          serverUrl: livePrimary,
        }),
        sendBg<{ ok: boolean; latencyMs: number; detail?: string }>({
          type: "SB_CHECK_SERVER_STATUS",
          serverUrl: liveBackup,
        }),
      ]);
      const s1 = r1.data?.ok ? `✅ ${r1.data.latencyMs}ms` : `❌ ${r1.data?.detail || "不可达"}`;
      const s2 = r2.data?.ok ? `✅ ${r2.data.latencyMs}ms` : `❌ ${r2.data?.detail || "不可达"}`;
      srvCheckInfo.querySelector(".setting-summary")!.textContent = `主服：${s1} ｜ 备服：${s2}`;
      srvCheckBtn.disabled = false;
      srvCheckBtn.textContent = "检测主备服状态";
    });
    srvCheckRow.append(srvCheckInfo, srvCheckBtn);
    card.appendChild(srvCheckRow);
  }

  appendNonNull(card, [
    makeSwitchRow("sb_disable_pgc", "番剧 / 影视 (PGC) 禁用空降助手"),
    makeSwitchRow("sb_show_vote", "跳过提示条显示投票按钮（AI 本地片段自动屏蔽远程投票）"),
    makeSwitchRow("sb_hide_skip_btn", "隐藏手动跳过浮窗按钮"),
    makeSwitchRow("sb_auto_skip_toast", "自动跳过时显示可撤销提示 Toast"),
    makeSwitchRow("sb_show_net_duration", "播放器时长旁显示净时长"),
    makeTextRow("sb_min_segment_duration", "最短跳过片段时长（秒）", "", "3", "number", { step: "1" }),
    makeGroupTitle("AI 字幕本地空降识别（扩展功能 5）"),
    makeSelectRow("ext_ai_sb_mode", "AI 空降工作模式", [
      { value: "off", label: "关闭（仅使用云端 Re:BSB）" },
      { value: "fallback", label: "智能兜底（云端无数据时自动启动 AI 字幕识别，推荐）" },
      { value: "always", label: "始终仅用本地 AI（跳过云端服务器）" },
    ]),
    makeTextRow(
      "ext_ai_sb_categories",
      "AI 识别分类（逗号分隔）",
      "可选：sponsor, selfpromo, interaction, intro, outro, filler",
      "sponsor,selfpromo,interaction"
    ),
    makeSwitchRow("ext_ai_sb_toast", "AI 识别命中时弹出 Toast 提醒"),
  ]);

  if (!isSearching() || matchesSearch("AI 空降实时测试 BV", "sponsorblock test")) {
    const aiTestBox = el("div", "setting-row vertical");
    aiTestBox.appendChild(
      el("div", "setting-label", "AI 空降实时测试工具（输入 BV 号 / av 号 / 视频链接）")
    );
    const testControls = el("div", "btn-row");
    const bvInput = el("input", "w-md");
    bvInput.type = "text";
    bvInput.placeholder = "例如 BV1xx411c7mD 或完整链接";
    const btnRunTest = el("button", "btn btn-primary", "🔍 立即测试识别");
    btnRunTest.type = "button";
    const btnClearCache = el("button", "btn", "清空本地 6 小时缓存");
    btnClearCache.type = "button";
    testControls.append(bvInput, btnRunTest, btnClearCache);
    const testOut = el("div", "log-box");
    testOut.hidden = true;
    aiTestBox.append(testControls, testOut);

    btnRunTest.addEventListener("click", async () => {
      const raw = bvInput.value.trim();
      if (!raw) {
        toast("请先输入 BV 号、av 号或视频链接");
        return;
      }
      btnRunTest.disabled = true;
      btnRunTest.textContent = "拉取字幕并调用 AI 分析中…";
      testOut.hidden = false;
      testOut.textContent = "正在解析视频信息并分析字幕，请稍候…";
      const r = await sendBg<{
        title?: string;
        segments?: SponsorSegment[];
        report: string;
      }>({ type: "AI_SB_TEST_BVID", rawInput: raw });
      testOut.textContent = r.data?.report || r.error || "测试无返回";
      btnRunTest.disabled = false;
      btnRunTest.textContent = "🔍 立即测试识别";
    });

    btnClearCache.addEventListener("click", async () => {
      await sendBg({ type: "AI_SB_CLEAR_CACHE" });
      toast("已清空 AI 空降本地 6 小时持久化缓存");
    });
    card.appendChild(aiTestBox);
  }

  if (!isSearching()) {
    card.appendChild(makeGroupTitle("全 10 类片段跳过策略与进度条配色")!);
    const table = el("table", "sb-cat-table");
    table.innerHTML =
      "<thead><tr><th>分类</th><th>跳过策略</th><th>进度条颜色</th></tr></thead><tbody></tbody>";
    const tbody = table.querySelector("tbody")!;

    const actionOptions: Array<{ value: SponsorSkipAction; label: string }> = [
      { value: "auto_skip", label: "自动跳过" },
      { value: "manual_skip", label: "手动按钮跳过" },
      { value: "highlight", label: "仅高亮标记" },
      { value: "ignore", label: "忽略" },
    ];

    for (const cat of SPONSOR_CATEGORIES) {
      const tr = el("tr");
      tr.appendChild(el("td", undefined, `${cat.label} (${cat.key})`));

      const tdAct = el("td");
      const sel = el("select");
      for (const ao of actionOptions) {
        const o = el("option", undefined, ao.label);
        o.value = ao.value;
        if ((settings.sb_category_actions[cat.key] ?? cat.defaultAction) === ao.value) {
          o.selected = true;
        }
        sel.appendChild(o);
      }
      sel.addEventListener("change", async () => {
        const nextMap = {
          ...settings.sb_category_actions,
          [cat.key]: sel.value as SponsorSkipAction,
        };
        await patchSettings({ sb_category_actions: nextMap });
      });
      tdAct.appendChild(sel);

      const tdCol = el("td");
      const col = el("input");
      col.type = "color";
      col.value = settings.sb_category_colors[cat.key] ?? cat.defaultColor;
      col.addEventListener("change", async () => {
        const nextColors = { ...settings.sb_category_colors, [cat.key]: col.value };
        await patchSettings({ sb_category_colors: nextColors });
      });
      tdCol.appendChild(col);

      tr.append(tdAct, tdCol);
      tbody.appendChild(tr);
    }
    card.appendChild(table);
  }

  return card;
}

function renderAiSection(): HTMLElement {
  const card = makeCard(
    "AI 设置中心（1.28.7 统一底座）",
    "此处配置同时服务于「AI 字幕翻译」、「AI 本地空降兜底」与「AI 首页推荐过滤」。"
  );

  const cfg = settings.ai_provider_configs;
  const activeProvider =
    cfg.providers.find((p) => p.id === cfg.selectedId) ?? cfg.providers[0];

  const showProviderForm =
    !isSearching() ||
    matchesSearch("AI 服务商 API Base URL Key 模型 DeepSeek OpenAI Gemini", "response_format");

  let urlInp: HTMLInputElement | null = null;
  let keyInp: HTMLInputElement | null = null;
  let modelInp: HTMLInputElement | null = null;
  let fmtSel: HTMLSelectElement | null = null;

  const flushProviderNow = async (silent = false) => {
    if (!urlInp || !keyInp || !modelInp || !fmtSel) return;
    const nextProviders = settings.ai_provider_configs.providers.map((p) =>
      p.id === activeProvider.id
        ? {
            ...p,
            baseUrl: urlInp!.value.trim(),
            apiKey: keyInp!.value.trim(),
            model: modelInp!.value.trim(),
            responseFormat: fmtSel!.value as typeof p.responseFormat,
          }
        : p
    );
    await patchSettings(
      {
        ai_provider_configs: { selectedId: activeProvider.id, providers: nextProviders },
      },
      silent
    );
  };

  if (showProviderForm) {
    const provRow = el("div", "setting-row");
    provRow.appendChild(el("div", "setting-label", "当前激活 AI 服务商"));
    const provSel = el("select", "w-md");
    for (const p of cfg.providers) {
      const o = el("option", undefined, p.name);
      o.value = p.id;
      if (p.id === activeProvider.id) o.selected = true;
      provSel.appendChild(o);
    }
    provSel.addEventListener("change", async () => {
      await flushProviderNow(true);
      await patchSettings({
        ai_provider_configs: { ...settings.ai_provider_configs, selectedId: provSel.value },
      });
      renderContent();
    });
    provRow.appendChild(provSel);
    card.appendChild(provRow);

    const urlRow = el("div", "setting-row");
    urlRow.appendChild(el("div", "setting-label", "API Base URL"));
    urlInp = el("input", "w-md");
    urlInp.type = "text";
    urlInp.value = activeProvider.baseUrl;
    urlInp.addEventListener("change", () => void flushProviderNow(false));
    urlRow.appendChild(urlInp);
    card.appendChild(urlRow);

    const keyRow = el("div", "setting-row");
    keyRow.appendChild(el("div", "setting-label", "API Key"));
    const keyWrap = el("div", "btn-row");
    keyInp = el("input", "w-md");
    keyInp.type = "password";
    keyInp.placeholder = "sk-...";
    keyInp.value = activeProvider.apiKey;
    keyInp.addEventListener("change", () => void flushProviderNow(false));
    const toggleKeyBtn = el("button", "btn", "显示");
    toggleKeyBtn.type = "button";
    toggleKeyBtn.addEventListener("click", () => {
      if (!keyInp) return;
      keyInp.type = keyInp.type === "password" ? "text" : "password";
      toggleKeyBtn.textContent = keyInp.type === "password" ? "显示" : "隐藏";
    });
    keyWrap.append(keyInp, toggleKeyBtn);
    keyRow.appendChild(keyWrap);
    card.appendChild(keyRow);

    const modelRow = el("div", "setting-row");
    modelRow.appendChild(el("div", "setting-label", "模型名称 (Model)"));
    modelInp = el("input", "w-md");
    modelInp.type = "text";
    modelInp.value = activeProvider.model;
    modelInp.placeholder = "如 deepseek-chat / gpt-4o-mini / gemini-2.5-flash";
    modelInp.addEventListener("change", () => void flushProviderNow(false));
    modelRow.appendChild(modelInp);
    card.appendChild(modelRow);

    const fmtRow = el("div", "setting-row");
    fmtRow.appendChild(el("div", "setting-label", "结构化输出格式 (response_format)"));
    fmtSel = el("select", "w-md");
    for (const opt of [
      { v: "json_object", l: "json_object（DeepSeek / OpenAI 推荐）" },
      { v: "json_schema", l: "json_schema（严格模式）" },
      { v: "auto", l: "auto（自动）" },
      { v: "off", l: "off（关闭，兼容不支持 response_format 的接口）" },
    ]) {
      const o = el("option", undefined, opt.l);
      o.value = opt.v;
      if (activeProvider.responseFormat === opt.v) o.selected = true;
      fmtSel.appendChild(o);
    }
    fmtSel.addEventListener("change", () => void flushProviderNow(false));
    fmtRow.appendChild(fmtSel);
    card.appendChild(fmtRow);

    const testRow = el("div", "btn-row");
    testRow.style.margin = "10px 0";
    const btnConn = el("button", "btn btn-primary", "测试 AI 连通性");
    btnConn.type = "button";
    const connRes = el("span", "setting-summary");
    btnConn.addEventListener("click", async () => {
      // Flush live fields FIRST so user never hits blur/click race condition!
      await flushProviderNow(true);
      btnConn.disabled = true;
      connRes.textContent = "正在发送测试翻译请求…";
      const r = await sendBg<{ sample: string; provider: string; model: string }>({
        type: "AI_TEST_CONNECTION",
      });
      if (r.ok && r.data) {
        connRes.textContent = `✅ 成功 (${r.data.provider} / ${r.data.model})：Hello world → ${r.data.sample}`;
        connRes.style.color = "#16a34a";
      } else {
        connRes.textContent = `❌ ${r.error || "连通失败"}`;
        connRes.style.color = "#e53935";
      }
      btnConn.disabled = false;
    });
    testRow.append(btnConn, connRes);
    card.appendChild(testRow);
  }

  if (matchesSearch("AI 字幕翻译提示词", "prompt")) {
    appendNonNull(card, [makeGroupTitle("AI 字幕翻译提示词")]);
    const promptRow = el("div", "setting-row vertical");
    const ta = el("textarea", "w-full");
    ta.value = settings.ai_subtitle_translation_prompt;
    ta.addEventListener("change", () =>
      void patchSettings({ ai_subtitle_translation_prompt: ta.value })
    );
    const resetPromptBtn = el("button", "btn", "恢复默认翻译提示词");
    resetPromptBtn.type = "button";
    resetPromptBtn.addEventListener("click", async () => {
      ta.value = DEFAULT_AI_SUBTITLE_PROMPT;
      await patchSettings({ ai_subtitle_translation_prompt: DEFAULT_AI_SUBTITLE_PROMPT });
    });
    promptRow.append(ta, resetPromptBtn);
    card.appendChild(promptRow);
  }

  appendNonNull(card, [
    makeGroupTitle("AI 智能屏蔽推荐视频（1.28.7）"),
    makeSwitchRow("ai_video_filter_enabled", "启用 AI 首页视频过滤", "根据下方自然语言规则过滤首页推荐视频。"),
  ]);

  if (matchesSearch("AI 首页视频过滤 提示词 规则", "ai_video_filter")) {
    const filterRow = el("div", "setting-row vertical");
    const filterTa = el("textarea", "w-full");
    filterTa.placeholder = "例如：屏蔽所有营销号标题党、震惊体、游戏抽卡晒欧视频";
    filterTa.value = settings.ai_video_filter_prompt;
    filterTa.addEventListener("change", () =>
      void patchSettings({ ai_video_filter_prompt: filterTa.value.trim() })
    );
    filterRow.appendChild(filterTa);
    card.appendChild(filterRow);
  }

  return card;
}

function renderMiscSection(): HTMLElement {
  const card = makeCard(
    "杂项设置（含扩展功能 4：大会员每月 5B 币自动充电）",
    "自动充电、大会员券领取、净化分享链接、AV 号显示、主题色、隐私保护与文本折叠。"
  );

  appendNonNull(card, [makeGroupTitle("大会员每月 5B 币券自动充电（扩展功能 4）")]);
  if (!isSearching()) {
    card.appendChild(
      el(
        "div",
        "callout",
        "安全承诺：仅在账号为有效大会员且免费赠送的 B 币券余额（coupon_balance）≥ 5.0 时执行充电，单周期严格幂等防重复，绝不动用现金/付费 B 币余额！"
      )
    );
  }

  appendNonNull(card, [makeSwitchRow("ext_auto_charge_5b_enabled", "启用每月自动 5B 币券充电")]);

  if (matchesSearch("充电目标 UP UID 5B币 自动充电", "charge")) {
    const uidRow = el("div", "setting-row vertical");
    uidRow.appendChild(el("div", "setting-label", "充电目标 UP 主 UID"));
    const uidCtrl = el("div", "btn-row");
    const uidInp = el("input", "w-sm");
    uidInp.type = "text";
    uidInp.placeholder = "纯数字 UID";
    uidInp.value = settings.ext_auto_charge_5b_uid;

    const btnVerify = el("button", "btn", "验证昵称");
    btnVerify.type = "button";
    const btnSelf = el("button", "btn", "充给自己");
    btnSelf.type = "button";
    const btnRunCharge = el("button", "btn btn-primary", "⚡ 立即执行一次检查并充电");
    btnRunCharge.type = "button";
    const unameSpan = el(
      "span",
      "setting-summary",
      settings.ext_auto_charge_5b_uname ? `当前目标：${settings.ext_auto_charge_5b_uname}` : ""
    );

    const flushUid = async (silent = true) => {
      const cleaned = uidInp.value.replace(/\D/g, "");
      uidInp.value = cleaned;
      await patchSettings({ ext_auto_charge_5b_uid: cleaned }, silent);
      return cleaned;
    };

    uidInp.addEventListener("change", () => void flushUid(false));

    btnVerify.addEventListener("click", async () => {
      const uid = await flushUid(true);
      if (!uid) return toast("请先输入有效 UID");
      const r = await sendBg<{ uid: number; name: string | null }>({
        type: "AUTO_CHARGE_LOOKUP_USER",
        uid,
      });
      if (r.ok && r.data?.name) {
        unameSpan.textContent = `✅ 验证通过：${r.data.name}`;
        await patchSettings({ ext_auto_charge_5b_uid: uid, ext_auto_charge_5b_uname: r.data.name });
      } else {
        toast("未查到该 UID 昵称，请核对 UID");
      }
    });

    btnSelf.addEventListener("click", async () => {
      const r = await sendBg<{ uid: number }>({ type: "AUTO_CHARGE_GET_SELF_UID" });
      if (r.ok && r.data?.uid) {
        uidInp.value = String(r.data.uid);
        const u = await sendBg<{ uid: number; name: string | null }>({
          type: "AUTO_CHARGE_LOOKUP_USER",
          uid: String(r.data.uid),
        });
        const uname = u.data?.name || "本人";
        unameSpan.textContent = `✅ 已填入本人 UID：${r.data.uid} (${uname})`;
        await patchSettings({ ext_auto_charge_5b_uid: String(r.data.uid), ext_auto_charge_5b_uname: uname });
      } else {
        toast("未能读取登录态 Cookie，请先在当前浏览器登录 bilibili.com");
      }
    });

    btnRunCharge.addEventListener("click", async () => {
      await flushUid(true);
      btnRunCharge.disabled = true;
      const r = await sendBg<{ ok: boolean; message: string }>({ type: "AUTO_CHARGE_RUN_NOW" });
      toast(r.data?.message || r.error || "执行完毕", 4500);
      const refreshed = await sendBg<RoamingSettings>({ type: "GET_SETTINGS" });
      if (refreshed.ok && refreshed.data) {
        settings = refreshed.data;
        renderContent();
      }
      btnRunCharge.disabled = false;
    });

    uidCtrl.append(uidInp, btnVerify, btnSelf, btnRunCharge);
    uidRow.append(uidCtrl, unameSpan);
    if (settings.ext_auto_charge_5b_last_log) {
      uidRow.appendChild(
        el("div", "setting-summary", `最近执行记录：${settings.ext_auto_charge_5b_last_log}`)
      );
    }
    card.appendChild(uidRow);
  }

  appendNonNull(card, [makeGroupTitle("大会员领券、链接净化与杂项")]);
  const couponRow = makeSwitchRow("auto_receive_coupon", "自动领取大会员月度 B 币券与每日经验");
  if (couponRow) {
    const btnCoupon = el("button", "btn", "立即领取");
    btnCoupon.type = "button";
    btnCoupon.addEventListener("click", async () => {
      const r = await sendBg<{ summary: string }>({ type: "COUPON_RECEIVE_NOW" });
      toast(r.data?.summary || r.error || "已尝试领取", 4000);
    });
    couponRow.insertBefore(btnCoupon, couponRow.lastChild);
    card.appendChild(couponRow);
  }

  appendNonNull(card, [
    makeSwitchRow("purify_share", "净化分享链接", "自动展开 b23.tv 并剥离 spm_id_from / vd_source 等全部追踪参数，仅保留白名单参数。"),
    makeSwitchRow("enable_av", "显示并优先使用 AV 号", "详情页显示 av 号徽章，净化链接时同步将 BV 转为 av。"),
    makeSwitchRow("disable_avif", "禁用 AVIF 图片格式", "通过网络规则将 hdslb.com 图片 Accept 头改为 WebP/PNG/JPEG。"),
    makeSwitchRow("disallow_collect_privacy_info", "拦截埋点与隐私上报", "阻止 data.bilibili.com/log/* 与 cm.bilibili.com/* 请求。"),
    makeSwitchRow("teenagers_mode_dialog", "自动屏蔽青少年模式弹窗"),
    makeChipMultiSelectRow("block_follow_button", "隐藏关注按钮", BLOCK_FOLLOW_BUTTON_TYPES),
    makeTextRow("text_fold_comment_max_lines", "长评论自动折叠行数（0 为不折叠，点击展开）", "", "0", "number", { step: "1" }),
    makeTextRow("text_fold_dyn_max_lines", "长动态自动折叠行数（0 为不折叠，点击展开）", "", "0", "number", { step: "1" }),
    makeSwitchRow("comment_copy_enhance", "解除评论/动态文本选择限制（自由复制）"),
    makeSwitchRow("number_format", "精确数字展示倾向（将带「万」缩略数字还原为完整计数）"),
    makeSwitchRow("custom_theme", "启用自定义主题色"),
  ]);

  if (matchesSearch("自定义主题色 HEX 颜色", "theme color")) {
    const colorRow = el("div", "setting-row");
    const info = el("div", "setting-info");
    info.append(
      el("div", "setting-label", "自定义主题色值（HEX）"),
      el("div", "setting-summary", "默认哔哩粉 #fb7299，支持色盘选取或输入 HEX")
    );
    const wrap = el("div", "btn-row");
    const picker = el("input");
    picker.type = "color";
    picker.value = /^#[0-9a-fA-F]{6}$/.test(settings.biliroaming_custom_color)
      ? settings.biliroaming_custom_color
      : "#fb7299";
    const hexInp = el("input", "w-sm");
    hexInp.type = "text";
    hexInp.value = settings.biliroaming_custom_color;
    picker.addEventListener("input", () => {
      hexInp.value = picker.value;
    });
    picker.addEventListener("change", () => {
      hexInp.value = picker.value;
      void patchSettings({ biliroaming_custom_color: picker.value });
    });
    hexInp.addEventListener("change", () => {
      const v = hexInp.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(v)) picker.value = v;
      void patchSettings({ biliroaming_custom_color: v });
    });
    wrap.append(picker, hexInp);
    colorRow.append(info, wrap);
    card.appendChild(colorRow);
  }

  return card;
}

function renderToolsSection(): HTMLElement {
  const card = makeCard("工具 / 备份与恢复 / 调试日志 / 关于", "快速打开 B 站路由、JSON 配置导入导出及调试日志查看。");

  appendNonNull(card, [makeGroupTitle("应用内打开链接（bilibili:// 路由解析）")]);
  const routeRow = el("div", "btn-row");
  const routeInp = el("input", "w-md");
  routeInp.type = "text";
  routeInp.placeholder = "输入 BV号 / av号 / ep号 / ss号 / bilibili://video/...";
  const btnOpenRoute = el("button", "btn btn-primary", "打开对应页面");
  btnOpenRoute.type = "button";
  btnOpenRoute.addEventListener("click", () => {
    const webUrl = resolveBiliRouteToWebUrl(routeInp.value);
    if (!webUrl) return toast("未能识别该链接或路由格式");
    void chrome.tabs.create({ url: webUrl });
  });
  routeRow.append(routeInp, btnOpenRoute);
  card.appendChild(routeRow);

  appendNonNull(card, [makeGroupTitle("备份与恢复")]);
  const bkRow = el("div", "btn-row");
  const btnExport = el("button", "btn btn-primary", "导出配置备份 (JSON)");
  btnExport.type = "button";
  const btnImport = el("button", "btn", "导入配置备份 (JSON)");
  btnImport.type = "button";
  const fileInp = el("input");
  fileInp.type = "file";
  fileInp.accept = ".json";
  fileInp.hidden = true;
  const btnReset = el("button", "btn btn-danger", "恢复全部默认设置");
  btnReset.type = "button";

  btnExport.addEventListener("click", async () => {
    const r = await sendBg<string>({ type: "EXPORT_BACKUP" });
    if (!r.ok || !r.data) return toast("导出失败");
    const blob = new Blob([r.data], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `biliroamingx-ext-web-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 500);
    toast("配置已导出");
  });

  btnImport.addEventListener("click", () => fileInp.click());
  fileInp.addEventListener("change", async () => {
    const f = fileInp.files?.[0];
    if (!f) return;
    const text = await f.text();
    const r = await sendBg<RoamingSettings>({ type: "IMPORT_BACKUP", json: text });
    if (r.ok && r.data) {
      settings = r.data;
      renderAll();
      toast("配置恢复成功！");
    } else {
      toast(r.error || "导入失败，请检查 JSON 格式");
    }
  });

  btnReset.addEventListener("click", async () => {
    if (!window.confirm("确定要恢复所有设置为默认值吗？")) return;
    const r = await sendBg<RoamingSettings>({ type: "RESET_SETTINGS" });
    if (r.ok && r.data) {
      settings = r.data;
      renderAll();
      toast("已恢复默认设置");
    }
  });

  bkRow.append(btnExport, btnImport, fileInp, btnReset);
  card.appendChild(bkRow);

  appendNonNull(card, [makeGroupTitle("调试模式与运行日志"), makeSwitchRow("debug", "开启调试日志记录")]);
  const logBtns = el("div", "btn-row");
  logBtns.style.margin = "8px 0";
  const btnLoadLogs = el("button", "btn", "刷新日志");
  btnLoadLogs.type = "button";
  const btnClearLogs = el("button", "btn", "清空日志");
  btnClearLogs.type = "button";
  const logBox = el("div", "log-box", "点击「刷新日志」加载后台运行日志…");

  const refreshLogs = async () => {
    const r = await sendBg<DebugLogEntry[]>({ type: "GET_LOGS" });
    if (r.ok && Array.isArray(r.data)) {
      logBox.textContent = r.data.length
        ? r.data
            .map(
              (e) =>
                `[${new Date(e.ts).toLocaleTimeString()}] [${e.level.toUpperCase()}] [${e.tag}] ${e.message}`
            )
            .join("\n")
        : "（暂无调试日志）";
    }
  };
  btnLoadLogs.addEventListener("click", () => void refreshLogs());
  btnClearLogs.addEventListener("click", async () => {
    await sendBg({ type: "CLEAR_LOGS" });
    logBox.textContent = "（日志已清空）";
  });
  logBtns.append(btnLoadLogs, btnClearLogs);
  card.append(logBtns, logBox);

  appendNonNull(card, [makeGroupTitle("关于与开源协议")]);
  card.appendChild(
    el(
      "div",
      "setting-summary",
      "BiliRoamingX-Ext Web v1.28.7.3 — 忠实移植自修改版哔哩漫游X（kangdy05/BiliRoamingX-Ext，基于上游 BiliRoamingX/BiliRoamingX v1.28.7）。本项目遵循 GNU General Public License v3.0 (GPL-3.0) 开源协议。"
    )
  );

  return card;
}

// =========================================================================
// Sidebar, Routing & Secret Keyword Unlock
// =========================================================================
function switchSection(id: SectionId): void {
  activeSection = id;
  if (searchQuery) {
    searchQuery = "";
    const inp = document.getElementById("global-search") as HTMLInputElement | null;
    if (inp) inp.value = "";
  }
  renderSidebar();
  renderContent();
}

function renderSidebar(): void {
  const nav = document.getElementById("sidebar-nav");
  if (!nav) return;
  nav.innerHTML = "";

  const badge = document.getElementById("hidden-status-badge");
  if (badge) {
    badge.textContent = settings.hidden_unlocked ? "🔓 隐藏分区已解锁" : "🔒 隐藏分区未解锁";
    badge.className = `status-pill ${settings.hidden_unlocked ? "unlocked" : ""}`;
  }

  for (const sec of SECTIONS) {
    if (sec.secret && !settings.hidden_unlocked) continue;
    const btn = el("button", `nav-item ${activeSection === sec.id ? "active" : ""}`);
    btn.type = "button";
    btn.appendChild(el("span", undefined, sec.title));
    if (sec.tag) {
      btn.appendChild(el("span", `nav-tag ${sec.secret ? "secret" : ""}`, sec.tag));
    }
    btn.addEventListener("click", () => switchSection(sec.id));
    nav.appendChild(btn);
  }
}

function renderContent(): void {
  const area = document.getElementById("content-area");
  if (!area) return;
  area.innerHTML = "";

  if (isSearching()) {
    const allIds: SectionId[] = [
      "player",
      "home",
      "dynamic",
      "live",
      "video",
      "space",
      "search",
      ...(settings.hidden_unlocked ? (["area", "sponsorblock"] as SectionId[]) : []),
      "ai",
      "misc",
    ];
    let hitCount = 0;
    for (const id of allIds) {
      const rendered = renderSectionById(id);
      if (rendered.querySelectorAll(".setting-row").length > 0) {
        area.appendChild(rendered);
        hitCount++;
      }
    }
    if (hitCount === 0) {
      area.appendChild(makeCard("未找到匹配设置项", `没有包含「${searchQuery}」的设置。`));
    }
    return;
  }

  area.appendChild(renderSectionById(activeSection));
}

function renderSectionById(id: SectionId): HTMLElement {
  switch (id) {
    case "ext_hub":
      return renderExtHub();
    case "player":
      return renderPlayerSection();
    case "home":
      return renderHomeSection();
    case "dynamic":
      return renderDynamicSection();
    case "live":
      return renderLiveSection();
    case "video":
      return renderVideoSection();
    case "space":
      return renderSpaceSection();
    case "search":
      return renderSearchSection();
    case "area":
      return renderAreaSection();
    case "sponsorblock":
      return renderSponsorBlockSection();
    case "ai":
      return renderAiSection();
    case "misc":
      return renderMiscSection();
    case "tools":
      return renderToolsSection();
  }
}

function renderAll(): void {
  renderSidebar();
  renderContent();
}

async function bootOptions(): Promise<void> {
  const res = await sendBg<RoamingSettings>({ type: "GET_SETTINGS" });
  if (!res.ok || !res.data) {
    const area = document.getElementById("content-area");
    if (area) area.textContent = "加载设置失败，请尝试重新加载扩展。";
    return;
  }
  settings = res.data;

  const hash = location.hash.replace(/^#/, "") as SectionId;
  if (SECTIONS.some((s) => s.id === hash && (!s.secret || settings.hidden_unlocked))) {
    activeSection = hash;
  }

  const searchInput = document.getElementById("global-search") as HTMLInputElement | null;
  searchInput?.addEventListener("input", async () => {
    const raw = searchInput.value.trim();
    const lower = raw.toLowerCase();

    if (
      !settings.hidden_unlocked &&
      SECRET_UNLOCK_KEYWORDS.some((kw) => lower === kw.toLowerCase())
    ) {
      await patchSettings({ hidden_unlocked: true }, true);
      searchQuery = "";
      searchInput.value = "";
      activeSection = "sponsorblock";
      renderAll();
      toast("🔓 已解锁隐藏分区：「解锁地区限制」与「空降助手 (Re:BSB + AI)」已显示！", 4500);
      return;
    }

    searchQuery = raw;
    renderContent();
  });

  renderAll();
}

void bootOptions();
