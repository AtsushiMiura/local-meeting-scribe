const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const scope = "https://graph.microsoft.com/Files.ReadWrite.AppFolder";
const drive = "https://graph.microsoft.com/v1.0/me/drive";

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function authorizeOneDrive(tenantId: string, clientId: string): Promise<string> {
  if (!guid.test(tenantId) || !guid.test(clientId)) {
    throw new Error("Entra のテナント ID とアプリケーション ID を GUID 形式で入力してください。");
  }
  const authority = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0`;
  const redirect = chrome.identity.getRedirectURL("onedrive");
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const state = crypto.randomUUID();
  const params = new URLSearchParams({
    response_type: "code", response_mode: "query", client_id: clientId, redirect_uri: redirect,
    scope, state, code_challenge_method: "S256", code_challenge: base64Url(new Uint8Array(digest)),
    prompt: "select_account"
  });
  const callback = await chrome.identity.launchWebAuthFlow({
    interactive: true, url: `${authority}/authorize?${params}`
  });
  if (!callback) throw new Error("サインインが中断されました。");
  const url = new URL(callback);
  const expected = new URL(redirect);
  if (url.origin !== expected.origin || url.pathname !== expected.pathname ||
      url.searchParams.get("state") !== state) {
    throw new Error("サインインの応答を確認できませんでした。");
  }
  const code = url.searchParams.get("code");
  if (!code || url.searchParams.has("error")) throw new Error("サインインまたは同意が完了しませんでした。");
  const res = await fetch(`${authority}/token`, {
    method: "POST", redirect: "error", cache: "no-store",
    body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId,
      redirect_uri: redirect, code_verifier: verifier, code, scope })
  });
  if (!res.ok) {
    const info = await res.json().catch(() => ({}));
    const detail = Array.isArray(info.error_codes) ? info.error_codes.filter(Number.isInteger).join(", ") : "";
    throw new Error(`トークンの取得に失敗しました（HTTP ${res.status}${detail ? ", Entra " + detail : ""}）。`);
  }
  const result = await res.json();
  if (typeof result.access_token !== "string" || !result.access_token) throw new Error("トークンがありません。");
  return result.access_token;
}

export async function uploadToOneDriveAppFolder(token: string, filename: string, markdown: string) {
  const options = {
    headers: { Authorization: `Bearer ${token}` }, cache: "no-store", redirect: "error"
  } as const;
  let folderId: string | undefined;
  for (const delay of [0, 1000, 3000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const root = await fetch(`${drive}/special/approot`, options);
    if (root.status === 404) continue;
    if (!root.ok) throw new Error(`アプリフォルダーを取得できませんでした（HTTP ${root.status}）。`);
    const item = await root.json();
    if (typeof item.id !== "string" || !item.id) throw new Error("フォルダー ID を取得できませんでした。");
    folderId = item.id;
    break;
  }
  if (!folderId) throw new Error("アプリフォルダーが見つかりません（404）。時間をおいて再試行してください。");
  const itemUrl = `${drive}/items/${encodeURIComponent(folderId)}:/${encodeURIComponent(filename)}:/content`;
  const upload = await fetch(itemUrl, {
    ...options, method: "PUT", headers: { ...options.headers, "Content-Type": "text/markdown; charset=utf-8" },
    body: markdown
  });
  if (!upload.ok) throw new Error(`ファイルの保存に失敗しました（HTTP ${upload.status}）。`);
  const saved = await upload.json();
  if (saved.name !== filename || saved.size !== new TextEncoder().encode(markdown).byteLength) {
    throw new Error("送信後のファイル名またはサイズを確認できませんでした。");
  }
}
