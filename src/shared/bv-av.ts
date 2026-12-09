/**
 * Exact BigInt port of BiliRoamingX BVUtils.kt (modern 2024+ Bilibili BV<->AV bijection).
 */

const XOR_CODE = 23442827791579n;
const MASK_CODE = 2251799813685247n;
const MAX_AID = 1n << 51n;
const BASE = 58n;
const ALPHABET = "FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf";

export const BV_REGEX = /BV1[1-9A-NP-Za-km-z]{9}/;
export const BV_REGEX_GLOBAL = /BV1[1-9A-NP-Za-km-z]{9}/g;
export const AV_REGEX = /\bav([1-9]\d*)\b/i;

export function av2bv(aid: number | bigint): string {
  const aidBig = typeof aid === "bigint" ? aid : BigInt(Math.trunc(aid));
  const chars = "BV1000000000".split("");
  let bvIndex = chars.length - 1;
  let tmp = (MAX_AID | aidBig) ^ XOR_CODE;

  while (tmp !== 0n && bvIndex >= 0) {
    chars[bvIndex] = ALPHABET[Number(tmp % BASE)];
    tmp /= BASE;
    bvIndex -= 1;
  }

  [chars[3], chars[9]] = [chars[9], chars[3]];
  [chars[4], chars[7]] = [chars[7], chars[4]];
  return chars.join("");
}

export function bv2av(bvid: string): number {
  const chars = bvid.trim().split("");
  if (chars.length !== 12 || !chars[0] || !BV_REGEX.test(bvid.trim())) {
    throw new Error(`Invalid BVID: ${bvid}`);
  }
  [chars[3], chars[9]] = [chars[9], chars[3]];
  [chars[4], chars[7]] = [chars[7], chars[4]];

  let tmp = 0n;
  for (let i = 3; i < chars.length; i++) {
    const idx = ALPHABET.indexOf(chars[i]);
    if (idx < 0) throw new Error(`Invalid BVID character: ${chars[i]}`);
    tmp = tmp * BASE + BigInt(idx);
  }
  return Number((tmp & MASK_CODE) ^ XOR_CODE);
}

export function replaceBvWithAv(input: string): string {
  return input.replace(BV_REGEX_GLOBAL, (bv) => {
    try {
      return `av${bv2av(bv)}`;
    } catch {
      return bv;
    }
  });
}

export function extractVideoQuery(rawInput: string): { bvid?: string; aid?: number } | null {
  if (!rawInput) return null;
  const s = rawInput.trim();
  const bv = s.match(BV_REGEX);
  if (bv) return { bvid: bv[0] };
  const av = s.match(/av(\d+)/i);
  if (av) return { aid: Number(av[1]) };
  if (/^\d{4,}$/.test(s)) return { aid: Number(s) };
  return null;
}

/**
 * Resolves bilibili:// deep links (Tool section: "应用内打开链接") to Web URLs.
 */
export function resolveBiliRouteToWebUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  const bv = s.match(BV_REGEX);
  if (bv) return `https://www.bilibili.com/video/${bv[0]}`;
  const mVideo = s.match(/^bilibili:\/\/video\/(\d+)/i);
  if (mVideo) return `https://www.bilibili.com/video/av${mVideo[1]}`;
  const mBangumiEp = s.match(/^bilibili:\/\/bangumi\/(?:season|episode)\/(\d+)/i) || s.match(/\bep(\d+)\b/i);
  if (mBangumiEp) {
    if (s.includes("season")) return `https://www.bilibili.com/bangumi/play/ss${mBangumiEp[1]}`;
    return `https://www.bilibili.com/bangumi/play/ep${mBangumiEp[1]}`;
  }
  const mSs = s.match(/\bss(\d+)\b/i);
  if (mSs) return `https://www.bilibili.com/bangumi/play/ss${mSs[1]}`;
  const mSpace = s.match(/^bilibili:\/\/space\/(\d+)/i);
  if (mSpace) return `https://space.bilibili.com/${mSpace[1]}`;
  const mLive = s.match(/^bilibili:\/\/live\/(\d+)/i);
  if (mLive) return `https://live.bilibili.com/${mLive[1]}`;
  const mAv = s.match(/^av(\d+)$/i);
  if (mAv) return `https://www.bilibili.com/video/av${mAv[1]}`;
  return null;
}
