/**
 * ISOLATED-world Content Script Bridge (runs at document_start)
 *
 * Responsibilities:
 * 1. Reads RoamingSettings from chrome.storage.local and mirrors a synchronous snapshot
 *    in sessionStorage so MAIN-world document_start hooks never race with async storage.
 * 2. Listens to chrome.storage.onChanged and pushes live SETTINGS_SYNC updates to MAIN world.
 * 3. Proxies typed BgRequest RPC calls from MAIN world -> Background Service Worker -> MAIN world.
 * 4. Mounts a sleek floating "漫游X" quick settings button on document.body AFTER page load
 *    (strictly outside Vue's #app SSR tree so it NEVER causes Vue hydration errors!).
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
// Mount non-intrusive floating "漫游X" settings button directly on document.body
// Strictly outside Vue #app tree -> ZERO SSR hydration conflicts & ZERO clipping
// =========================================================================
function mountFloatingEntry(): void {
  if (!document.body || document.getElementById("brx-nav-entry")) return;
  // Don't mount inside embedded player iframes
  if (window.self !== window.top) return;

  const btn = document.createElement("button");
  btn.id = "brx-nav-entry";
  btn.type = "button";
  btn.className = "brx-floating-entry";
  btn.title = "打开哔哩漫游X 扩展版设置";
  btn.textContent = "漫游X";
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    void chrome.runtime.sendMessage({ type: "OPEN_OPTIONS" } satisfies BgRequest);
  });
  document.body.appendChild(btn);
}

// Mount on window.load OR DOMContentLoaded + 1800ms (whichever fires first)
// so slow ad/tracking pixels never block mounting, while Vue SSR hydration finishes cleanly first!
if (document.readyState === "complete") {
  window.setTimeout(mountFloatingEntry, 300);
} else {
  const scheduleFallback = () => window.setTimeout(mountFloatingEntry, 1800);
  if (document.readyState === "interactive") {
    scheduleFallback();
  } else {
    document.addEventListener("DOMContentLoaded", scheduleFallback, { once: true });
  }
  window.addEventListener(
    "load",
    () => {
      window.setTimeout(mountFloatingEntry, 300);
    },
    { once: true }
  );
}
