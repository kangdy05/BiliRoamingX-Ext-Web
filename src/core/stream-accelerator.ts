/**
 * Scheme 1 Core: Pure JS Multi-UPOS Concurrent Sliding-Window Prefetch Accelerator
 *
 * Replaces Android's local 127.0.0.1 TCP MultiThreadStreamProxy with a zero-companion
 * browser-native engine that intercepts DASH .m4s Range requests:
 * 1. Maintains a bounded in-memory sliding-window chunk cache (configurable 256/512/1024 KB chunks)
 * 2. Dispatches concurrent prefetch chunks (configurable 2..12 threads) ahead of the playback cursor
 * 3. Round-robins concurrent chunks across multiple UPOS mirror domains (Scheme 2 mirror pool)
 *    to force Chromium to open multiple independent TCP/HTTP2 connections, bypassing BOTH
 *    per-request throttling and per-TCP-connection throttling
 * 4. Automatically demotes failing/403/5xx/stalled hosts and retries seamlessly on healthy mirrors
 * 5. Immediately aborts obsolete in-flight prefetch requests via AbortController on seek
 */

export interface StreamAcceleratorConfig {
  enabled: boolean;
  threads: number; // 2..12
  chunkBytes: number; // 256KB..1024KB
  multiUpos: boolean;
  autoFailover: boolean;
  maxCachedChunksPerStream?: number;
}

export interface StreamStats {
  totalRequests: number;
  cacheHits: number;
  chunksFetched: number;
  bytesFetched: number;
  failovers: number;
  seekAborts: number;
  activeHosts: string[];
}

interface ParsedRange {
  start: number;
  end: number | null; // inclusive, null if open-ended "bytes=start-"
}

interface InFlightChunk {
  promise: Promise<Uint8Array>;
  controller: AbortController;
  chunkIdx: number;
}

interface CachedChunk {
  data: Uint8Array;
  lastAccess: number;
}

interface StreamSession {
  key: string;
  originalUrl: string;
  mirrors: string[];
  totalSize: number | null;
  contentType: string;
  chunks: Map<number, CachedChunk>;
  inFlight: Map<number, InFlightChunk>;
  lastCursorByte: number;
  chunkSize: number;
}

const HOST_PENALTY_TTL_MS = 60_000;
const STALL_MIN_BYTES = 128 * 1024;
const STALL_SPEED_THRESHOLD_BPS = 350 * 1024; // < 350 KB/s triggers mirror rotation if other mirrors exist
const MAX_SESSIONS = 16;

export function parseRangeHeader(header: string | null | undefined): ParsedRange | null {
  if (!header) return null;
  const m = header.trim().match(/^bytes=(\d+)-(\d*)$/i);
  if (!m) return null;
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : null;
  if (!Number.isFinite(start) || start < 0) return null;
  if (end !== null && (!Number.isFinite(end) || end < start)) return null;
  return { start, end };
}

export function parseContentRangeTotal(header: string | null | undefined): number | null {
  if (!header) return null;
  const m = header.match(/bytes\s+\d+-\d+\/(\d+)/i);
  if (!m) return null;
  const total = Number(m[1]);
  return Number.isFinite(total) && total > 0 ? total : null;
}

export function isDashMediaUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const p = u.pathname.toLowerCase();
    return (
      (p.endsWith(".m4s") || p.includes(".m4s?") || p.endsWith(".mp4")) &&
      (u.hostname.includes("bilivideo") ||
        u.hostname.includes("akamaized.net") ||
        u.hostname.includes("127.0.0.1") ||
        u.hostname.includes("localhost"))
    );
  } catch {
    return false;
  }
}

export class MultiUposStreamAccelerator {
  private config: StreamAcceleratorConfig;
  private readonly fetchFn: typeof fetch;
  private readonly mirrorRegistry = new Map<string, string[]>();
  private readonly sessions = new Map<string, StreamSession>();
  private readonly hostPenalties = new Map<string, number>();
  private readonly activeHosts = new Set<string>();

  public readonly stats: StreamStats = {
    totalRequests: 0,
    cacheHits: 0,
    chunksFetched: 0,
    bytesFetched: 0,
    failovers: 0,
    seekAborts: 0,
    activeHosts: [],
  };

  constructor(config: StreamAcceleratorConfig, fetchFn: typeof fetch = fetch) {
    this.config = { ...config };
    this.fetchFn = fetchFn;
  }

  public updateConfig(next: Partial<StreamAcceleratorConfig>): void {
    this.config = { ...this.config, ...next };
  }

  public registerMirrors(pathKey: string, urls: string[]): void {
    if (!pathKey || !urls.length) return;
    this.mirrorRegistry.set(pathKey, Array.from(new Set(urls)));
    // Update existing session mirrors if already active
    const existing = this.sessions.get(pathKey);
    if (existing) {
      existing.mirrors = Array.from(new Set([existing.originalUrl, ...urls]));
    }
  }

  public clearAll(): void {
    for (const s of this.sessions.values()) {
      for (const inf of s.inFlight.values()) {
        inf.controller.abort();
      }
      s.inFlight.clear();
      s.chunks.clear();
    }
    this.sessions.clear();
  }

  private getSessionKey(url: string): string {
    try {
      return new URL(url).pathname;
    } catch {
      return url.split("?")[0];
    }
  }

  private getOrCreateSession(url: string): StreamSession {
    const key = this.getSessionKey(url);
    let session = this.sessions.get(key);
    if (session) {
      if (!session.mirrors.includes(url)) {
        session.mirrors.unshift(url);
      }
      return session;
    }

    // Evict oldest session if over cap
    if (this.sessions.size >= MAX_SESSIONS) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey) {
        const old = this.sessions.get(oldestKey);
        if (old) {
          for (const inf of old.inFlight.values()) inf.controller.abort();
          old.chunks.clear();
        }
        this.sessions.delete(oldestKey);
      }
    }

    const registered = this.mirrorRegistry.get(key) ?? [];
    const mirrors = this.config.multiUpos
      ? Array.from(new Set([url, ...registered]))
      : [url];

    session = {
      key,
      originalUrl: url,
      mirrors,
      totalSize: null,
      contentType: "video/iso.segment",
      chunks: new Map(),
      inFlight: new Map(),
      lastCursorByte: 0,
      chunkSize: Math.max(128 * 1024, Math.min(2048 * 1024, this.config.chunkBytes || 512 * 1024)),
    };
    this.sessions.set(key, session);
    return session;
  }

  private isHostHealthy(url: string): boolean {
    try {
      const host = new URL(url).hostname;
      const until = this.hostPenalties.get(host);
      if (!until) return true;
      if (Date.now() > until) {
        this.hostPenalties.delete(host);
        return true;
      }
      return false;
    } catch {
      return true;
    }
  }

  private penalizeHost(url: string): void {
    try {
      const host = new URL(url).hostname;
      this.hostPenalties.set(host, Date.now() + HOST_PENALTY_TTL_MS);
    } catch {
      // ignore
    }
  }

  private selectMirrorOrder(session: StreamSession, chunkIdx: number): string[] {
    if (!this.config.multiUpos || session.mirrors.length <= 1) {
      return [session.originalUrl];
    }
    const healthy = session.mirrors.filter((u) => this.isHostHealthy(u));
    const pool = healthy.length > 0 ? healthy : session.mirrors;
    const start = chunkIdx % pool.length;
    const rotated = [...pool.slice(start), ...pool.slice(0, start)];
    if (!rotated.includes(session.originalUrl)) {
      rotated.push(session.originalUrl);
    }
    return rotated;
  }

  private evictOldChunks(session: StreamSession, currentChunkIdx: number): void {
    const maxChunks = this.config.maxCachedChunksPerStream ?? 48;
    if (session.chunks.size <= maxChunks) return;

    // Prioritize evicting chunks far behind currentChunkIdx first, then oldest access
    const entries = Array.from(session.chunks.entries()).sort((a, b) => {
      const aBehind = a[0] < currentChunkIdx - 2 ? 0 : 1;
      const bBehind = b[0] < currentChunkIdx - 2 ? 0 : 1;
      if (aBehind !== bBehind) return aBehind - bBehind;
      return a[1].lastAccess - b[1].lastAccess;
    });
    const toRemove = session.chunks.size - maxChunks;
    for (let i = 0; i < toRemove && i < entries.length; i++) {
      session.chunks.delete(entries[i][0]);
    }
  }

  private fetchChunk(session: StreamSession, chunkIdx: number): Promise<Uint8Array> {
    const cached = session.chunks.get(chunkIdx);
    if (cached) {
      cached.lastAccess = Date.now();
      return Promise.resolve(cached.data);
    }

    const existing = session.inFlight.get(chunkIdx);
    if (existing) {
      return existing.promise;
    }

    const chunkStart = chunkIdx * session.chunkSize;
    let chunkEnd = chunkStart + session.chunkSize - 1;
    if (session.totalSize !== null && chunkEnd >= session.totalSize) {
      chunkEnd = session.totalSize - 1;
    }
    if (session.totalSize !== null && chunkStart >= session.totalSize) {
      return Promise.resolve(new Uint8Array(0));
    }

    const controller = new AbortController();
    const candidates = this.selectMirrorOrder(session, chunkIdx);

    const promise = (async (): Promise<Uint8Array> => {
      let lastError: unknown = null;
      for (let attempt = 0; attempt < candidates.length; attempt++) {
        const targetUrl = candidates[attempt];
        if (controller.signal.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const t0 = performance.now();
        try {
          const resp = await this.fetchFn(targetUrl, {
            method: "GET",
            headers: { Range: `bytes=${chunkStart}-${chunkEnd}` },
            signal: controller.signal,
            credentials: "omit",
            mode: "cors",
          });

          if (resp.status === 416) {
            const total = parseContentRangeTotal(resp.headers.get("content-range"));
            if (total !== null) session.totalSize = total;
            return new Uint8Array(0);
          }

          if (resp.status !== 206) {
            // Never cache HTTP 200 full-file responses into a single chunk slot!
            if (this.config.autoFailover && attempt < candidates.length - 1) {
              this.penalizeHost(targetUrl);
              this.stats.failovers++;
              continue;
            }
            throw new Error(`HTTP ${resp.status}`);
          }

          const ct = resp.headers.get("content-type");
          if (ct) session.contentType = ct;
          const total = parseContentRangeTotal(resp.headers.get("content-range"));
          if (total !== null) session.totalSize = total;

          const buf = new Uint8Array(await resp.arrayBuffer());
          const elapsedSec = Math.max(0.005, (performance.now() - t0) / 1000);
          const bps = buf.byteLength / elapsedSec;

          try {
            this.activeHosts.add(new URL(targetUrl).hostname);
            this.stats.activeHosts = Array.from(this.activeHosts);
          } catch {
            // ignore
          }

          // Dynamic slow-host detection (Scheme 2 failover when alternate mirrors exist)
          if (
            this.config.autoFailover &&
            candidates.length > 1 &&
            buf.byteLength >= STALL_MIN_BYTES &&
            bps < STALL_SPEED_THRESHOLD_BPS
          ) {
            this.penalizeHost(targetUrl);
          }

          this.stats.chunksFetched++;
          this.stats.bytesFetched += buf.byteLength;
          session.chunks.set(chunkIdx, { data: buf, lastAccess: Date.now() });
          this.evictOldChunks(session, chunkIdx);
          return buf;
        } catch (err) {
          if (controller.signal.aborted) throw err;
          lastError = err;
          if (this.config.autoFailover && attempt < candidates.length - 1) {
            this.penalizeHost(targetUrl);
            this.stats.failovers++;
            continue;
          }
        }
      }
      throw lastError instanceof Error ? lastError : new Error("All UPOS mirrors failed");
    })().finally(() => {
      session.inFlight.delete(chunkIdx);
    });

    session.inFlight.set(chunkIdx, { promise, controller, chunkIdx });
    return promise;
  }

  private abortDistantPrefetches(session: StreamSession, newStartChunk: number, windowEndChunk: number): void {
    for (const [idx, inf] of session.inFlight.entries()) {
      if (idx < newStartChunk - 1 || idx > windowEndChunk + 2) {
        inf.controller.abort();
        session.inFlight.delete(idx);
        this.stats.seekAborts++;
      }
    }
  }

  private schedulePrefetch(session: StreamSession, afterChunk: number): void {
    const threads = Math.max(2, Math.min(12, this.config.threads || 6));
    const maxChunkIdx =
      session.totalSize !== null ? Math.floor((session.totalSize - 1) / session.chunkSize) : Infinity;

    let started = session.inFlight.size;
    for (let offset = 1; offset <= threads && started < threads; offset++) {
      const nextIdx = afterChunk + offset;
      if (nextIdx > maxChunkIdx) break;
      if (session.chunks.has(nextIdx) || session.inFlight.has(nextIdx)) continue;
      started++;
      this.fetchChunk(session, nextIdx).catch(() => {
        // background prefetch errors are non-fatal
      });
    }
  }

  /**
   * Handles an intercepted .m4s Range request.
   * Returns a Response if handled by the accelerator, or null if caller should fall back to native fetch.
   */
  public async handleRangeRequest(url: string, rangeHeader: string | null): Promise<Response | null> {
    if (!this.config.enabled || !rangeHeader || !isDashMediaUrl(url)) {
      return null;
    }
    const range = parseRangeHeader(rangeHeader);
    if (!range) return null;

    // Pass through open-ended ranges (bytes=start-) so we never truncate a stream expecting EOF
    if (range.end === null) {
      return null;
    }

    // Pass through tiny init segments (< 4 KB at byte 0) directly so metadata/moov probes are zero-overhead
    if (range.start === 0 && range.end < 4096) {
      return null;
    }

    const session = this.getOrCreateSession(url);
    this.stats.totalRequests++;

    // Seek detection: if cursor jumped far, cancel obsolete prefetches immediately
    if (Math.abs(range.start - session.lastCursorByte) > session.chunkSize * 4) {
      const startChunk = Math.floor(range.start / session.chunkSize);
      const endChunk =
        range.end !== null
          ? Math.floor(range.end / session.chunkSize)
          : startChunk + this.config.threads;
      this.abortDistantPrefetches(session, startChunk, endChunk);
    }

    const startChunk = Math.floor(range.start / session.chunkSize);
    const effectiveEnd =
      range.end !== null
        ? range.end
        : session.totalSize !== null
          ? Math.min(session.totalSize - 1, range.start + session.chunkSize - 1)
          : range.start + session.chunkSize - 1;
    const endChunk = Math.floor(effectiveEnd / session.chunkSize);

    // Count cache hits when every required chunk is already in memory
    let allHit = true;
    for (let c = startChunk; c <= endChunk; c++) {
      if (!session.chunks.has(c)) {
        allHit = false;
        break;
      }
    }
    if (allHit) this.stats.cacheHits++;

    // Kick off all needed chunks concurrently + prefetch ahead
    const neededPromises: Array<Promise<Uint8Array>> = [];
    for (let c = startChunk; c <= endChunk; c++) {
      neededPromises.push(this.fetchChunk(session, c));
    }
    this.schedulePrefetch(session, endChunk);

    let chunkBuffers: Uint8Array[];
    try {
      chunkBuffers = await Promise.all(neededPromises);
    } catch {
      // Transparent fallback to native browser fetch
      return null;
    }

    // Slice exact requested [range.start .. clampedEnd]
    const slices: Uint8Array[] = [];
    let totalBytes = 0;
    for (let i = 0; i < chunkBuffers.length; i++) {
      const cIdx = startChunk + i;
      const buf = chunkBuffers[i];
      if (!buf.byteLength) continue;
      const chunkByteStart = cIdx * session.chunkSize;
      const sliceStart = Math.max(0, range.start - chunkByteStart);
      const sliceEnd = Math.min(buf.byteLength, effectiveEnd - chunkByteStart + 1);
      if (sliceEnd > sliceStart) {
        const sub = buf.subarray(sliceStart, sliceEnd);
        slices.push(sub);
        totalBytes += sub.byteLength;
      }
    }

    if (totalBytes === 0) return null;

    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const s of slices) {
      combined.set(s, offset);
      offset += s.byteLength;
    }

    const actualEnd = range.start + totalBytes - 1;
    session.lastCursorByte = actualEnd + 1;

    const totalStr = session.totalSize !== null ? String(session.totalSize) : "*";
    return new Response(combined, {
      status: 206,
      statusText: "Partial Content",
      headers: {
        "Content-Type": session.contentType,
        "Accept-Ranges": "bytes",
        "Content-Length": String(totalBytes),
        "Content-Range": `bytes ${range.start}-${actualEnd}/${totalStr}`,
        "X-BiliRoamingX-Accel": allHit ? "HIT" : "PREFETCH",
      },
    });
  }
}
