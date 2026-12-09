import type { BgRequest, BgResponse } from "../shared/messages.js";
import type { AreaCode, RoamingSettings } from "../shared/settings.js";

function sendBg<T = unknown>(req: BgRequest): Promise<BgResponse<T>> {
  return chrome.runtime.sendMessage(req);
}

function showStatus(msg: string): void {
  const el = document.getElementById("popup-status");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  window.setTimeout(() => {
    el.hidden = true;
  }, 3600);
}

async function initPopup(): Promise<void> {
  const res = await sendBg<RoamingSettings>({ type: "GET_SETTINGS" });
  if (!res.ok || !res.data) return;
  let settings = res.data;

  const chkMt = document.getElementById("chk-mt-stream") as HTMLInputElement;
  const chkSub = document.getElementById("chk-auto-sub") as HTMLInputElement;
  const chkSb = document.getElementById("chk-sb") as HTMLInputElement;
  const chkDl = document.getElementById("chk-ext-dl") as HTMLInputElement;
  const chkCharge = document.getElementById("chk-auto-charge") as HTMLInputElement;
  const pacCard = document.getElementById("pac-quick-card") as HTMLElement;
  const selPac = document.getElementById("sel-pac-region") as HTMLSelectElement;

  const render = () => {
    chkMt.checked = settings.ext_mt_stream_enabled;
    chkSub.checked = settings.auto_generate_subtitle;
    chkSb.checked = settings.sb_enabled;
    chkDl.checked = settings.external_downloader;
    chkCharge.checked = settings.ext_auto_charge_5b_enabled;

    const lblStream = document.getElementById("lbl-stream-detail");
    if (lblStream) {
      lblStream.textContent = `方案 1+2：${settings.ext_mt_stream_threads} 线程 · ${settings.ext_mt_stream_chunk_kb} KB · ${settings.ext_strip_pcdn ? "去PCDN开" : "去PCDN关"}`;
    }
    const lblSub = document.getElementById("lbl-sub-detail");
    if (lblSub) {
      const srvName =
        settings.subtitle_translate_server === "ai"
          ? "AI 翻译"
          : settings.subtitle_translate_server === "google"
            ? "谷歌翻译"
            : "微软翻译";
      lblSub.textContent = `当前引擎：${srvName}`;
    }
    const lblSb = document.getElementById("lbl-sb-detail");
    if (lblSb) {
      const aiMode =
        settings.ext_ai_sb_mode === "always"
          ? "纯本地AI"
          : settings.ext_ai_sb_mode === "fallback"
            ? "AI自动兜底"
            : "仅云端Re:BSB";
      lblSb.textContent = `模式：${aiMode}`;
    }
    const lblCharge = document.getElementById("lbl-charge-detail");
    if (lblCharge) {
      lblCharge.textContent = settings.ext_auto_charge_5b_uid
        ? `目标 UID：${settings.ext_auto_charge_5b_uid}${settings.ext_auto_charge_5b_uname ? ` (${settings.ext_auto_charge_5b_uname})` : ""}`
        : "尚未设置目标 UID";
    }

    const rowSb = document.getElementById("row-sb");
    if (rowSb) rowSb.hidden = !settings.hidden_unlocked;

    pacCard.hidden = !(settings.hidden_unlocked && settings.main_func && settings.area_pac_enabled);
    if (!pacCard.hidden) {
      selPac.value = settings.area_pac_active_region;
    }
  };

  const patch = async (p: Partial<RoamingSettings>) => {
    const r = await sendBg<RoamingSettings>({ type: "SAVE_SETTINGS", patch: p });
    if (r.ok && r.data) {
      settings = r.data;
      render();
      showStatus("设置已保存");
    }
  };

  render();

  chkMt.addEventListener("change", () => void patch({ ext_mt_stream_enabled: chkMt.checked }));
  chkSub.addEventListener("change", () => void patch({ auto_generate_subtitle: chkSub.checked }));
  chkSb.addEventListener("change", () => void patch({ sb_enabled: chkSb.checked }));
  chkDl.addEventListener("change", () => void patch({ external_downloader: chkDl.checked }));
  chkCharge.addEventListener("change", () =>
    void patch({ ext_auto_charge_5b_enabled: chkCharge.checked })
  );
  selPac.addEventListener("change", () =>
    void patch({ area_pac_active_region: selPac.value as AreaCode })
  );

  document.getElementById("btn-open-options")?.addEventListener("click", () => {
    void chrome.runtime.openOptionsPage();
  });

  document.getElementById("btn-copy-clean-url")?.addEventListener("click", async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) {
      showStatus("无法获取当前标签页链接");
      return;
    }
    const r = await sendBg<{ url: string }>({ type: "PURIFY_SHARE_URL", url: tab.url });
    const clean = r.ok && r.data?.url ? r.data.url : tab.url;
    await navigator.clipboard.writeText(clean);
    showStatus(`已复制纯净链接：${clean.slice(0, 44)}`);
  });

  document.getElementById("btn-charge-now")?.addEventListener("click", async () => {
    showStatus("正在检查 5B 币券余额…");
    const r = await sendBg<{ ok: boolean; message: string }>({ type: "AUTO_CHARGE_RUN_NOW" });
    showStatus(r.data?.message || r.error || "检查完成");
  });
}

void initPopup();
