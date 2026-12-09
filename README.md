# Local Scribe (v0.1.0)

Mac / Windows 向け Chrome Side Panel 拡張機能（Manifest V3）。  
会議音声をブラウザ内で完全にオンデバイス文字起こし・用語辞書補正・自動要約し、Markdown 保存や **Sansan コンタクト登録 (`POST /v6.0/reports`)** まで一気通貫で行えます。

## 主な特徴 (v0.1.0)

- **shadcn/ui (Theme: Cyan / OKLCH) × Chrome Side Panel 最適化 UI**:
  - React + Tailwind CSS + Radix UI (`Tabs` / `Dialog` / `Switch` / `Slot`) + Lucide アイコンによるコード所有型コンポーネント設計 (`src/components/ui/`)。
  - OKLCH ベースの **Cyan テーマ**（ライト／ダーク切替対応）と、360〜420px の狭いサイドパネル幅に最適化した `100dvh` 固定ヘッダー＋独立スクロール構造。
- **Sansan Open API v6.0 コンタクト登録 & 暗号化保管**:
  - 各自の Sansan 個人 API Key を **Web Crypto API (AES-GCM 256-bit / `extractable: false` 鍵)** で暗号化してローカル保管。
  - `manifest.json` の `host_permissions` (`https://api.sansan.com/*`) により、中継サーバーなしで `GET /v6.0/bizCards/search`（相手先名刺検索）および `POST /v6.0/reports`（コンタクト登録）を実行可能。
  - 要約テンプレートを「標準議事録」と「**Sansan 商談コンタクト用**」で切替でき、送信前の確認・編集ダイアログを挟んで誤送信を防止。
- **差し替え可能なローカル AI モデル (ASR / LLM プリセット)**:
  - ASR: `Cohere Transcribe 2 Nano (4-bit ONNX)` / `Transformers.js` 汎用 ASR アダプタ。
  - LLM: `LFM3-1.7B-ONNX (q4f16)` / Apache 2.0 代替 `Qwen3-1.7B-ONNX`。
- **用語辞書（医療・ビジネス・社内用語・製品/サービス名）＋ メモリ暴走対策**:
  - ASR 直後の決定論的置換＋LLM 動的注入（聞き間違い推定時のみ補正・英語表記維持・創作禁止）。
  - 専用 Web Worker 排他実行＋`worker.terminate()` 即時解放、強制解放ボタン、モデルキャッシュ全削除、IndexedDB TTL 自動削除を搭載。

## ビルド・テスト手順

Node.js の版は [.node-version](.node-version)、npm の版は [package.json](package.json) の `devEngines.packageManager.version` に固定しています。mise はこのディレクトリの [mise.toml](mise.toml) を使って Node.js を選択します。初回に信頼確認が表示されたら設定内容を確認してください。npm の版が異なると `npm ci` と `npm run` はエラーになります。

配布の受け入れ基準は [技術仕様書の第6章](SPEC.md#6-cicd-と配布の受け入れ基準) に記載しています。

```bash
npm ci
npm test
npm run build
```

Chrome の `chrome://extensions`（デベロッパーモード ON）から `dist/` を読み込んで利用できます。
