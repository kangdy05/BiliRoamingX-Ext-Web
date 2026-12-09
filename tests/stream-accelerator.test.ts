import crypto from "node:crypto";
import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  isDashMediaUrl,
  MultiUposStreamAccelerator,
  parseRangeHeader,
} from "../src/core/stream-accelerator.js";
import {
  isBCacheUrl,
  isOfficialUposHost,
  isPcdnUrl,
  optimizePlayUrlPayload,
  optimizeStreamUrls,
} from "../src/core/upos.js";

describe("Scheme 2: Anti-PCDN + Smart UPOS Selection & Mirror Pool", () => {
  it("detects szbdyd / mcdn / pcdn / raw-IP PCDN URLs accurately", () => {
    expect(isPcdnUrl("https://xy112x22x33x44xy.mcdn.bilivideo.cn:4483/upgcxcode/a.m4s")).toBe(true);
    expect(isPcdnUrl("https://abc.szbdyd.com/upgcxcode/a.m4s")).toBe(true);
    expect(isPcdnUrl("http://114.114.114.114:8080/upgcxcode/a.m4s")).toBe(true);
    expect(isPcdnUrl("https://upos-sz-mirrorali.bilivideo.com/upgcxcode/a.m4s")).toBe(false);
    expect(isPcdnUrl("https://upos-hz-mirrorakam.akamaized.net/upgcxcode/a.m4s")).toBe(false);
  });

  it("strips PCDN nodes, replaces host, rewrites bw=1280000, and builds multi-UPOS mirror pool", () => {
    const res = optimizeStreamUrls({
      baseUrl: "https://xy1.mcdn.bilivideo.cn/upgcxcode/12/34/stream.m4s?bw=128000&os=mcdn",
      backupUrls: [
        "https://bad.szbdyd.com/upgcxcode/12/34/stream.m4s?bw=128000",
        "https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/12/34/stream.m4s?bw=128000",
      ],
      preferredUpos: "upos-sz-mirrorali.bilivideo.com",
      stripPcdn: true,
      enableMultiUpos: true,
    });

    expect(res.baseUrl).toContain("https://upos-sz-mirrorali.bilivideo.com/upgcxcode/12/34/stream.m4s");
    expect(res.baseUrl).toContain("bw=1280000");
    expect(res.mirrorPool.some((u) => isPcdnUrl(u))).toBe(false);
    expect(res.mirrorPool.length).toBeGreaterThanOrEqual(4);
    expect(res.mirrorPool.some((u) => u.includes("upos-sz-mirror08c.bilivideo.com"))).toBe(true);
    expect(res.mirrorPool.some((u) => u.includes("upos-sz-mirrorcos.bilivideo.com"))).toBe(true);

    // Must NEVER downgrade high-bitrate 4K/8K bw param (e.g. bw=17533021)
    const highBw = optimizeStreamUrls({
      baseUrl: "https://upos-sz-mirrorcoso1.bilivideo.com/upgcxcode/4k.m4s?bw=17533021&os=coso1bv",
      preferredUpos: "$1",
      stripPcdn: true,
      enableMultiUpos: false,
    });
    expect(highBw.baseUrl).toContain("bw=17533021");
  });

  it("rewrites full DASH playurl payload (video + audio + flac) and registers mirror paths", () => {
    const payload = {
      code: 0,
      data: {
        dash: {
          video: [
            {
              baseUrl: "https://node.szbdyd.com/upgcxcode/01/02/video.m4s?bw=500",
              backupUrl: ["https://upos-sz-mirrorhw.bilivideo.com/upgcxcode/01/02/video.m4s?bw=500"],
            },
          ],
          audio: [
            {
              base_url: "https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/01/02/audio.m4s?bw=300",
              backup_url: [],
            },
          ],
        },
      },
    };
    const { modified, streamMirrors } = optimizePlayUrlPayload(payload, {
      preferredUpos: "$1",
      stripPcdn: true,
      enableMultiUpos: true,
    });
    expect(modified).toBe(true);
    expect(payload.data.dash.video[0].baseUrl).toContain("upos-sz-mirrorhw.bilivideo.com");
    expect(streamMirrors["/upgcxcode/01/02/video.m4s"]?.length).toBeGreaterThanOrEqual(4);
    expect(streamMirrors["/upgcxcode/01/02/audio.m4s"]?.length).toBeGreaterThanOrEqual(4);
  });

  it("strips explicit non-standard port :4483 from PCDN mcdn URL while preserving clean path and query", () => {
    const res = optimizeStreamUrls({
      baseUrl: "https://xy112x22x33x44xy.mcdn.bilivideo.cn:4483/upgcxcode/a.m4s?bw=128000",
      backupUrls: [],
      preferredUpos: "$1",
      stripPcdn: true,
      enableMultiUpos: true,
    });

    const parsed = new URL(res.baseUrl);
    expect(parsed.port).toBe("");
    expect(parsed.pathname).toBe("/upgcxcode/a.m4s");
    expect(parsed.searchParams.get("bw")).toBe("1280000");
    expect(isPcdnUrl(res.baseUrl)).toBe(false);

    const withExtraQuery = optimizeStreamUrls({
      baseUrl:
        "https://xy112x22x33x44xy.mcdn.bilivideo.cn:4483/upgcxcode/a.m4s?bw=128000&deadline=1700000000&uipk=5",
      preferredUpos: "upos-sz-mirrorcos.bilivideo.com",
      stripPcdn: true,
      enableMultiUpos: false,
    });
    const parsedExtra = new URL(withExtraQuery.baseUrl);
    expect(parsedExtra.port).toBe("");
    expect(parsedExtra.hostname).toBe("upos-sz-mirrorcos.bilivideo.com");
    expect(parsedExtra.pathname).toBe("/upgcxcode/a.m4s");
    expect(parsedExtra.searchParams.get("deadline")).toBe("1700000000");
    expect(parsedExtra.searchParams.get("uipk")).toBe("5");
    expect(parsedExtra.searchParams.get("bw")).toBe("1280000");
  });

  it("does NOT inject domestic upos-sz-mirror* hosts for overseas Akamai or aliov CDN hosts", () => {
    const akamai = optimizeStreamUrls({
      baseUrl: "https://upos-hz-mirrorakam.akamaized.net/upgcxcode/01/02/video.m4s?bw=1280000",
      preferredUpos: "$1",
      stripPcdn: true,
      enableMultiUpos: true,
    });
    expect(akamai.mirrorPool).toHaveLength(1);
    expect(akamai.mirrorPool[0]).toContain("upos-hz-mirrorakam.akamaized.net");
    expect(akamai.mirrorPool.some((u) => new URL(u).hostname.startsWith("upos-sz-mirror"))).toBe(false);

    const aliov = optimizeStreamUrls({
      baseUrl: "https://upos-sz-mirroraliov.bilivideo.com/upgcxcode/01/02/video.m4s?bw=1280000",
      preferredUpos: "$1",
      stripPcdn: true,
      enableMultiUpos: true,
    });
    expect(aliov.mirrorPool).toHaveLength(1);
    expect(aliov.mirrorPool[0]).toContain("upos-sz-mirroraliov.bilivideo.com");
    expect(
      aliov.mirrorPool.some((u) => {
        const host = new URL(u).hostname;
        return host.startsWith("upos-sz-mirror") && !host.endsWith("ov.bilivideo.com");
      })
    ).toBe(false);
  });

  it("optimizes progressive data.durl streams in optimizePlayUrlPayload", () => {
    const payload = {
      code: 0,
      data: {
        durl: [
          {
            url: "https://xy99.mcdn.bilivideo.cn:4483/upgcxcode/09/10/prog.mp4?bw=200000",
            backup_url: [
              "https://bad.szbdyd.com/upgcxcode/09/10/prog.mp4?bw=200000",
              "https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/09/10/prog.mp4?bw=200000",
            ],
          },
        ],
      },
    };
    const { modified, streamMirrors } = optimizePlayUrlPayload(payload, {
      preferredUpos: "$1",
      stripPcdn: true,
      enableMultiUpos: true,
    });

    expect(modified).toBe(true);
    expect(isPcdnUrl(payload.data.durl[0].url)).toBe(false);
    expect(payload.data.durl[0].url).toContain("upos-sz-mirrorcos.bilivideo.com/upgcxcode/09/10/prog.mp4");
    expect(payload.data.durl[0].url).toContain("bw=1280000");
    expect(payload.data.durl[0].backup_url.some((u) => isPcdnUrl(u))).toBe(false);
    expect(streamMirrors["/upgcxcode/09/10/prog.mp4"]?.length).toBeGreaterThanOrEqual(4);
    expect(isBCacheUrl("https://cn-hk-eq-bcache-01.bilivideo.com/a.m4s")).toBe(true);
    expect(isOfficialUposHost("upos-sz-mirrorali.bilivideo.com")).toBe(true);
    expect(isOfficialUposHost("xy1.mcdn.bilivideo.cn")).toBe(false);
  });
});

describe("Scheme 1: Multi-UPOS Concurrent Sliding-Window Prefetch Accelerator (Real Local HTTP Server)", () => {
  const FILE_SIZE = 2 * 1024 * 1024; // 2 MB synthetic .m4s stream
  const payload = crypto.randomBytes(FILE_SIZE);
  const expectedSha256 = crypto.createHash("sha256").update(payload).digest("hex");

  let serverGood1: http.Server;
  let serverGood2: http.Server;
  let serverFail403: http.Server;
  let port1 = 0;
  let port2 = 0;
  let portFail = 0;
  let hitsPort1 = 0;
  let hitsPort2 = 0;
  let hitsFail = 0;

  function createRangeServer(
    onHit: () => void,
    mode: "ok" | "throttled" | "fail403"
  ): http.Server {
    return http.createServer((req, res) => {
      onHit();
      if (mode === "fail403") {
        res.writeHead(403, { "Content-Type": "text/plain" });
        res.end("Forbidden CDN Node");
        return;
      }

      const range = parseRangeHeader(req.headers.range);
      if (!range) {
        res.writeHead(200, {
          "Content-Type": "video/iso.segment",
          "Content-Length": String(FILE_SIZE),
          "Accept-Ranges": "bytes",
        });
        res.end(payload);
        return;
      }

      const start = range.start;
      const end = Math.min(FILE_SIZE - 1, range.end ?? FILE_SIZE - 1);
      if (start >= FILE_SIZE) {
        res.writeHead(416, { "Content-Range": `bytes */${FILE_SIZE}` });
        res.end();
        return;
      }

      const slice = payload.subarray(start, end + 1);
      const sendNow = () => {
        res.writeHead(206, {
          "Content-Type": "video/iso.segment",
          "Accept-Ranges": "bytes",
          "Content-Length": String(slice.byteLength),
          "Content-Range": `bytes ${start}-${end}/${FILE_SIZE}`,
        });
        res.end(slice);
      };

      if (mode === "throttled") {
        // Simulate ~4 MB/s per-request throttling (60 ms delay per 256 KB)
        setTimeout(sendNow, 55);
      } else {
        sendNow();
      }
    });
  }

  beforeAll(async () => {
    serverGood1 = createRangeServer(() => hitsPort1++, "throttled");
    serverGood2 = createRangeServer(() => hitsPort2++, "throttled");
    serverFail403 = createRangeServer(() => hitsFail++, "fail403");

    await Promise.all([
      new Promise<void>((r) => serverGood1.listen(0, "127.0.0.1", r)),
      new Promise<void>((r) => serverGood2.listen(0, "127.0.0.1", r)),
      new Promise<void>((r) => serverFail403.listen(0, "127.0.0.1", r)),
    ]);
    port1 = (serverGood1.address() as { port: number }).port;
    port2 = (serverGood2.address() as { port: number }).port;
    portFail = (serverFail403.address() as { port: number }).port;
  });

  afterAll(async () => {
    await Promise.all([
      new Promise<void>((r) => serverGood1.close(() => r())),
      new Promise<void>((r) => serverGood2.close(() => r())),
      new Promise<void>((r) => serverFail403.close(() => r())),
    ]);
  });

  it("recognizes DASH media URLs and passes through tiny <4KB init probes", async () => {
    expect(isDashMediaUrl("https://upos-sz-mirrorali.bilivideo.com/v.m4s?x=1")).toBe(true);
    expect(isDashMediaUrl("https://api.bilibili.com/x/player/playurl")).toBe(false);

    const accel = new MultiUposStreamAccelerator({
      enabled: true,
      threads: 4,
      chunkBytes: 256 * 1024,
      multiUpos: true,
      autoFailover: true,
    });
    const probe = await accel.handleRangeRequest(
      `http://127.0.0.1:${port1}/upgcxcode/test.m4s`,
      "bytes=0-1023"
    );
    expect(probe).toBeNull();

    // Open-ended Range (bytes=0-) must pass through cleanly without truncating to 1 chunk
    const openRange = await accel.handleRangeRequest(
      `http://127.0.0.1:${port1}/upgcxcode/test.m4s`,
      "bytes=0-"
    );
    expect(openRange).toBeNull();
  });

  it("delivers byte-for-byte SHA-256 identical stream with multi-mirror prefetch & cache hits", async () => {
    hitsPort1 = 0;
    hitsPort2 = 0;

    const url1 = `http://127.0.0.1:${port1}/upgcxcode/movie.m4s`;
    const url2 = `http://localhost:${port2}/upgcxcode/movie.m4s`;

    const accel = new MultiUposStreamAccelerator({
      enabled: true,
      threads: 6,
      chunkBytes: 256 * 1024,
      multiUpos: true,
      autoFailover: true,
    });
    accel.registerMirrors("/upgcxcode/movie.m4s", [url1, url2]);

    // Simulate DASH player reading sequential 192 KB unaligned ranges across entire 2 MB file
    const readStep = 192 * 1024;
    const chunks: Uint8Array[] = [];
    for (let pos = 0; pos < FILE_SIZE; pos += readStep) {
      const end = Math.min(FILE_SIZE - 1, pos + readStep - 1);
      const resp = await accel.handleRangeRequest(url1, `bytes=${pos}-${end}`);
      expect(resp).not.toBeNull();
      expect(resp!.status).toBe(206);
      const buf = new Uint8Array(await resp!.arrayBuffer());
      expect(buf.byteLength).toBe(end - pos + 1);
      chunks.push(buf);
    }

    const assembled = Buffer.concat(chunks);
    expect(assembled.byteLength).toBe(FILE_SIZE);
    const actualSha256 = crypto.createHash("sha256").update(assembled).digest("hex");
    expect(actualSha256).toBe(expectedSha256);

    // Must have utilized BOTH mirrors & achieved sliding-window prefetch cache hits
    expect(hitsPort1).toBeGreaterThan(0);
    expect(hitsPort2).toBeGreaterThan(0);
    expect(accel.stats.cacheHits).toBeGreaterThan(0);
    accel.clearAll();
  });

  it("automatically fails over from a 403 CDN node to healthy mirror without failing playback", async () => {
    hitsFail = 0;
    const badUrl = `http://127.0.0.1:${portFail}/upgcxcode/failover.m4s`;
    const goodUrl = `http://localhost:${port1}/upgcxcode/failover.m4s`;

    const accel = new MultiUposStreamAccelerator({
      enabled: true,
      threads: 4,
      chunkBytes: 256 * 1024,
      multiUpos: true,
      autoFailover: true,
    });
    accel.registerMirrors("/upgcxcode/failover.m4s", [badUrl, goodUrl]);

    const resp = await accel.handleRangeRequest(badUrl, "bytes=0-131071");
    expect(resp).not.toBeNull();
    expect(resp!.status).toBe(206);
    const buf = new Uint8Array(await resp!.arrayBuffer());
    expect(Buffer.from(buf).equals(payload.subarray(0, 131072))).toBe(true);
    expect(hitsFail).toBeGreaterThan(0);
    expect(accel.stats.failovers).toBeGreaterThan(0);
    accel.clearAll();
  });

  it("aborts distant in-flight prefetches cleanly on far seek", async () => {
    const url1 = `http://127.0.0.1:${port1}/upgcxcode/seek.m4s`;
    const accel = new MultiUposStreamAccelerator({
      enabled: true,
      threads: 4,
      chunkBytes: 128 * 1024,
      multiUpos: false,
      autoFailover: true,
    });

    // Request near start (spawns background prefetches for chunks 1..4)
    const rStart = await accel.handleRangeRequest(url1, "bytes=0-131071");
    expect(rStart?.status).toBe(206);

    // Immediately seek far to byte 1.6 MB -> should abort distant in-flight prefetches
    const rFar = await accel.handleRangeRequest(url1, "bytes=1600000-1731071");
    expect(rFar?.status).toBe(206);
    const buf = new Uint8Array(await rFar!.arrayBuffer());
    expect(Buffer.from(buf).equals(payload.subarray(1600000, 1731072))).toBe(true);
    accel.clearAll();
  });
});
