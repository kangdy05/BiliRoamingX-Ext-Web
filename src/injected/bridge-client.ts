/**
 * MAIN-world Bridge Client, Settings Store & Toast Utility.
 * Reads synchronous sessionStorage cache at document_start so network/playinfo hooks
 * never miss early page payloads, then receives authoritative SETTINGS_SYNC from ISOLATED world.
 */

import { BRIDGE_CHANNEL, type BgRequest, type BgResponse } from "../shared/messages.js";
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  type RoamingSettings,
} from "../shared/settings.js";

const SESSION_CACHE_KEY = "__brx_settings_cache_v1__";

type SettingsListener = (settings: RoamingSettings) => void;

const listeners = new Set<SettingsListener>();
const pendingRpc = new Map<
  string,
  { resolve: (res: BgResponse) => void; timer: number }
>();

let currentSettings: RoamingSettings = loadCachedSync();
let bridgeInitialized = false;
let rpcSeq = 0;

function loadCachedSync(): RoamingSettings {
  try {
    const raw = window.sessionStorage.getItem(SESSION_CACHE_KEY);
    if (raw) {
      return normalizeSettings(JSON.parse(raw) as Partial<RoamingSettings>);
    }
  } catch {
    // ignore
  }
  return structuredClone(DEFAULT_SETTINGS);
}

export function getSettings(): RoamingSettings {
  return currentSettings;
}

export function onSettingsChange(fn: SettingsListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notifySettings(next: RoamingSettings): void {
  currentSettings = next;
  for (const fn of listeners) {
    try {
      fn(next);
    } catch {
      // isolate listener errors
    }
  }
}

export function initBridgeClient(): void {
  if (bridgeInitialized) return;
  bridgeInitialized = true;

  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window || !event.data || typeof event.data !== "object") return;
    const msg = event.data as {
      channel?: string;
      direction?: string;
      kind?: string;
      settings?: Partial<RoamingSettings>;
      id?: string;
      res?: BgResponse;
    };
    if (msg.channel !== BRIDGE_CHANNEL || msg.direction !== "to-main") return;

    if (msg.kind === "SETTINGS_SYNC" && msg.settings) {
      notifySettings(normalizeSettings(msg.settings));
      return;
    }

    if (msg.kind === "RPC_REPLY" && msg.id) {
      const entry = pendingRpc.get(msg.id);
      if (entry) {
        window.clearTimeout(entry.timer);
        pendingRpc.delete(msg.id);
        entry.resolve(msg.res ?? { ok: false, error: "Empty reply" });
      }
    }
  });

  window.postMessage(
    {
      channel: BRIDGE_CHANNEL,
      direction: "to-bg",
      kind: "MAIN_READY",
    },
    "*"
  );
}

export function callBg<T = unknown>(
  req: BgRequest,
  timeoutMs = 30_000
): Promise<BgResponse<T>> {
  return new Promise((resolve) => {
    const id = `brx_${Date.now()}_${++rpcSeq}`;
    const timer = window.setTimeout(() => {
      pendingRpc.delete(id);
      resolve({ ok: false, error: `RPC timeout (${req.type})` });
    }, timeoutMs);

    pendingRpc.set(id, {
      resolve: (r) => resolve(r as BgResponse<T>),
      timer,
    });

    window.postMessage(
      {
        channel: BRIDGE_CHANNEL,
        direction: "to-bg",
        kind: "RPC_CALL",
        id,
        req,
      },
      "*"
    );
  });
}

export function logDebug(
  tag: string,
  message: string,
  level: "info" | "warn" | "error" = "info"
): void {
  if (!currentSettings.debug && level !== "error") return;
  void callBg({ type: "APPEND_LOG", level, tag, message }, 5000);
}

// =========================================================================
// In-Page Toast Helper
// =========================================================================
export function showToast(
  text: string,
  opts?: { durationMs?: number; actionLabel?: string; onAction?: () => void }
): void {
  const mount = () => {
    let host = document.getElementById("brx-toast-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "brx-toast-host";
      (document.body || document.documentElement).appendChild(host);
    }

    const toast = document.createElement("div");
    toast.className = "brx-toast";

    const span = document.createElement("span");
    span.textContent = text;
    toast.appendChild(span);

    if (opts?.actionLabel && opts?.onAction) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "brx-toast-action";
      btn.textContent = opts.actionLabel;
      btn.addEventListener("click", () => {
        try {
          opts.onAction?.();
        } finally {
          toast.remove();
        }
      });
      toast.appendChild(btn);
    }

    host.appendChild(toast);
    const ms = opts?.durationMs ?? 3500;
    window.setTimeout(() => {
      toast.remove();
    }, ms);
  };

  if (document.body) {
    mount();
  } else {
    window.addEventListener("DOMContentLoaded", mount, { once: true });
  }
}
