/**
 * Pure TypeScript Bilibili WBI Signer (exact port of BiliRoamingX Wbi.kt) + lightweight MD5.
 */

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
  61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
  36, 20, 34, 44, 52,
];

function md5RotateLeft(val: number, shift: number): number {
  return (val << shift) | (val >>> (32 - shift));
}

export function md5Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const origLen = bytes.length;
  const withOne = origLen + 1;
  const padZero = (56 - (withOne % 64) + 64) % 64;
  const totalLen = withOne + padZero + 8;
  const buf = new Uint8Array(totalLen);
  buf.set(bytes);
  buf[origLen] = 0x80;

  const view = new DataView(buf.buffer);
  const bitLen = BigInt(origLen) * 8n;
  view.setUint32(totalLen - 8, Number(bitLen & 0xffffffffn), true);
  view.setUint32(totalLen - 4, Number((bitLen >> 32n) & 0xffffffffn), true);

  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) {
    K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
  }

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const M = new Uint32Array(16);
  for (let off = 0; off < totalLen; off += 64) {
    for (let j = 0; j < 16; j++) {
      M[j] = view.getUint32(off + j * 4, true);
    }
    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number;
      let g: number;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      F = (F + A + K[i] + M[g]) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + md5RotateLeft(F, S[i])) >>> 0;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return Array.from(out, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function getMixinKey(imgKey: string, subKey: string): string {
  const s = imgKey + subKey;
  let out = "";
  for (let i = 0; i < 32; i++) {
    out += s[MIXIN_KEY_ENC_TAB[i]] ?? "";
  }
  return out;
}

export function signWbiParams(
  params: Record<string, string | number>,
  imgKey: string,
  subKey: string,
  nowSec = Math.floor(Date.now() / 1000)
): Record<string, string> {
  const mixinKey = getMixinKey(imgKey, subKey);
  const merged: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    merged[k] = String(v).replace(/[!'()*]/g, "");
  }
  merged.wts = String(nowSec);
  const query = Object.keys(merged)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(merged[k])}`)
    .join("&");
  const w_rid = md5Hex(query + mixinKey);
  return { ...merged, w_rid };
}

let cachedKeys: { imgKey: string; subKey: string; day: string } | null = null;

export async function getWbiKeys(fetchFn: typeof fetch = fetch): Promise<{ imgKey: string; subKey: string } | null> {
  const today = new Date().toISOString().slice(0, 10);
  if (cachedKeys && cachedKeys.day === today) {
    return { imgKey: cachedKeys.imgKey, subKey: cachedKeys.subKey };
  }
  try {
    const resp = await fetchFn("https://api.bilibili.com/x/web-interface/nav", {
      credentials: "include",
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as { data?: { wbi_img?: { img_url?: string; sub_url?: string } } };
    const imgUrl = json?.data?.wbi_img?.img_url ?? "";
    const subUrl = json?.data?.wbi_img?.sub_url ?? "";
    const imgKey = imgUrl.split("/").pop()?.split(".")[0] ?? "";
    const subKey = subUrl.split("/").pop()?.split(".")[0] ?? "";
    if (!imgKey || !subKey) return null;
    cachedKeys = { imgKey, subKey, day: today };
    return { imgKey, subKey };
  } catch {
    return null;
  }
}

export async function buildSignedWbiQuery(
  params: Record<string, string | number>,
  fetchFn: typeof fetch = fetch
): Promise<string> {
  const keys = await getWbiKeys(fetchFn);
  const finalParams = keys
    ? signWbiParams(params, keys.imgKey, keys.subKey)
    : Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)]));
  return new URLSearchParams(finalParams).toString();
}
