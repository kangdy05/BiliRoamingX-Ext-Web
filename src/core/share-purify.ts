/**
 * Exact TypeScript port of BiliRoamingX ShareClick.kt:
 * - Resolves b23.tv short URLs to canonical URLs
 * - Strips all tracking query params, keeping ONLY BiliRoamingX's exact whitelist
 * - Preserves #reply* fragments
 * - Replaces BV with av when enable_av is ON
 */

import { replaceBvWithAv } from "../shared/bv-av.js";

interface WhitelistQuery {
  name: string;
  ignoredValues?: string[];
}

const WHITELIST_QUERIES: WhitelistQuery[] = [
  { name: "start_progress" },
  { name: "p", ignoredValues: ["1"] },
  { name: "t" },
  { name: "topic_id" },
  { name: "comment_on" },
  { name: "comment_root_id" },
  { name: "comment_secondary_id" },
  { name: "type" },
  { name: "itemsId" },
];

export function cleanBiliUrlSync(rawUrl: string, enableAv: boolean): string {
  try {
    const u = new URL(rawUrl);
    if (!u.hostname.endsWith("bilibili.com") && !u.hostname.endsWith("b23.tv")) {
      return rawUrl;
    }
    const kept = new URLSearchParams();
    for (const q of WHITELIST_QUERIES) {
      const v = u.searchParams.get(q.name);
      if (v && !(q.ignoredValues ?? []).includes(v)) {
        kept.set(q.name, v);
      }
    }
    u.search = kept.toString();
    if (!u.hash.startsWith("#reply")) {
      u.hash = "";
    }
    let out = u.toString();
    if (enableAv) {
      out = replaceBvWithAv(out);
    }
    return out;
  } catch {
    return enableAv ? replaceBvWithAv(rawUrl) : rawUrl;
  }
}

export async function purifyShareUrl(
  rawUrl: string,
  enableAv: boolean,
  fetchFn: typeof fetch = fetch
): Promise<string> {
  let target = rawUrl.trim();
  try {
    const parsed = new URL(target);
    if (parsed.hostname === "b23.tv" || parsed.hostname.endsWith(".b23.tv")) {
      const resp = await fetchFn(target, { method: "GET", redirect: "follow" });
      if (resp.url && resp.url !== target) {
        target = resp.url;
      }
    }
  } catch {
    // fall back to cleaning original
  }
  return cleanBiliUrlSync(target, enableAv);
}
