/**
 * Dual-mode Area Limit Unlocker (per user choice 3A):
 * 1. HTTP Parser / Reverse-Proxy URL mode (cn_server / hk_server / tw_server / th_server)
 * 2. Optional chrome.proxy PAC routing mode (default OFF; when enabled, routes Bilibili Bangumi/OGV APIs
 *    to local Clash per-region proxy ports e.g. 127.0.0.1:17891-17893 without interfering when disabled)
 */

import type { AreaCode, RoamingSettings } from "../shared/settings.js";

const BILI_BANGUMI_HOST_PATHS = [
  "/pgc/player/web/playurl",
  "/pgc/player/web/v2/playurl",
  "/pgc/view/web/season",
  "/pgc/view/v2/app/season",
  "/intl/gateway/v2/ogv/playurl",
  "/intl/gateway/v2/ogv/view/app/season",
];

function normalizeServerBase(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s.replace(/\/+$/, "");
  return `https://${s.replace(/\/+$/, "")}`;
}

export function getConfiguredAreaServer(settings: RoamingSettings, area: AreaCode): string {
  switch (area) {
    case "cn":
      return normalizeServerBase(settings.cn_server);
    case "hk":
      return normalizeServerBase(settings.hk_server);
    case "tw":
      return normalizeServerBase(settings.tw_server);
    case "th":
      return normalizeServerBase(settings.th_server);
  }
}

export function inferAreasFromTitle(title: string): AreaCode[] {
  if (/僅限台灣|仅限台湾|（台）|\[台\]/.test(title)) return ["tw", "hk", "th"];
  if (/僅限香港|仅限香港|（港）|\[港\]/.test(title)) return ["hk", "tw", "th"];
  if (/僅限港澳台|仅限港澳台|港澳台/.test(title)) return ["hk", "tw", "th"];
  if (/僅限東南亞|仅限东南亚|泰区|东南亚/.test(title)) return ["th", "hk", "tw"];
  return ["hk", "tw", "th", "cn"];
}

export async function fetchViaAreaServer(params: {
  settings: RoamingSettings;
  endpoint: "playurl" | "season" | "search";
  queryParams: Record<string, string>;
  preferredAreas?: AreaCode[];
  fetchFn?: typeof fetch;
}): Promise<{ ok: boolean; area?: AreaCode; data?: unknown; error?: string }> {
  const { settings, endpoint, queryParams } = params;
  const fetchFn = params.fetchFn ?? fetch;

  if (!settings.main_func) {
    return { ok: false, error: "解锁地区限制未开启" };
  }

  const order: AreaCode[] = params.preferredAreas?.length
    ? params.preferredAreas
    : ["hk", "tw", "th", "cn"];

  const qs = new URLSearchParams(queryParams);

  for (const area of order) {
    const base = getConfiguredAreaServer(settings, area);
    if (!base) continue;

    let path: string;
    if (endpoint === "playurl") {
      path = area === "th" ? "/intl/gateway/v2/ogv/playurl" : "/pgc/player/web/v2/playurl";
    } else if (endpoint === "season") {
      path = area === "th" ? "/intl/gateway/v2/ogv/view/app/season" : "/pgc/view/web/season";
    } else {
      path =
        area === "th"
          ? "/intl/gateway/v2/app/search/type"
          : "/x/web-interface/search/type";
    }

    const url = `${base}${path}?${qs.toString()}&area=${area}`;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      const resp = await fetchFn(url, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!resp.ok) continue;
      const json = (await resp.json()) as { code?: number };
      if (json && json.code === 0) {
        return { ok: true, area, data: json };
      }
    } catch {
      // try next area
    }
  }

  return { ok: false, error: "已配置的地区解析/反代服务器均未能返回有效结果" };
}

/**
 * Converts a proxy URL like "http://127.0.0.1:17891" or "socks5://127.0.0.1:17891"
 * into a Chromium PAC directive ("PROXY 127.0.0.1:17891" or "SOCKS5 127.0.0.1:17891").
 */
export function parseProxyUrlToPacDirective(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    const u = new URL(s.includes("://") ? s : `http://${s}`);
    if (!u.hostname || !u.port) return null;
    const proto = u.protocol.toLowerCase();
    if (proto === "socks5:" || proto === "socks:") {
      return `SOCKS5 ${u.hostname}:${u.port}`;
    }
    if (proto === "https:") {
      return `HTTPS ${u.hostname}:${u.port}`;
    }
    return `PROXY ${u.hostname}:${u.port}`;
  } catch {
    return null;
  }
}

export function getPacProxyForRegion(settings: RoamingSettings, region: AreaCode): string {
  switch (region) {
    case "hk":
      return settings.area_pac_hk_proxy;
    case "tw":
      return settings.area_pac_tw_proxy;
    case "th":
      return settings.area_pac_th_proxy;
    case "cn":
      return settings.area_pac_cn_proxy;
  }
}

/**
 * Generates a minimal, surgical PAC script that ONLY proxies Bilibili Bangumi/OGV API endpoints
 * through the active regional Clash port, leaving ALL other traffic (including normal videos & websites) DIRECT.
 */
export function buildRegionPacScript(settings: RoamingSettings): string | null {
  if (!settings.main_func || !settings.area_pac_enabled) return null;
  const rawProxy = getPacProxyForRegion(settings, settings.area_pac_active_region);
  const directive = parseProxyUrlToPacDirective(rawProxy);
  if (!directive) return null;

  const pathsJson = JSON.stringify(BILI_BANGUMI_HOST_PATHS);
  return `function FindProxyForURL(url, host) {
  if (host === "api.bilibili.com" || host === "api.global.bilibili.com" || host === "app.global.bilibili.com") {
    var paths = ${pathsJson};
    for (var i = 0; i < paths.length; i++) {
      if (url.indexOf(paths[i]) !== -1) {
        return "${directive}; DIRECT";
      }
    }
  }
  return "DIRECT";
}`;
}

export async function applyAreaPacSettings(settings: RoamingSettings): Promise<{ applied: boolean; detail: string }> {
  if (typeof chrome === "undefined" || !chrome.proxy?.settings) {
    return { applied: false, detail: "chrome.proxy API 不可用" };
  }
  const pacScript = buildRegionPacScript(settings);
  if (!pacScript) {
    await new Promise<void>((resolve) => {
      chrome.proxy.settings.clear({ scope: "regular" }, () => resolve());
    });
    return { applied: false, detail: "PAC 代理已关闭并恢复浏览器默认代理" };
  }
  await new Promise<void>((resolve) => {
    chrome.proxy.settings.set(
      {
        scope: "regular",
        value: {
          mode: "pac_script",
          pacScript: { data: pacScript },
        },
      },
      () => resolve()
    );
  });
  return {
    applied: true,
    detail: `PAC 分流已启用（当前地区：${settings.area_pac_active_region.toUpperCase()}）`,
  };
}
