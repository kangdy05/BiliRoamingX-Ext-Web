/**
 * Exact TypeScript port of BiliRoamingX CommentChecker.kt:
 * Checks whether a newly posted comment is publicly visible, shadow-banned (仅本人可见),
 * or deleted by querying Bilibili's reply API WITHOUT credentials vs WITH credentials.
 * Supports both top-level comments and sub-replies (via rootId).
 */

export type CommentAuditState = "valid" | "blocked" | "deleted" | "unknown";

export interface CommentAuditResult {
  state: CommentAuditState;
  quick: boolean;
  title: string;
  message: string;
}

const RATE_LIMIT_CODES = new Set([-352, -403, -412]);
const DELETED_CODES = new Set([12006, 12022, -404]);

interface ReplyDetailJson {
  code?: number;
  data?: {
    page?: { count?: number; num?: number; size?: number };
    root?: { rpid?: number; rcount?: number } | null;
    replies?: Array<{ rpid?: number }> | null;
  };
}

async function probeTopLevelVisibility(
  oid: number,
  rpid: number,
  type: number,
  fetchFn: typeof fetch
): Promise<CommentAuditState> {
  const url = `https://api.bilibili.com/x/v2/reply/reply?oid=${oid}&type=${type}&root=${rpid}&pn=1&ps=10`;
  try {
    const anonResp = await fetchFn(url, { credentials: "omit" });
    if (!anonResp.ok) return "unknown";
    const anonJson = (await anonResp.json()) as ReplyDetailJson;
    const anonCode = anonJson?.code ?? -1;

    if (RATE_LIMIT_CODES.has(anonCode)) return "unknown";
    if (DELETED_CODES.has(anonCode)) return "deleted";
    if (anonCode === 0 && anonJson?.data?.root?.rpid === rpid) {
      return "valid";
    }

    if (anonCode === 0 && !anonJson?.data?.root) {
      const authResp = await fetchFn(url, { credentials: "include" });
      if (!authResp.ok) return "unknown";
      const authJson = (await authResp.json()) as ReplyDetailJson;
      const authCode = authJson?.code ?? -1;

      if (RATE_LIMIT_CODES.has(authCode)) return "unknown";
      if (authCode === 0 && authJson?.data?.root?.rpid === rpid) {
        return "blocked";
      }
      if (DELETED_CODES.has(authCode) || (authCode === 0 && !authJson?.data?.root)) {
        return "deleted";
      }
    }
  } catch {
    return "unknown";
  }
  return "unknown";
}

type SubProbeOutcome = "found" | "not_found" | "unknown";

async function querySubReplyPresence(
  oid: number,
  rpid: number,
  rootId: number,
  type: number,
  credentials: RequestCredentials,
  fetchFn: typeof fetch
): Promise<SubProbeOutcome> {
  const fetchPage = async (pn: number): Promise<ReplyDetailJson | null> => {
    const resp = await fetchFn(
      `https://api.bilibili.com/x/v2/reply/reply?oid=${oid}&type=${type}&root=${rootId}&pn=${pn}&ps=20`,
      { credentials }
    );
    if (!resp.ok) return null;
    return (await resp.json()) as ReplyDetailJson;
  };

  try {
    const p1 = await fetchPage(1);
    if (!p1) return "unknown";
    const c1 = p1.code ?? -1;
    if (RATE_LIMIT_CODES.has(c1)) return "unknown";
    if (DELETED_CODES.has(c1)) return "not_found";
    if (c1 !== 0) return "unknown";

    if (Array.isArray(p1.data?.replies) && p1.data.replies.some((r) => r?.rpid === rpid)) {
      return "found";
    }

    const count = Number(p1.data?.page?.count ?? p1.data?.root?.rcount ?? 0);
    if (count > 20) {
      const lastPage = Math.ceil(count / 20);
      if (lastPage > 1) {
        const pLast = await fetchPage(lastPage);
        if (!pLast) return "unknown";
        const cLast = pLast.code ?? -1;
        if (RATE_LIMIT_CODES.has(cLast)) return "unknown";
        if (DELETED_CODES.has(cLast)) return "not_found";
        if (cLast !== 0) return "unknown";

        if (
          Array.isArray(pLast.data?.replies) &&
          pLast.data.replies.some((r) => r?.rpid === rpid)
        ) {
          return "found";
        }
      }
    }

    return "not_found";
  } catch {
    return "unknown";
  }
}

async function probeSubReplyVisibility(
  oid: number,
  rpid: number,
  rootId: number,
  type: number,
  fetchFn: typeof fetch
): Promise<CommentAuditState> {
  const anonOutcome = await querySubReplyPresence(oid, rpid, rootId, type, "omit", fetchFn);
  if (anonOutcome === "found") return "valid";
  if (anonOutcome === "unknown") return "unknown";

  const authOutcome = await querySubReplyPresence(oid, rpid, rootId, type, "include", fetchFn);
  if (authOutcome === "found") return "blocked";
  if (authOutcome === "unknown") return "unknown";
  return "deleted";
}

export async function probeCommentVisibility(params: {
  oid: number;
  rpid: number;
  rootId?: number;
  typeCode?: number;
  fetchFn?: typeof fetch;
}): Promise<CommentAuditState> {
  const fetchFn = params.fetchFn ?? fetch;
  const type = params.typeCode ?? 1;
  const rootId = params.rootId;

  if (rootId && rootId > 0 && rootId !== params.rpid) {
    return probeSubReplyVisibility(params.oid, params.rpid, rootId, type, fetchFn);
  }
  return probeTopLevelVisibility(params.oid, params.rpid, type, fetchFn);
}

export function formatCommentAuditMessage(
  state: CommentAuditState,
  quick: boolean,
  commentText: string
): CommentAuditResult {
  const title = "评论检查结果";
  let tip: string;
  if (state === "valid") {
    tip = "✅ 你发布的评论已通过审核，对所有人可见。";
  } else if (state === "blocked") {
    tip = quick
      ? "⚠️ 你发布的评论瞬间被阿瓦隆自净系统屏蔽，仅本人可见。"
      : "⚠️ 你发布的评论被阿瓦隆自净系统屏蔽，仅本人可见。";
  } else if (state === "deleted") {
    tip = quick
      ? "❌ 你发布的评论瞬间被阿瓦隆自净系统删除。"
      : "❌ 你发布的评论被阿瓦隆自净系统删除。";
  } else {
    tip = "ℹ️ 暂时无法确认评论审核状态，请稍后无痕查看。";
  }
  return {
    state,
    quick,
    title,
    message: `${tip}\n\n评论内容：\n${commentText}`,
  };
}
