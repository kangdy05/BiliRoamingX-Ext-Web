/**
 * Subtitle translators & format converters (exact port of BiliRoamingX Translator.kt + SubtitleHelper.kt):
 * - Microsoft Translator (Edge JWT auth + Cognitive API v3.0)
 * - Google Translator (translate_a/t + tk signature)
 * - Traditional -> Simplified Chinese (opencc-js t->cn + s2cn fixups)
 * - ASS / SRT / VTT <-> Bilibili BCC JSON conversion
 */

import * as OpenCC from "opencc-js";
import type { SubtitleCue } from "../shared/messages.js";

// =========================================================================
// Traditional -> Simplified Chinese (t2cn + s2cn)
// =========================================================================
let cachedConverter: ((text: string) => string) | null = null;

export function convertTraditionalToSimplified(text: string): string {
  if (!cachedConverter) {
    cachedConverter = OpenCC.Converter({ from: "twp", to: "cn" });
  }
  return cachedConverter(text).replace(/妳/g, "你").replace(/掰掰/g, "拜拜");
}

export function convertLinesT2Cn(lines: string[]): string[] {
  return lines.map((line) => convertTraditionalToSimplified(line));
}

// =========================================================================
// Microsoft Translator (Edge Auth + Cognitive API v3.0)
// =========================================================================
let msToken: string | null = null;
let msTokenExpireAt = 0;

async function getMicrosoftToken(fetchFn: typeof fetch): Promise<string | null> {
  if (msToken && Date.now() < msTokenExpireAt) return msToken;
  try {
    const resp = await fetchFn("https://edge.microsoft.com/translate/auth");
    if (!resp.ok) return null;
    const token = (await resp.text()).trim();
    if (!/^[a-zA-Z0-9\-_]+(\.[a-zA-Z0-9\-_]+){2}$/.test(token)) return null;
    let expMs = Date.now() + 8 * 60 * 1000;
    try {
      const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as {
        exp?: number;
      };
      if (typeof payload.exp === "number") {
        expMs = payload.exp * 1000 - 120_000;
      }
    } catch {
      // default 8 min
    }
    msToken = token;
    msTokenExpireAt = expMs;
    return token;
  } catch {
    return null;
  }
}

export async function translateWithMicrosoft(
  texts: string[],
  fetchFn: typeof fetch = fetch
): Promise<string[]> {
  if (!texts.length) return [];
  const token = await getMicrosoftToken(fetchFn);
  if (!token) return [];
  const out: string[] = [];
  // Cognitive API accepts up to 100 items / 50k chars per call
  for (let i = 0; i < texts.length; i += 80) {
    const slice = texts.slice(i, i + 80);
    const resp = await fetchFn(
      "https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&to=zh-CHS",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(slice.map((Text) => ({ Text }))),
      }
    );
    if (!resp.ok) return [];
    const arr = (await resp.json()) as Array<{ translations?: Array<{ text?: string }> }>;
    for (let j = 0; j < slice.length; j++) {
      out.push(arr[j]?.translations?.[0]?.text ?? slice[j]);
    }
  }
  return out;
}

// =========================================================================
// Google Translator (translate_a/t + tk calculation)
// =========================================================================
function rl(a: number, b: string): number {
  let g = a;
  for (let c = 0; c <= b.length - 2; c += 3) {
    const d = b[c + 2];
    const e = d >= "a" ? d.charCodeAt(0) - 87 : Number(d);
    const f = b[c + 1] === "+" ? g >>> e : g << e;
    g = b[c] === "+" ? (g + f) & 0xffffffff : g ^ f;
  }
  return g;
}

function calcGoogleTk(text: string): string {
  const hours = Math.floor(Date.now() / 3_600_000);
  const d = hours;
  const e = 0;
  const bytes = new TextEncoder().encode(text);
  let f = d;
  for (let i = 0; i < bytes.length; i++) {
    f += bytes[i];
    f = rl(f, "+-a^+6");
  }
  f = rl(f, "+-3^+b+-f");
  f ^= e;
  if (f < 0) f = (f & 0x7fffffff) + 0x80000000;
  f %= 1e6;
  return `${f}.${f ^ d}`;
}

export async function translateWithGoogle(
  texts: string[],
  fetchFn: typeof fetch = fetch
): Promise<string[]> {
  if (!texts.length) return [];
  const out: string[] = [];
  for (let i = 0; i < texts.length; i += 60) {
    const slice = texts.slice(i, i + 60);
    const tk = calcGoogleTk(slice.join(""));
    const body = new URLSearchParams();
    for (const q of slice) body.append("q", q);
    const resp = await fetchFn(
      `https://translate.googleapis.com/translate_a/t?sl=auto&tl=zh-CN&client=te_lib&tk=${encodeURIComponent(tk)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
        },
        body: body.toString(),
      }
    );
    if (!resp.ok) return [];
    const arr = (await resp.json()) as unknown[];
    for (let j = 0; j < slice.length; j++) {
      const item = arr[j];
      if (Array.isArray(item) && typeof item[0] === "string") out.push(item[0]);
      else if (typeof item === "string") out.push(item);
      else out.push(slice[j]);
    }
  }
  return out;
}

// =========================================================================
// Subtitle Format Converters (ASS / SRT / VTT <-> Bilibili BCC)
// =========================================================================
const ASS_STYLE_REGEX = /\{.*?\}/g;
const VTT_SRT_TIMELINE_REGEX =
  /(?:(\d{2,4}):)?(\d{2}):(\d{2}[.,]\d{2,3})\s*-->\s*(?:(\d{2,4}):)?(\d{2}):(\d{2}[.,]\d{2,3})/;
const CUE_STYLE_REGEX = /(^-+\s?)|(<.*?>)|(\{.*?\})/g;

export function assToBcc(ass: string): { body: SubtitleCue[] } {
  const lines = ass.split(/\r?\n/);
  let layerIdx = -1;
  let startIdx = -1;
  let endIdx = -1;
  let textIdx = -1;
  let formatParsed = false;

  const toSec = (t: string): number => {
    const [h, m, s] = t.trim().split(":");
    return Number(h) * 3600 + Number(m) * 60 + Number(s);
  };

  interface Entry {
    layer: number;
    from: number;
    to: number;
    text: string;
    handled: boolean;
  }
  const entries: Entry[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!formatParsed && line.startsWith("[Events]")) {
      const fmt = lines[i + 1] ?? "";
      if (!fmt.startsWith("Format:")) continue;
      const names = fmt
        .slice("Format:".length)
        .split(",")
        .map((s) => s.trim());
      layerIdx = names.indexOf("Layer");
      startIdx = names.indexOf("Start");
      endIdx = names.indexOf("End");
      textIdx = names.indexOf("Text");
      if (layerIdx >= 0 && startIdx >= 0 && endIdx >= 0 && textIdx >= 0) {
        formatParsed = true;
      }
    } else if (formatParsed && line.startsWith("Dialogue:")) {
      const raw = line.slice("Dialogue:".length).trim();
      const parts: string[] = [];
      let rem = raw;
      for (let k = 0; k < textIdx; k++) {
        const comma = rem.indexOf(",");
        if (comma < 0) break;
        parts.push(rem.slice(0, comma));
        rem = rem.slice(comma + 1);
      }
      parts.push(rem);
      if (parts.length > textIdx) {
        const text = parts[textIdx]
          .replace(ASS_STYLE_REGEX, "")
          .replace(/\\h/g, " ")
          .replace(/\\N/gi, "\n")
          .trim();
        if (text) {
          entries.push({
            layer: Number(parts[layerIdx]) || 0,
            from: toSec(parts[startIdx]),
            to: toSec(parts[endIdx]),
            text,
            handled: false,
          });
        }
      }
    }
  }

  const body: SubtitleCue[] = [];
  for (const e of entries) {
    if (e.handled) continue;
    const same = entries
      .filter((x) => x.from === e.from && x.to === e.to)
      .sort((a, b) => b.layer - a.layer);
    same.forEach((x) => (x.handled = true));
    body.push({
      from: e.from,
      to: e.to,
      location: 2,
      content: same.map((x) => x.text).join("\n"),
    });
  }
  return { body };
}

export function vttOrSrtToBcc(raw: string): { body: SubtitleCue[] } {
  const body: SubtitleCue[] = [];
  const lines = raw.split(/\r?\n/);
  let from = 0;
  let to = 0;
  let buf: string[] = [];
  let inCue = false;

  const clean = (s: string) =>
    s
      .replace(CUE_STYLE_REGEX, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ")
      .replace(/&lrm;|&rlm;/g, "");

  for (const line of lines) {
    const m = line.match(VTT_SRT_TIMELINE_REGEX);
    if (m) {
      if (inCue && buf.length) {
        body.push({ from, to, location: 2, content: buf.join("\n") });
      }
      from = (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3].replace(",", "."));
      to = (Number(m[4] || 0) * 3600) + Number(m[5]) * 60 + Number(m[6].replace(",", "."));
      buf = [];
      inCue = true;
    } else if (inCue && line.trim()) {
      buf.push(clean(line));
    } else if (inCue && !line.trim()) {
      if (buf.length) {
        body.push({ from, to, location: 2, content: buf.join("\n") });
      }
      buf = [];
      inCue = false;
    }
  }
  if (inCue && buf.length) {
    body.push({ from, to, location: 2, content: buf.join("\n") });
  }
  return { body };
}

export function bccToSrt(body: SubtitleCue[]): string {
  const fmt = (sec: number): string => {
    const totalMs = Math.max(0, Math.round(sec * 1000));
    const ms = totalMs % 1000;
    const totalSec = Math.floor(totalMs / 1000);
    const s = totalSec % 60;
    const m = Math.floor(totalSec / 60) % 60;
    const h = Math.floor(totalSec / 3600);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
  };
  return body
    .map((cue, idx) => `${idx + 1}\n${fmt(cue.from)} --> ${fmt(cue.to)}\n${cue.content.trim()}\n`)
    .join("\n");
}
