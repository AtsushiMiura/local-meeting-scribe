import { afterEach, describe, expect, it, vi } from "vitest";
import { authorizeOneDrive, uploadToOneDriveAppFolder } from "../src/export/onedrive";

const client = "12345678-1234-4234-8234-123456789abc";
const tenant = "11111111-2222-4333-8444-555555555555";
const redirect = "https://example.chromiumapp.org/onedrive";
const filename = "検証.md";
const markdown = "# 保存テスト";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function identity(callback: (url: URL) => string) {
  vi.stubGlobal("chrome", { identity: {
    getRedirectURL: () => redirect,
    launchWebAuthFlow: async ({ url }: { url: string }) => callback(new URL(url))
  } });
}

describe("Entra サインイン", () => {
  it("requests only the app-folder scope and redeems the code with its matching PKCE verifier", async () => {
    let challenge = "";
    identity(url => {
      expect(url.origin).toBe("https://login.microsoftonline.com");
      expect(url.searchParams.get("scope")).toBe("https://graph.microsoft.com/Files.ReadWrite.AppFolder");
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      challenge = url.searchParams.get("code_challenge")!;
      return redirect + "?code=test-code&state=" + url.searchParams.get("state");
    });
    const exchange = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`);
      const body = init.body as URLSearchParams;
      expect(body.get("code")).toBe("test-code");
      expect(body.get("redirect_uri")).toBe(redirect);
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.get("code_verifier")!));
      const actual = btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
      expect(actual).toBe(challenge);
      return Response.json({access_token:"fixture"});
    });
    vi.stubGlobal("fetch", exchange);
    await expect(authorizeOneDrive(tenant, client)).resolves.toBe("fixture");
    expect(exchange).toHaveBeenCalledOnce();
  });

  it.each(["wrong state", "wrong redirect", "denied"])("rejects %s before code exchange", async kind => {
    identity(url => {
      const state = url.searchParams.get("state");
      if (kind === "denied") return redirect + "?error=access_denied&state=" + state;
      if (kind === "wrong redirect") return redirect + "/other?code=c&state=" + state;
      return redirect + "?code=c&state=wrong";
    });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(authorizeOneDrive(tenant, client)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("OneDrive アプリフォルダー", () => {
  it("retries an initial 404 and uploads the exact UTF-8 fixture under the returned ID", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, {status:404}))
      .mockResolvedValueOnce(Response.json({id:"folder!1"}))
      .mockResolvedValueOnce(Response.json({name:filename,size:17},{status:201}));
    vi.stubGlobal("fetch", fetch);
    const upload = uploadToOneDriveAppFolder("fixture", filename, markdown);
    await vi.runAllTimersAsync();
    await upload;
    expect(fetch.mock.calls[0][0]).toBe("https://graph.microsoft.com/v1.0/me/drive/special/approot");
    expect(fetch.mock.calls[2]).toEqual([
      "https://graph.microsoft.com/v1.0/me/drive/items/folder!1:/" + encodeURIComponent(filename) + ":/content",
      expect.objectContaining({method:"PUT", body:markdown, headers:{Authorization:"Bearer fixture", "Content-Type":"text/markdown; charset=utf-8"}})
    ]);
  });

  it("stops after three 404s or immediately on a 403", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockResolvedValue(new Response(null, {status:404}));
    vi.stubGlobal("fetch", fetch);
    const check = expect(uploadToOneDriveAppFolder("fixture", filename, markdown)).rejects.toThrow("404");
    await vi.runAllTimersAsync();
    await check;
    expect(fetch).toHaveBeenCalledTimes(3);
    fetch.mockClear().mockResolvedValue(new Response(null, {status:403}));
    await expect(uploadToOneDriveAppFolder("fixture", filename, markdown)).rejects.toThrow("403");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([401, 403, 507])("reports failed writes (HTTP %i)", async status => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({id:"folder"}))
      .mockResolvedValueOnce(new Response(null,{status})));
    await expect(uploadToOneDriveAppFolder("fixture", filename, markdown)).rejects.toThrow(String(status));
  });
});
