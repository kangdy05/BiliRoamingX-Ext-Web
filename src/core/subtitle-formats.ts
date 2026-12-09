/**
 * Zero-dependency subtitle format converters (ASS / SRT / VTT <-> Bilibili BCC JSON).
 * Kept separate from opencc-js / translators so MAIN-world player-hook bundles remain tiny.
 */

import type { SubtitleCue } from "../shared/messages.js";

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
      from = Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3].replace(",", "."));
      to = Number(m[4] || 0) * 3600 + Number(m[5]) * 60 + Number(m[6].replace(",", "."));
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
