/**
 * Desktop External Video Downloader (Feature 2 adaptation per 2A):
 * - Custom URI protocol template launch (motrix://, bbdown://, yt-dlp://, custom)
 * - Copy video URL / CLI command (BBDown / yt-dlp)
 * - Optional Aria2 / Motrix JSON-RPC push (http://127.0.0.1:6800/jsonrpc)
 */

export interface ExternalDownloadTemplateVars {
  url: string;
  bvid?: string;
  title?: string;
}

export function renderDownloadTemplate(template: string, vars: ExternalDownloadTemplateVars): string {
  const safeTitle = (vars.title ?? "").replace(/["\\<>|:*?/\r\n]/g, " ").trim();
  return template
    .replace(/\{encodedUrl\}/g, encodeURIComponent(vars.url))
    .replace(/\{url\}/g, vars.url)
    .replace(/\{bvid\}/g, vars.bvid ?? "")
    .replace(/\{title\}/g, safeTitle)
    .replace(/\{encodedTitle\}/g, encodeURIComponent(safeTitle));
}

export async function pushToAria2JsonRpc(params: {
  rpcUrl: string;
  secret?: string;
  targetUrl: string;
  filename?: string;
  referer?: string;
  headers?: Record<string, string>;
  fetchFn?: typeof fetch;
}): Promise<{ ok: boolean; gid?: string; message: string }> {
  const fetchFn = params.fetchFn ?? fetch;
  const endpoint = (params.rpcUrl || "http://127.0.0.1:6800/jsonrpc").trim();

  const headerList: string[] = [];
  if (params.referer) headerList.push(`Referer: ${params.referer}`);
  headerList.push(
    "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
  );
  if (params.headers) {
    for (const [k, v] of Object.entries(params.headers)) {
      headerList.push(`${k}: ${v}`);
    }
  }

  const options: Record<string, unknown> = { header: headerList };
  if (params.filename) options.out = params.filename;

  const rpcParams: unknown[] = [];
  if (params.secret?.trim()) {
    rpcParams.push(`token:${params.secret.trim()}`);
  }
  rpcParams.push([params.targetUrl]);
  rpcParams.push(options);

  const body = {
    jsonrpc: "2.0",
    id: `brx-${Date.now()}`,
    method: "aria2.addUri",
    params: rpcParams,
  };

  try {
    const resp = await fetchFn(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(body),
    });
    const text = await resp.text();
    if (!resp.ok) {
      return { ok: false, message: `Aria2/Motrix 返回 HTTP ${resp.status}: ${text.slice(0, 120)}` };
    }
    const json = JSON.parse(text) as { result?: string; error?: { message?: string } };
    if (json.error) {
      return { ok: false, message: `Aria2 RPC 错误: ${json.error.message ?? "未知错误"}` };
    }
    return {
      ok: true,
      gid: json.result,
      message: `已推送到 Aria2 / Motrix (GID: ${json.result ?? "OK"})`,
    };
  } catch (err) {
    return {
      ok: false,
      message: `无法连接 Aria2/Motrix (${endpoint})：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
