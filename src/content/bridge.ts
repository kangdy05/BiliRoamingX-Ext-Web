/**
 * ISOLATED-world Content Script Bridge (runs at document_start)
 *
 * Responsibilities:
 * 1. Reads RoamingSettings from chrome.storage.local and mirrors a synchronous snapshot
 *    in sessionStorage so MAIN-world document_start hooks never race with async storage.
 * 2. Listens to chrome.storage.onChanged and pushes live SETTINGS_SYNC updates to MAIN world.
 * 3. Proxies typed BgRequest RPC calls from MAIN world -> Background Service Worker -> MAIN world.
 * 4. Injects a clean, native-looking "漫游X" settings shortcut button into Bilibili's navbar.
 */

import { BRIDGE_CHANNEL, type BgRequest, type BgResponse } from "../shared/messages.js";
import {
  normalizeSettings,
  type RoamingSettings,
  STORAGE_KEY_SETTINGS,
} from "../shared/settings.js";

const SESSION_CACHE_KEY = "__brx_settings_cache_v1__";

let latestSettings: RoamingSettings | null = null;

function pushSettingsToMain(settings: RoamingSettings): void {
  latestSettings = settings;
  try {
    window.sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota or sandbox restrictions
  }
  window.postMessage(
    {
      channel: BRIDGE_CHANNEL,
      direction: "to-main",
      kind: "SETTINGS_SYNC",
      settings,
    },
    "*"
  );
}

async function syncInitialSettings(): Promise<void> {
  try {
    const res = await chrome.storage.local.get(STORAGE_KEY_SETTINGS);
    const normalized = normalizeSettings(
      res[STORAGE_KEY_SETTINGS] as Partial<RoamingSettings> | undefined
    );
    pushSettingsToMain(normalized);
  } catch {
    // fallback already handled by DEFAULT_SETTINGS in MAIN world
  }
}

// Listen for MAIN-world requests
window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window || !event.data || typeof event.data !== "object") return;
  const payload = event.data as {
    channel?: string;
    direction?: string;
    kind?: string;
    id?: string;
    req?: BgRequest;
  };
  if (payload.channel !== BRIDGE_CHANNEL || payload.direction !== "to-bg") return;

  if (payload.kind === "MAIN_READY") {
    if (latestSettings) {
      pushSettingsToMain(latestSettings);
    } else {
      void syncInitialSettings();
    }
    return;
  }

  if (payload.kind === "RPC_CALL" && payload.id && payload.req) {
    const reqId = payload.id;
    chrome.runtime
      .sendMessage(payload.req)
      .then((res: BgResponse) => {
        window.postMessage(
          {
            channel: BRIDGE_CHANNEL,
            direction: "to-main",
            kind: "RPC_REPLY",
            id: reqId,
            res: res ?? { ok: false, error: "Empty response from background" },
          },
          "*"
        );
      })
      .catch((err) => {
        window.postMessage(
          {
            channel: BRIDGE_CHANNEL,
            direction: "to-main",
            kind: "RPC_REPLY",
            id: reqId,
            res: { ok: false, error: err instanceof Error ? err.message : String(err) },
          },
          "*"
        );
      });
  }
});

// Live settings push whenever options/popup modifies chrome.storage.local
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes[STORAGE_KEY_SETTINGS]) return;
  const normalized = normalizeSettings(
    changes[STORAGE_KEY_SETTINGS].newValue as Partial<RoamingSettings> | undefined
  );
  pushSettingsToMain(normalized);
});

void syncInitialSettings();

// =========================================================================
// Inject native-styled "漫游X" entry button into Bilibili top header
// =========================================================================
function injectNavbarEntry(): void {
  if (document.getElementById("brx-nav-entry")) return;
  const targets = [
    ".right-entry",
    ".bili-header__bar .right-entry",
    ".link-navbar .right-part",
    "#internationalHeader .nav-user-center",
  ];

  let container: Element | null = null;
  for (const sel of targets) {
    container = document.querySelector(sel);
    if (container) break;
  }
  if (!container) return;

  const btn = document.createElement("button");
  btn.id = "brx-nav-entry";
  btn.type = "button";
  btn.className = "brx-nav-btn";
  btn.title = "打开哔哩漫游X 扩展版设置";
  btn.textContent = "漫游X";
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    void chrome.runtime.sendMessage({ type: "OPEN_OPTIONS" } satisfies BgRequest);
  });

  if (container.tagName === "UL") {
    const li = document.createElement("li");
    li.className = "right-entry-item brx-nav-li";
    li.appendChild(btn);
    container.prepend(li);
  } else {
    container.prepend(btn);
  }
}

function bootNavbarObserver(): void {
  injectNavbarEntry();
  let tries = 0;
  const timer = window.setInterval(() => {
    tries++;
    injectNavbarEntry();
    if (document.getElementById("brx-nav-entry") || tries > 20) {
      window.clearInterval(timer);
    }
  }, 800);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootNavbarObserver, { once: true });
} else {
  bootNavbarObserver();
}
