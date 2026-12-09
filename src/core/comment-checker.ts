/**
 * Exact TypeScript port of BiliRoamingX CommentChecker.kt:
 * Checks whether a newly posted comment is publicly visible, shadow-banned (仅本人可见),
 * or deleted by querying Bilibili's reply API WITHOUT credentials (anonymous view).
 */

export type CommentAuditState = "valid" | "blocked" | "deleted" | "unknown";

export interface CommentAuditResult {
  state: CommentAuditState;
  quick: boolean;
  title: string;
  message: string;
}

export async function probeCommentVisibility(params: {
  oid: number;
  rpid: number;
  typeCode?: number;
  fetchFn?: typeof fetch;
}): Promise<CommentAuditState> {
  const fetchFn = params.fetchFn ?? fetch;
  const type = params.typeCode ?? 1;

  try {
    // 1. Check via anonymous /x/v2/reply/reply?oid=...&root=rpid&type=...
    // If comment is deleted -> code 12006 ("评论不存在")
    const detailResp = await fetchFn(
      `https://api.bilibili.com/x/v2/reply/reply?oid=${params.oid}&type=${type}&root=${params.rpid}&pn=1&ps=1`,
      { credentials: "omit" }
    );
    if (detailResp.ok) {
      const json = (await detailResp.json()) as {
        code?: number;
        data?: { root?: { rpid?: number } | null };
      };
      if (json?.code === 12006 || json?.code === -404) {
        return "deleted";
      }
      if (json?.code === 0 && json?.data?.root?.rpid === params.rpid) {
        return "valid";
      }
      if (json?.code === 0 && !json?.data?.root) {
        return "blocked";
      }
    }
  } catch {
    return "unknown";
  }
  return "unknown";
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
