/**
 * Subtitle translators & format converters (exact port of BiliRoamingX Translator.kt + SubtitleHelper.kt):
 * - Microsoft Translator (Edge JWT auth + Cognitive API v3.0)
 * - Google Translator (translate_a/single?client=gtx with exact line preservation + concurrency-5 fallback)
 * - Traditional -> Simplified Chinese (opencc-js/t2cn + s2cn fixups)
 * - Re-exported ASS / SRT / VTT <-> Bilibili BCC JSON conversion from ./subtitle-formats.js
 */

import * as OpenCC from "opencc-js/t2cn";

export { assToBcc, bccToSrt, vttOrSrtToBcc } from "./subtitle-formats.js";

// =========================================================================
// Traditional -> Simplified Chinese (t2cn + s2cn)
// =========================================================================
let cachedConverter: ((text: string) => string) | null = null;

export function convertTraditionalToSimplified(text: string): string {
  if (!cachedConverter) {
    const converterFn =
      OpenCC.Converter ??
      (OpenCC as unknown as { default?: { Converter?: typeof OpenCC.Converter } }).default?.Converter;
    cachedConverter = converterFn({ from: "twp", to: "cn" });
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
// Google Translator (translate_a/single?client=gtx)
// =========================================================================
const GOOGLE_BATCH_MAX_LINES = 50;
const GOOGLE_BATCH_MAX_CHARS = 3500;
const GOOGLE_FALLBACK_CONCURRENCY = 5;

async function requestGoogleTranslate(
  text: string,
  fetchFn: typeof fetch
): Promise<string | null> {
  try {
    const resp = await fetchFn(
      "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
        },
        body: `q=${encodeURIComponent(text)}`,
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as unknown;
    if (!Array.isArray(data) || !Array.isArray(data[0])) return null;
    let translated = "";
    for (const seg of data[0] as unknown[]) {
      if (Array.isArray(seg) && typeof seg[0] === "string") {
        translated += seg[0];
      }
    }
    return translated;
  } catch {
    return null;
  }
}

export async function translateWithGoogle(
  texts: string[],
  fetchFn: typeof fetch = fetch
): Promise<string[]> {
  if (!texts.length) return [];

  const out = [...texts];
  const nonEmpty: Array<{ idx: number; text: string }> = [];
  for (let i = 0; i < texts.length; i++) {
    const norm = String(texts[i] ?? "").replace(/[\r\n]+/g, " ").trim();
    if (norm) {
      nonEmpty.push({ idx: i, text: norm });
    }
  }

  if (nonEmpty.length === 0) {
    return out;
  }

  const batches: Array<Array<{ idx: number; text: string }>> = [];
  let curBatch: Array<{ idx: number; text: string }> = [];
  let curChars = 0;
  for (const item of nonEmpty) {
    const nextChars = curChars + (curBatch.length > 0 ? 1 : 0) + item.text.length;
    if (
      curBatch.length > 0 &&
      (curBatch.length >= GOOGLE_BATCH_MAX_LINES || nextChars > GOOGLE_BATCH_MAX_CHARS)
    ) {
      batches.push(curBatch);
      curBatch = [];
      curChars = 0;
    }
    curBatch.push(item);
    curChars += (curBatch.length > 1 ? 1 : 0) + item.text.length;
  }
  if (curBatch.length > 0) {
    batches.push(curBatch);
  }

  let okCount = 0;
  for (const batch of batches) {
    const joined = batch.map((item) => item.text).join("\n");
    const batchResult = await requestGoogleTranslate(joined, fetchFn);

    if (batch.length === 1) {
      if (batchResult !== null) {
        const cleaned = batchResult.replace(/[\r\n]+/g, " ").trim();
        if (cleaned) {
          out[batch[0].idx] = cleaned;
          okCount++;
        }
      }
      continue;
    }

    if (batchResult !== null) {
      const splitLines = batchResult.replace(/\r\n/g, "\n").split("\n");
      if (
        splitLines.length === batch.length &&
        splitLines.every((line) => line.trim().length > 0)
      ) {
        for (let i = 0; i < batch.length; i++) {
          out[batch[i].idx] = splitLines[i].trim();
        }
        okCount += batch.length;
        continue;
      }
    }

    // Fallback to per-line translation with concurrency 5 if Google merged/split lines or batch failed
    let cursor = 0;
    const worker = async () => {
      while (true) {
        const pos = cursor++;
        if (pos >= batch.length) break;
        const item = batch[pos];
        const single = await requestGoogleTranslate(item.text, fetchFn);
        if (single !== null) {
          const cleaned = single.replace(/[\r\n]+/g, " ").trim();
          if (cleaned) {
            out[item.idx] = cleaned;
            okCount++;
          }
        }
      }
    };
    const workers = Math.min(GOOGLE_FALLBACK_CONCURRENCY, batch.length);
    await Promise.all(Array.from({ length: workers }, () => worker()));
  }

  return okCount > 0 ? out : [];
}
