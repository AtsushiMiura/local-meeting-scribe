import { useState } from "react";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { authorizeOneDrive, uploadToOneDriveAppFolder } from "@/export/onedrive";

export function OneDriveTrial() {
  const [tenant, setTenant] = useState("");
  const [client, setClient] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const redirect = globalThis.chrome?.identity?.getRedirectURL("onedrive");

  async function run() {
    setPending(true);
    setMessage("組織アカウントでサインインしてください。");
    try {
      const token = await authorizeOneDrive(tenant.trim(), client.trim());
      setMessage("アプリフォルダーにテストファイルを保存しています。");
      const filename = `scribe-test-${crypto.randomUUID()}.md`;
      await uploadToOneDriveAppFolder(token, filename, "# 保存テスト");
      setMessage(`OneDrive に保存しました（17 バイト）：${filename}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "保存を確認できませんでした。");
    } finally {
      setPending(false);
    }
  }

  return <Card>
    <CardHeader><CardTitle>OneDrive 保存テスト</CardTitle></CardHeader>
    <CardContent className="space-y-2">
      <p>組織アカウントでサインインし、専用フォルダーに「# 保存テスト」と書いた Markdown を1件保存します。</p>
      <p>Entra の SPA リダイレクト URI<br/><code className="break-all">{redirect ?? "拡張機能として開いてください"}</code></p>
      <label className="block">ディレクトリ（テナント）ID<Input value={tenant} onChange={e => setTenant(e.target.value)} /></label>
      <label className="block">アプリケーション（クライアント）ID<Input value={client} onChange={e => setClient(e.target.value)} /></label>
      <Button disabled={pending || !redirect || !tenant.trim() || !client.trim()} onClick={run}>サインインしてテスト保存</Button>
      <p role="status" className="break-words">{message}</p>
    </CardContent>
  </Card>;
}
