/**
 * MAIN-world Bridge Client, Public Settings Store & Toast Utility.
 * - Reads synchronous PublicPageSettings snapshot from sessionStorage (__brx_public_settings_v2__)
 *   at document_start so network/playinfo hooks never miss early payloads and never see secrets.
 * - Establishes a one-shot sealed MessageChannel with the ISOLATED bridge.
 * - Restricts outbound RPC calls to ContentAllowedBgRequest.
 */

import type { BgResponse, ContentAllowedBgRequest } from "../shared/messages.js";
import {
  DEFAULT_SETTINGS,
  type PublicPageSettings,
  sanitizeSettingsForPage,
} from "../shared/settings.js";

const PUBLIC_SESSION_CACHE_KEY = "__brx_public_settings_v2__";

type SettingsListener = (settings: PublicPageSettings) => void;

const listeners = new Set<SettingsListener>();
const readyWaiters = new Set<(settings: PublicPageSettings) => void>();
const pendingRpc = new Map<
  string,
  { resolve: (res: BgResponse) => void; timer: number }
>();
const outboundQueue: Array<{ kind: "RPC_CALL"; id: string; req: ContentAllowedBgRequest }> = [];

let hasAuthoritativeSettings = false;
let settingsGeneration = 0;
let port: MessagePort | null = null;
let bridgeInitialized = false;
let rpcSeq = 0;

function normalizePublicSettings(raw: Partial<PublicPageSettings>): PublicPageSettings {
  const base = sanitizeSettingsForPage(raw);
  return {
    ...base,
    has_ai_configured:
      typeof raw.has_ai_configured === "boolean" ? raw.has_ai_configured : base.has_ai_configured,
    has_ai_video_filter_prompt:
      typeof raw.has_ai_video_filter_prompt === "boolean"
        ? raw.has_ai_video_filter_prompt
        : base.has_ai_video_filter_prompt,
    has_area_servers:
      typeof raw.has_area_servers === "boolean" ? raw.has_area_servers : base.has_area_servers,
  };
}

function loadCachedSync(): PublicPageSettings {
  try {
    const raw = window.sessionStorage.getItem(PUBLIC_SESSION_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PublicPageSettings>;
      hasAuthoritativeSettings = true;
      return normalizePublicSettings(parsed);
    }
  } catch {
    // ignore
  }
  hasAuthoritativeSettings = false;
  return sanitizeSettingsForPage(DEFAULT_SETTINGS);
}

let currentSettings: PublicPageSettings = loadCachedSync();

export function getSettings(): PublicPageSettings {
  return currentSettings;
}

export function getSettingsGeneration(): number {
  return settingsGeneration;
}

export function isSettingsReady(): boolean {
  return hasAuthoritativeSettings;
}

export function waitForSettingsReady(timeoutMs = 80): Promise<PublicPageSettings> {
  if (hasAuthoritativeSettings) {
    return Promise.resolve(currentSettings);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (s: PublicPageSettings) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      readyWaiters.delete(finish);
      resolve(s);
    };
    const timer = window.setTimeout(() => {
      finish(currentSettings);
    }, timeoutMs);
    readyWaiters.add(finish);
  });
}

export function onSettingsChange(fn: SettingsListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notifySettings(next: PublicPageSettings): void {
  currentSettings = next;
  hasAuthoritativeSettings = true;
  settingsGeneration++;

  if (readyWaiters.size > 0) {
    const waiters = Array.from(readyWaiters);
    readyWaiters.clear();
    for (const resolveWaiter of waiters) {
      try {
        resolveWaiter(next);
      } catch {
        // isolate waiter errors
      }
    }
  }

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

  const onInitPort = (event: MessageEvent) => {
    if (
      event.source !== window ||
      !event.data ||
      typeof event.data !== "object" ||
      (event.data as { __brx_port_init__?: unknown }).__brx_port_init__ !== 1 ||
      !event.ports?.[0]
    ) {
      return;
    }

    event.stopImmediatePropagation();
    window.removeEventListener("message", onInitPort, true);

    const chPort = event.ports[0];
    port = chPort;
    chPort.onmessage = (portEvent: MessageEvent) => {
      const msg = portEvent.data as
        | { kind?: "SETTINGS_SYNC"; settings?: Partial<PublicPageSettings> }
        | { kind?: "RPC_REPLY"; id?: string; res?: BgResponse }
        | undefined;
      if (!msg || typeof msg !== "object") return;

      if (msg.kind === "SETTINGS_SYNC" && msg.settings) {
        notifySettings(normalizePublicSettings(msg.settings));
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
    };
    chPort.start?.();

    chPort.postMessage({ kind: "MAIN_ACK" });

    while (outboundQueue.length > 0) {
      const queued = outboundQueue.shift()!;
      if (pendingRpc.has(queued.id)) {
        chPort.postMessage(queued);
      }
    }
  };

  window.addEventListener("message", onInitPort, true);

  if (!port) {
    window.postMessage({ __brx_main_ping__: 1 }, "*");
  }
}

export function callBg<T = unknown>(
  req: ContentAllowedBgRequest,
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

    const payload = { kind: "RPC_CALL" as const, id, req };
    if (port) {
      port.postMessage(payload);
    } else {
      outboundQueue.push(payload);
    }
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
