/**
 * Phase 2 Extension Point: Direct OneDrive Upload via Microsoft Graph API.
 *
 * When IT / Entra ID app registration is approved:
 * 1. Add `"identity"` to manifest.json permissions and register redirect URI from `chrome.identity.getRedirectURL()`.
 * 2. Request minimal delegated scope: `Files.ReadWrite.AppFolder` (limits access strictly to `/Apps/<AppName>`).
 * 3. Upload via:
 *    PUT https://graph.microsoft.com/v1.0/me/drive/special/approot:/{filename}:/content
 */
export interface OneDriveUploadConfig {
  tenantId: string;
  clientId: string;
}

export async function uploadToOneDriveAppFolder(
  accessToken: string,
  filename: string,
  markdownContent: string
): Promise<{ webUrl?: string }> {
  const safeName = encodeURIComponent(filename);
  const endpoint = `https://graph.microsoft.com/v1.0/me/drive/special/approot:/${safeName}:/content`;
  const res = await fetch(endpoint, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "text/markdown; charset=utf-8"
    },
    body: markdownContent
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`OneDrive アップロード失敗 (${res.status}): ${body}`);
  }
  return res.json();
}
