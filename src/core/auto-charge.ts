/**
 * Exact TypeScript port of:
 * 1. BiliRoamingX-Ext AutoChargeManager.java (Feature 4: Monthly 5 B-Coin VIP Coupon Auto-Charge)
 * 2. Upstream CouponAutoReceiver.kt (Misc: Auto receive VIP coupons & daily experience)
 *
 * CRITICAL SAFETY INVARIANT (preserved 1-to-1 from AutoChargeManager.java):
 * - NEVER spends real paid B-coins!
 * - Strictly requires: vipStatus === 1 && coupon_balance >= 5.0
 * - Strictly enforces per-cycle idempotency key: ext_auto_charge_done_<uid>_p<periodEnd>
 */

const URL_PRIVILEGE_MY = "https://api.bilibili.com/x/vip/privilege/my";
const URL_PRIVILEGE_RECEIVE = "https://api.bilibili.com/x/vip/privilege/receive";
const URL_VIP_EXP_ADD = "https://api.bilibili.com/x/vip/experience/add";
const URL_NAV = "https://api.bilibili.com/x/web-interface/nav";
const URL_ELEC_QUICK = "https://api.bilibili.com/x/ugcpay/web/v2/trade/elec/pay/quick";
const URL_USER_CARD = "https://api.bilibili.com/x/web-interface/card?mid=";

export interface BiliAuthCookies {
  myUid: number;
  sessdata: string;
  csrf: string;
}

export interface ChargeStorageAdapter {
  isCycleDone(doneKey: string): Promise<boolean>;
  markCycleDone(doneKey: string): Promise<void>;
  saveLog(entry: string): Promise<void>;
}

/** Pure safety invariant check (exact match to AutoChargeManager.shouldExecuteCharge) */
export function shouldExecuteCharge(
  enabled: boolean,
  targetUid: number,
  vipStatus: number,
  couponBalance: number,
  alreadyDoneThisCycle: boolean
): boolean {
  return enabled && targetUid > 0 && vipStatus === 1 && couponBalance >= 5.0 && !alreadyDoneThisCycle;
}

function formatNow(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function buildDefaultMonthKey(myUid: number): string {
  const d = new Date();
  return `${myUid}_m${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export async function fetchUserNickname(
  uid: number,
  fetchFn: typeof fetch = fetch
): Promise<string> {
  if (!uid || uid <= 0) return "";
  try {
    const resp = await fetchFn(`${URL_USER_CARD}${uid}`, { credentials: "include" });
    if (!resp.ok) return "";
    const root = (await resp.json()) as { code?: number; data?: { card?: { name?: string } } };
    return root?.code === 0 ? (root?.data?.card?.name ?? "") : "";
  } catch {
    return "";
  }
}

export async function checkAndAutoCharge5BCoin(params: {
  enabled: boolean;
  manual: boolean;
  targetUid: number;
  targetUname: string;
  auth: BiliAuthCookies | null;
  storage: ChargeStorageAdapter;
  fetchFn?: typeof fetch;
}): Promise<{ ok: boolean; charged: boolean; message: string }> {
  const { enabled, manual, targetUid, targetUname, auth, storage } = params;
  const fetchFn = params.fetchFn ?? fetch;

  const log = async (msg: string) => {
    await storage.saveLog(`[${formatNow()}] ${msg}`);
  };

  if (!manual && !enabled) {
    return { ok: false, charged: false, message: "自动充电未启用" };
  }
  if (!targetUid || targetUid <= 0) {
    return { ok: false, charged: false, message: "未设置目标充电用户 UID" };
  }
  if (!auth || auth.myUid <= 0 || !auth.sessdata || !auth.csrf) {
    const msg = "未登录 B 站或无法读取 Cookie (SESSDATA / bili_jct)";
    if (manual) await log(msg);
    return { ok: false, charged: false, message: msg };
  }

  // Step 1: Query VIP privileges (type == 1 is monthly 5 B-coin coupon)
  let cycleKey = buildDefaultMonthKey(auth.myUid);
  let bcoinState = -1;
  let justClaimed = false;

  try {
    const privResp = await fetchFn(URL_PRIVILEGE_MY, { credentials: "include" });
    const privRoot = (await privResp.json()) as {
      code?: number;
      data?: { list?: Array<{ type?: number; state?: number; period_end_unix?: number; expire_time?: number }> };
    };
    if (privRoot?.code === 0 && Array.isArray(privRoot.data?.list)) {
      const bcoinItem = privRoot.data.list.find((it) => it?.type === 1);
      if (bcoinItem) {
        bcoinState = bcoinItem.state ?? -1;
        const periodEnd = (bcoinItem.period_end_unix || bcoinItem.expire_time || 0) as number;
        if (periodEnd > 0) {
          cycleKey = `${auth.myUid}_p${periodEnd}`;
        }
      }
    }
  } catch {
    // non-fatal, continue to nav balance verification
  }

  const doneKey = `ext_auto_charge_done_${cycleKey}`;
  if (!manual && (await storage.isCycleDone(doneKey))) {
    return { ok: true, charged: false, message: "本周期已自动充电，跳过重复执行" };
  }

  // Step 2: Claim monthly 5 B-coin coupon if state === 0
  if (bcoinState === 0) {
    try {
      const form = new URLSearchParams({ type: "1", csrf: auth.csrf });
      const recResp = await fetchFn(URL_PRIVILEGE_RECEIVE, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
        body: form.toString(),
      });
      const recRoot = (await recResp.json()) as { code?: number };
      if (recRoot?.code === 0) {
        justClaimed = true;
        await new Promise((r) => setTimeout(r, 1500));
      }
    } catch {
      // continue to nav verification
    }
  }

  // Step 3: Check /x/web-interface/nav for active VIP and exact coupon_balance
  const navResp = await fetchFn(URL_NAV, { credentials: "include" });
  const navRoot = (await navResp.json()) as {
    code?: number;
    data?: {
      isLogin?: boolean;
      vipStatus?: number;
      vipType?: number;
      wallet?: { coupon_balance?: number };
    };
  };
  if (navRoot?.code !== 0) {
    const msg = `账号信息查询失败 (code=${navRoot?.code ?? -1})`;
    await log(msg);
    return { ok: false, charged: false, message: msg };
  }
  const navData = navRoot.data;
  if (!navData?.isLogin) {
    const msg = "登录态失效，跳过自动充电";
    await log(msg);
    return { ok: false, charged: false, message: msg };
  }

  const vipStatus = navData.vipStatus ?? 0;
  const vipType = navData.vipType ?? 0;
  const couponBalance = Number(navData.wallet?.coupon_balance ?? 0);

  if (vipStatus !== 1) {
    const msg = `当前非有效大会员 (vipType=${vipType}, vipStatus=${vipStatus})`;
    if (manual) await log(msg);
    return { ok: false, charged: false, message: msg };
  }
  if (couponBalance < 5.0) {
    const msg = `当前每月B币券余额 ${couponBalance.toFixed(1)} (< 5)，未触发充电（绝不消耗普通B币）`;
    if (manual || justClaimed) await log(msg);
    return { ok: true, charged: false, message: msg };
  }

  const alreadyDone = !manual && (await storage.isCycleDone(doneKey));
  if (!shouldExecuteCharge(manual || enabled, targetUid, vipStatus, couponBalance, alreadyDone)) {
    return { ok: true, charged: false, message: "本周期已自动充电，跳过重复执行" };
  }

  // Step 4: Execute 5 B-coin charge prioritizing B-coin coupon
  const form = new URLSearchParams({
    bp_num: "5",
    is_bp_remains_prior: "true",
    up_mid: String(targetUid),
    otype: "up",
    oid: String(targetUid),
    csrf: auth.csrf,
  });
  const chargeResp = await fetchFn(URL_ELEC_QUICK, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
    body: form.toString(),
  });
  const chargeRoot = (await chargeResp.json()) as {
    code?: number;
    message?: string;
    data?: { status?: number; order_no?: string; msg?: string };
  };
  const code = chargeRoot?.code ?? -1;
  const status = chargeRoot?.data?.status ?? -1;
  const targetLabel = targetUname ? `${targetUname} (UID:${targetUid})` : `UID:${targetUid}`;

  if (code === 0 && status === 4) {
    await storage.markCycleDone(doneKey);
    const orderNo = chargeRoot.data?.order_no ?? "";
    const okMsg = `成功使用5B币券为 ${targetLabel} 充电！${orderNo ? ` 单号:${orderNo}` : ""}`;
    await log(okMsg);
    return { ok: true, charged: true, message: okMsg };
  } else {
    const apiMsg = chargeRoot?.data?.msg || chargeRoot?.message || "未知错误";
    const failMsg = `为 ${targetLabel} 充电失败 (code=${code}, status=${status}): ${apiMsg}`;
    await log(failMsg);
    return { ok: false, charged: false, message: failMsg };
  }
}

/**
 * Exact port of upstream CouponAutoReceiver.kt (Misc: 自动领取卡券及经验)
 */
export async function autoReceiveVipCouponsAndExp(
  auth: BiliAuthCookies | null,
  fetchFn: typeof fetch = fetch
): Promise<{ coupons: number; vipExp: boolean; summary: string }> {
  if (!auth || !auth.sessdata || !auth.csrf) {
    return { coupons: 0, vipExp: false, summary: "未登录" };
  }
  let coupons = 0;
  let vipExp = false;

  try {
    const resp = await fetchFn(URL_PRIVILEGE_MY, { credentials: "include" });
    const root = (await resp.json()) as {
      code?: number;
      data?: { list?: Array<{ type?: number; state?: number; vip_type?: number }> };
    };
    const list = root?.data?.list ?? [];
    for (const item of list) {
      const type = item.type ?? -1;
      const state = item.state ?? -1;
      const vipType = item.vip_type ?? 0;
      if (vipType <= 0) continue;

      if (type >= 1 && type <= 7 && state === 0) {
        const form = new URLSearchParams({ type: String(type), csrf: auth.csrf });
        const r = await fetchFn(URL_PRIVILEGE_RECEIVE, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
          body: form.toString(),
        });
        const j = (await r.json()) as { code?: number };
        if (j?.code === 0) coupons++;
      } else if (type === 9 && state === 0) {
        const form = new URLSearchParams({ csrf: auth.csrf });
        const r = await fetchFn(URL_VIP_EXP_ADD, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
          body: form.toString(),
        });
        const j = (await r.json()) as { code?: number };
        if (j?.code === 0) vipExp = true;
      }
    }
  } catch {
    // ignore network failure
  }

  const parts: string[] = [];
  if (coupons > 0) parts.push(`${coupons}张卡券`);
  if (vipExp) parts.push("大会员每日经验");
  return {
    coupons,
    vipExp,
    summary: parts.length ? `${parts.join("、")}自动领取成功！` : "暂无可领取卡券或经验",
  };
}
