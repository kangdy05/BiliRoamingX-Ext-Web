/**
 * ISOLATED-world Content Script Bridge (runs at document_start)
 *
 * Responsibilities:
 * 1. Reads RoamingSettings from chrome.storage.local, sanitizes into PublicPageSettings,
 *    mirrors a synchronous snapshot in sessionStorage (__brx_public_settings_v2__), and purges
 *    any legacy unredacted cache (__brx_settings_cache_v1__).
 * 2. Establishes a one-shot sealed MessageChannel with MAIN world and pushes live SETTINGS_SYNC updates.
 * 3. Validates and proxies ContentAllowedBgRequest RPC calls from MAIN world -> Background Service Worker,
 *    requiring a recent trusted user gesture for EXTERNAL_DOWNLOAD_ARIA2.
 * 4. Mounts a sleek floating "漫游X" quick settings button on document.body AFTER page load
 *    (strictly outside Vue's #app SSR tree so it NEVER causes Vue hydration errors!).
 */

import {
  CONTENT_ALLOWED_RPC_TYPES,
  type BgRequest,
  type BgResponse,
} from "../shared/messages.js";
import {
  normalizeSettings,
  type PublicPageSettings,
  type RoamingSettings,
  sanitizeSettingsForPage,
  STORAGE_KEY_SETTINGS,
} from "../shared/settings.js";

const PUBLIC_SESSION_CACHE_KEY = "__brx_public_settings_v2__";
const LEGACY_SESSION_CACHE_KEY = "__brx_settings_cache_v1__";
const ARIA2_GESTURE_WINDOW_MS = 3000;

let mainPort: MessagePort | null = null;
const pendingPorts = new Set<MessagePort>();
let handshakeSealed = false;
let latestPublicSettings: PublicPageSettings | null = null;
let lastTrustedGestureTs = -Infinity;

// Always purge any legacy unredacted cache immediately
try {
  window.sessionStorage.removeItem(LEGACY_SESSION_CACHE_KEY);
} catch {
  // ignore storage sandbox restrictions
}

// Track trusted user gestures in capture phase
const onTrustedPointerOrClick = (e: Event): void => {
  if (e.isTrusted === true) {
    lastTrustedGestureTs = performance.now();
  }
};

const onTrustedKeydown = (e: KeyboardEvent): void => {
  if (
    e.isTrusted === true &&
    (e.key === "Enter" || e.key === " " || e.code === "Enter" || e.code === "Space")
  ) {
    lastTrustedGestureTs = performance.now();
  }
};

window.addEventListener("click", onTrustedPointerOrClick, true);
window.addEventListener("pointerdown", onTrustedPointerOrClick, true);
window.addEventListener("keydown", onTrustedKeydown, true);

function pushSettingsToMain(settings: RoamingSettings): void {
  const pub = sanitizeSettingsForPage(settings);
  latestPublicSettings = pub;
  try {
    window.sessionStorage.setItem(PUBLIC_SESSION_CACHE_KEY, JSON.stringify(pub));
    window.sessionStorage.removeItem(LEGACY_SESSION_CACHE_KEY);
  } catch {
    // ignore storage quota or sandbox restrictions
  }
  if (handshakeSealed && mainPort) {
    mainPort.postMessage({
      kind: "SETTINGS_SYNC",
      settings: pub,
    });
  }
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

async function handleMainRpcCall(id: string, req: BgRequest): Promise<void> {
  const reply = (res: BgResponse) => {
    try {
      mainPort?.postMessage({
        kind: "RPC_REPLY",
        id,
        res,
      });
    } catch {
      // ignore closed port
    }
  };

  if (
    !req ||
    typeof req !== "object" ||
    typeof req.type !== "string" ||
    !CONTENT_ALLOWED_RPC_TYPES.has(req.type)
  ) {
    reply({ ok: false, error: "Forbidden RPC from MAIN world" });
    return;
  }

  if (
    req.type === "EXTERNAL_DOWNLOAD_ARIA2" &&
    performance.now() - lastTrustedGestureTs > ARIA2_GESTURE_WINDOW_MS
  ) {
    reply({ ok: false, error: "需要真实用户点击触发 Aria2 推送" });
    return;
  }

  try {
    const res = (await chrome.runtime.sendMessage(req)) as BgResponse | undefined;
    reply(res ?? { ok: false, error: "Empty response from background" });
  } catch (err) {
    reply({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

const onWindowMsg = (event: MessageEvent): void => {
  if (
    !handshakeSealed &&
    event.source === window &&
    event.data &&
    typeof event.data === "object" &&
    (event.data as { __brx_main_ping__?: unknown }).__brx_main_ping__ === 1
  ) {
    event.stopImmediatePropagation();
    connectPort();
  }
};

function connectPort(): void {
  if (handshakeSealed) return;
  const ch = new MessageChannel();
  const activePort = ch.port1;
  pendingPorts.add(activePort);

  activePort.onmessage = (portEvent: MessageEvent) => {
    const payload = portEvent.data as
      | { kind?: string; id?: string; req?: BgRequest }
      | undefined;
    if (!payload || typeof payload !== "object") return;

    if (!handshakeSealed) {
      if (payload.kind !== "MAIN_ACK") return;
      handshakeSealed = true;
      mainPort = activePort;
      pendingPorts.delete(activePort);
      for (const stale of pendingPorts) {
        try {
          stale.onmessage = null;
          stale.close();
        } catch {
          // ignore
        }
      }
      pendingPorts.clear();
      window.removeEventListener("message", onWindowMsg, true);
      if (latestPublicSettings) {
        mainPort.postMessage({
          kind: "SETTINGS_SYNC",
          settings: latestPublicSettings,
        });
      }
      return;
    }

    if (activePort !== mainPort) return;
    if (payload.kind === "RPC_CALL" && payload.id && payload.req) {
      void handleMainRpcCall(payload.id, payload.req);
    }
  };
  activePort.start?.();

  window.postMessage({ __brx_port_init__: 1 }, "*", [ch.port2]);
}

window.addEventListener("message", onWindowMsg, true);
connectPort();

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
    if (!e.isTrusted) return;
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
