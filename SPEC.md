# Local Scribe v0.1.0 技術仕様書

- **バージョン**: v0.1.0
- **仕様固定日**　2026-12-09。本書を初回 Git 登録の仕様基準とする。配布前の実機確認項目は第6章に記載する。
- **対象プラットフォーム**: Google Chrome（macOS / Windows、ローカル要約には WebGPU が必要。Linux は対象外）
- **配布形態**: Chrome Extension（Manifest V3 / Side Panel UI）。社内配布は Microsoft Intune（`ExtensionInstallForcelist`）または Chrome Web Store 限定公開（Unlisted）を想定。

---

## 1. プロジェクト概要と設計方針

### 1.1 目的
社内会議・オンライン商談・対面ミーティングの音声を **完全オンデバイス（ブラウザ内完結）** でリアルタイム文字起こし・用語辞書補正・自動要約し、Markdown 保存（ローカル／OneDrive 同期フォルダ）および **Sansan コンタクト登録（Open API v6.0）** までを一気通貫で行う Chrome サイドパネル拡張機能。

### 1.2 非機能要件・基本ポリシー
- **ローカルファースト**　必要なモデルをオンラインで取得・キャッシュした後は、Entra ID へのサインインやネットワーク接続がなくても、対応端末で録音、文字起こし、用語補正、要約、Markdown 保存まで完了できることを要件とする。
- **プライバシー**　音声・文字起こし・要約の推論は端末内で行う。Sansan へは、利用者が名刺検索したときに会社名またはメールアドレスを、登録操作時に確認画面の出席者・日時・メモ（要約を含み得る）等を送る。
- **メモリ安全性（排他ライフサイクル）**: 録音中の ASR モデルと録音後の要約 LLM モデルを同時ロードしない。推論は専用 Web Worker で実行し、フェーズ切替・終了・異常時に必ず `worker.terminate()` を呼んで WASM ヒープと WebGPU バッファを強制解放する。
- **モデル差し替え容易性**: ASR / LLM ともにプリセット定義（`src/ml/presets.ts`）と設定画面から URL・モデル ID・バックエンド・量子化形式（`dtype`）を変更可能とする。
- **ローカルデータ保護**: IndexedDB の会議履歴は OS のディスク暗号化（FileVault / BitLocker）を前提に平文保存＋TTL 自動削除（デフォルト 7 日）とする。一方、**Sansan 個人 API Key は Web Crypto API（AES-GCM 256-bit / `extractable: false` 鍵）で暗号化保管**する。

---

## 2. システムアーキテクチャ

```text
[Chrome Side Panel (React + shadcn/ui Cyan)]
  ├─ Audio Capture (getUserMedia + getDisplayMedia + AudioWorklet)
  │    └─ 16kHz Mono PCM → VadAudioChunker (target 20s / default split threshold 28s)
  │         └─ BoundedAsyncQueue (maxPending=5, backpressure drop-oldest)
  ├─ WorkerModelClient (専用 Web Worker をフェーズ毎に生成・terminate)
  │    ├─ Phase 1 (録音中): ASR Engine
  │    │    ├─ cohere-onnx: CohereNanoOnnxEngine (onnxruntime-web/webgpu, 128-bin Log-Mel)
  │    │    └─ transformers-asr: TransformersAsrEngine (@huggingface/transformers)
  │    └─ Phase 2 (停止後): Summarizer Engine (Lfm3SummarizerEngine / WebGPU)
  │         └─ 用語辞書 Layer 2 動的抽出 + テンプレート (standard / sansan-sales)
  ├─ Local Storage
  │    ├─ IndexedDB ("local-meeting-scribe-db"): sessions / chunks / kv（辞書・設定・保存先等）
  │    └─ Keystore ("local-scribe-keystore" + chrome.storage.local): AES-GCM 暗号化 API Key
  └─ Export / Integrations
       ├─ Markdown Download / File System Access API (showDirectoryPicker)
       └─ Sansan Open API v6.0 (GET /bizCards/search, POST /reports)
```

---

## 3. 技術スタック & デザインシステム

### 3.1 ランタイム・ビルド
- **言語 / フレームワーク**: TypeScript 5 + React 18 + Vite 5 (`@vitejs/plugin-react`)
- **テスト**: Vitest 2.1（`npm test`）
- **推論ランタイム**: `onnxruntime-web@^1.21.0`, `@huggingface/transformers@^4.0.0`
- **MV3 CSP 対策**:
  - `manifest.json`: `"content_security_policy": { "extension_pages": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';" }`
  - Vite は Cohere 直接推論用の WASM/MJS を `dist/ort/` に、Transformers.js が依存する版を `dist/ort/transformers/` にコピーする。各エンジンが対応する拡張内 URL を使い、WASM をシングルスレッドで実行する。

### 3.2 デザインシステム（shadcn/ui / Theme: Cyan）
- **スタイル基盤**: Tailwind CSS v3 + `components.json`（`style: "new-york"`, `baseColor: "zinc"`, `iconLibrary: "lucide"`）
- **コード所有型コンポーネント**: `src/components/ui/` 配下に Radix UI ベース（`Tabs`, `Dialog`, `Switch`, `Slot`）＋ `cva` / `cn()` で実装。
- **Cyan テーマ（OKLCH トークン / `src/sidepanel/globals.css`）**:
  - Light: `--primary: oklch(0.609 0.126 221.723)`（Cyan 600）, `--accent: oklch(0.956 0.045 203.388)`
  - Dark: `--primary: oklch(0.715 0.143 215.221)`（Cyan 500）, `--background: oklch(0.141 0.005 285.823)`（Zinc 950）
  - ヘッダーからライト／ダーク切替可能（`localStorage` 保存）。
- **Chrome Side Panel 最適化**:
  - 狭い幅（360〜420px）を前提に `h-dvh flex-col overflow-hidden` を採用し、ヘッダーと録音コントロールを固定、タブ内コンテンツのみ独立スクロール。
  - 狭い領域でのクリッピング防止のため、セレクトボックスはネイティブアクセシブルな `Select` コンポーネントを使用。

---

## 4. 機能仕様

### 4.1 音声キャプチャ（`src/audio/`）
- **3 モード対応**:
  - `hybrid`（デフォルト）: マイク (`getUserMedia`) ＋ システム音声 (`getDisplayMedia` で画面全体＋「システムオーディオも共有」) を Web Audio API でミックス。
  - `mic`: 対面会議向けマイク単体。
  - `system`: システム音声のみ。
- **PCM 取得**: AudioWorklet で PCM を取り込み、キャプチャ側で 16 kHz モノラルへリサンプリングする。Worklet を初期化できない場合は ScriptProcessor に切り替える。
- **チャンク分割・バックプレッシャー**: `VadAudioChunker`（無音境界検出、目標 20 秒、分割しきい値は既定 28 秒・設定上限 33 秒、フレーム境界で分割）→ `BoundedAsyncQueue`（未処理上限 5 チャンク、超過時は最古を破棄してメモリ膨張を防止）。

### 4.2 ローカル AI モデル & プリセット（`src/ml/`）

サイドパネルで文字起こしの言語を「日本語固定」（初期値）、「英語固定」、「自動検出」から選ぶ。どちらの ASR バックエンドも選択した設定で各音声チャンクを処理する。自動検出では言語の判定をモデルに任せる。

以下は実装に含まれる候補。業務配布に採用するリビジョン・利用条件・動作環境は配布前に確認する。
- **ASR プリセット（`ASR_PRESETS`）**:
  1. `cohere-nano-q4`（推奨・デフォルト）: `backend: "cohere-onnx"`, `https://huggingface.co/rjwittams/cohere-transcribe-2-nano-onnx-q4/resolve/main`（約 286 MB / Apache 2.0）。WebGPU `shader-f16` 検出時は `encoder-fp16.onnx`、非対応時は `encoder.onnx` へ自動フォールバック。128-bin Log-Mel (`n_fft=512, win=400, hop=160, pre_emphasis=0.97`)。
  2. `whisper-small-onnx`（汎用フォールバック）: `backend: "transformers-asr"`, `onnx-community/whisper-small`（約 250 MB / MIT）。
- **LLM プリセット（`LLM_PRESETS`）**:
  1. `lfm3-1.7b`（推奨・デフォルト）: `onnx-community/LFM3-1.7B-ONNX`, `dtype: "q4f16"`, WebGPU（約 1.1 GB）。
  2. `qwen3-1.7b`（Apache 2.0 代替）: `onnx-community/Qwen3-1.7B-ONNX`, `dtype: "q4f16"`, WebGPU（約 1.1 GB / Apache 2.0）。
- **モデルホスト差し替え**: 設定画面から ASR URL / HF ID・バックエンド・LLM ID・`dtype`（`q4f16` / `q4` / `fp16`）を変更できる。取得先を追加する場合は拡張のホスト権限と配信元の設定を確認する。
- **タイムアウト・緊急停止**: ASR チャンク推論 45 秒、LLM 要約 180 秒のタイムアウトを `WorkerModelClient` で監視。ヘッダー常設の「強制解放」ボタンで録音停止・キュー破棄・`worker.terminate()` を即時実行。

### 4.3 用語辞書と後処理プロンプト（`src/glossary/`, `src/ml/summarizerEngine.ts`）
- **カテゴリ**: `医療` / `ビジネス` / `社内用語` / `製品・サービス名` / `その他`。CSV（`term,reading,aliases,category,note`）のインポート／エクスポート（`terminology-glossary.csv`）対応。
- **2 層補正**:
  - **Layer 1（ASR 直後）**: `applyReplacementRules` による決定論的な即時文字列／正規表現置換。
  - **Layer 2（要約時）**: `selectRelevantGlossaryEntries`（NFKC 正規化＋バイグラム重なりスコア、上限 45 語）で関連用語のみ抽出し LLM プロンプトへ注入。
- **プロンプト厳守ルール（全テンプレート共通）**:
  1. 用語辞書にある語は、文脈や音の類似から「聞き間違い」と推定できる場合のみ正規表記へ揃える（無関係な語を無理に置換しない）。
  2. 英語の製品名・サービス名・略語（例: `Entra ID`, `HbA1c`, `PoC`, `MRR` 等）を勝手にカタカナ化しない。
  3. 発言にない事実・数値・決定事項を創作しない。
- **出力テンプレート切替（`settings.summaryTemplate`）**:
  - `standard`: `## 会議の要約` / `## 決定事項` / `## アクションアイテム` / `## 補正した用語`
  - `sansan-sales`: `【商談サマリ】` / `【顧客の課題・ニーズ】` / `【提案内容・顧客の反応】` / `【決定事項】` / `【ネクストアクション】` / `【補足・検討条件】`

### 4.4 Sansan Open API v6.0 連携（`src/integrations/sansan.ts`, `src/components/SansanDialog.tsx`）
- **権限**: `manifest.json` の `host_permissions` に `"https://api.sansan.com/*"` を宣言（MV3 拡張機能から CORS を回避して直接呼び出し可能）。
- **認証**: 各自の Sansan 個人 API Key を設定画面から入力し、`X-Sansan-Api-Key` ヘッダーで送信。保管には `src/storage/cryptoStore.ts`（AES-GCM 256-bit / `extractable: false` 鍵）を使用。
- **名刺検索**　会社名またはメールアドレスで検索し、利用者が選んだ名刺から会社名・姓・名・メールアドレスを転記する。現行の登録リクエストに名刺 ID・人物 ID は含まれない。会社名の表記揺れや重複名刺を Sansan 側でどう照合するかは実環境で確認し、その結果を基に取引先の事前登録・名寄せの要否を判断する。
- **コンタクト登録（`POST https://api.sansan.com/v6.0/reports`）**:
  - **必須項目**: `startTime`, `endTime`, `externalAttendees`（`companyName` / `firstName` / `lastName` のいずれか必須、各 250 文字以内）, `type`。
  - **日時制約**: 端末の UTC オフセットを付けて秒を 00 にする（日本時間の例は `YYYY-MM-DDThh:mm:00+09:00`）。
  - **コンタクト区分 (`type`)**: 会議用途に絞り **`OnlineMeeting`（デフォルト）** と **`Meeting`（面会）** の 2 択のみ提供（`category` 項目は Sansan POST API に存在しないため対象外）。
  - **送信前確認**: LLM 生成テキストを編集可能なプレビューダイアログで確認してから送信。

### 4.5 ストレージ・エクスポート・暴走対策（`src/storage/`, `src/export/`）
- **永続化**: `unlimitedStorage` 権限＋起動時 `navigator.storage.persist()` でブラウザによるモデルキャッシュの自動削除を抑制。
- **削除トリガー**: 「モデルキャッシュ削除」（推論を停止して対象の Cache Storage を削除）、「録音履歴を全削除」、および `historyRetentionDays`（デフォルト 7 日 / 0 で無効）による起動時自動パージ。
- **Markdown 保存**　通常ダウンロードまたは選択したローカルフォルダへの書き出しで保存を完了する。OneDrive 同期フォルダを選んだときは、その後の同期を端末の OneDrive クライアントに委ねる。
- **OneDrive 直接保存の試作**　設定画面からサインインし、Microsoft Graph の委任権限 `Files.ReadWrite.AppFolder` で固定のテスト文を保存する。`approot` から取得したフォルダー ID を使い、保存後にファイル名とバイト数を確認する。会議の Markdown を直接送る機能は今後の検討対象とする。

---

## 5. ディレクトリ・ファイル構成

```text
local-meeting-scribe/
├── components.json                 # shadcn/ui 設定 (new-york / zinc / lucide)
├── package.json                    # v0.1.0 依存関係・スクリプト
├── postcss.config.js               # Tailwind / Autoprefixer
├── tailwind.config.js              # OKLCH セマンティック変数マッピング
├── tsconfig.json                   # TypeScript (react-jsx, @/* エイリアス)
├── vite.config.ts                  # React + ES Worker + dist/ort/ コピープラグイン
├── sidepanel.html                  # React マウントポイント
├── public/
│   ├── manifest.json               # MV3 マニフェスト (v0.1.0)
│   ├── pcm-worklet.js              # AudioWorkletProcessor (PCM 抽出)
│   └── icons/icon{16,48,128}.png
├── src/
│   ├── types.ts                    # 共通型・DEFAULT_SETTINGS
│   ├── background.ts               # Side Panel 開閉制御
│   ├── lib/utils.ts                # cn() ユーティリティ
│   ├── audio/
│   │   ├── capture.ts              # ハイブリッド録音 (Mic + DisplayMedia)
│   │   ├── chunker.ts              # 16kHz リサンプル & VAD チャンク分割
│   │   ├── recordingTranscript.ts  # 会議単位のキューとチャンク番号
│   │   ├── chunkQueue.ts           # BoundedAsyncQueue (maxPending=5)
│   │   └── mel.ts                  # 128-bin Log-Mel スペクトログラム
│   ├── glossary/
│   │   └── glossary.ts             # Layer 1 置換 / Layer 2 抽出 / CSV I/O
│   ├── integrations/
│   │   └── sansan.ts               # Sansan Open API v6.0 クライアント & バリデーション
│   ├── ml/
│   │   ├── presets.ts              # ASR_PRESETS / LLM_PRESETS
│   │   ├── cache.ts                # WebGPU 検出 / ストレージ容量 / キャッシュ全削除
│   │   ├── asrEngine.ts            # CohereNanoOnnxEngine
│   │   ├── transformersAsrEngine.ts# Transformers.js 汎用 ASR アダプタ
│   │   ├── summarizerEngine.ts     # Lfm3SummarizerEngine & プロンプト生成
│   │   ├── inference.worker.ts     # 専用推論 Web Worker
│   │   ├── workerClient.ts         # Worker 排他制御・タイムアウト・forceKill
│   │   └── modelManager.ts         # 排他ライフサイクル参照実装
│   ├── storage/
│   │   ├── db.ts                   # IndexedDB 永続化 & TTL 自動削除
│   │   └── cryptoStore.ts          # Web Crypto AES-GCM 256-bit API Key 保管
│   ├── export/
│   │   ├── markdown.ts             # Markdown 整形・保存・ファイル名サニタイズ
│   │   └── onedrive.ts             # OneDrive 検証用の認証・保存
│   ├── components/
│   │   ├── SansanDialog.tsx        # Sansan 名刺検索・編集プレビュー・送信ダイアログ
│   │   └── ui/                     # shadcn/ui (badge, button, card, dialog, input, select, switch, tabs, textarea)
│   └── sidepanel/
│       ├── globals.css             # Tailwind + shadcn/ui Cyan テーマ (OKLCH)
│       ├── main.tsx                # React 18 エントリーポイント
│       └── App.tsx                 # サイドパネル本体 UI
└── tests/
    ├── core.test.ts                # 機能別の単体テスト
    └── recording.test.ts           # 録音のキャンセル・会議間の分離
```

---

## 6. CI/CD と配布の受け入れ基準

初回コミットでは検証コマンドをローカルで実行する。GitHub Actions のワークフローは未導入。リポジトリの公開、CI の導入、拡張の配布はそれぞれ独立して決める。

### 6.1 変更ごとの自動検証（CI）

変更提案の作成・更新時と既定ブランチの更新時に、対象コミットをクリーンな作業領域で検証する。CI は `.node-version` の Node.js と `package.json` の `devEngines.packageManager.version` の npm を使う。更新時は lockfile と組み合わせて再検証する。

```sh
npm ci
npm test
npm run build
```

- `build` は TypeScript の型検査と Vite ビルドを順に実行する。依存取得・テスト・型検査・ビルドのいずれかが失敗したら配布候補の作成を止める。
- `package.json`、lockfile のルート情報（最上位と `packages[""]`）、拡張 manifest のバージョンを照合する。lockfile の直接依存定義も `package.json` と照合する。
- 検証には架空の会議・取引先データと Sansan のモック応答を使う。通常の CI は実 API キー、実録音、モデル本体のダウンロード、配布用資格情報を必要としない。
- GitHub Actions を採用する場合は、`pull_request` と既定ブランチへの `push` を検証対象とし、`GITHUB_TOKEN` の権限は `contents: read` に限定する。外部フォークの PR も同じ条件で検証する。
- ビルドした manifest の参照先、アイコン、サイドパネルとそのアセット、background、PCM worklet、推論 Worker、各 ONNX Runtime に対応する WASM/MJS の組と版を検査する。検査済みの `dist/` の中身だけを ZIP にし、展開時に manifest が直下にあることを確認する。

### 6.2 配布前の実機確認

- macOS と Windows の対象 Chrome に同じ配布候補を読み込み、サイドパネルと採用モデルの起動、CSP エラーの有無を確認する。
- 採用モデルを取得後にネットワークを切って拡張を開き直す。Entra ID 未サインインで録音、文字起こし、辞書補正、要約、Markdown のローカル保存まで通ることを確認する。
- マイク・共有音声・混合の各モードについて OS と共有元を記録する。許可拒否・キャンセル後のマイク解放と再試行、停止直後の再操作、別会議へのチャンク混入がないこと、履歴削除を確認する。
- オンライン試験ではモデル取得・名刺検索・登録それぞれの通信先と送信項目を確認する。名寄せの挙動は検証用データで確認する。

2026-12-09 に macOS の Chrome 158（WebGPU）で既定の ASR・要約モデルを取得し、外部通信を遮断して拡張を開き直した。マイク入力に日本語の合成会議音声を流し、「日本語固定」と「自動検出」の両方で Markdown を保存した。どちらも会議日時、資料の準備担当と期限が文字起こしと要約に残り、用語置換も反映された。

同じ条件で日本語の後に英語を流すと、自動検出で各区間が原語のまま文字起こしされた。ただし、両区間で異なる次回会議日を述べたところ、要約では片方だけが決定事項となり、見出しも重複した。同一発話内の言語切替、Windows、物理マイク・共有音声での動作はこの試験の対象外。

### 6.3 配布（CD）

CI 合格と実機確認を満たした ZIP を承認後に配布する。版、元コミット、ZIP の SHA-256、実機試験結果を対応付け、直前の配布物を保管する。ログと試験記録には実会議・顧客情報や認証情報を含めない。CI サービス、配布先、配布担当者はリモート運用開始時に決める。

配布を自動化する場合は、既定ブランチに取り込まれたコミットから生成し、実機で確認した ZIP のハッシュを照合する。配布用の資格情報は承認後の配布処理に限って渡す。

---

## 7. Codex 向け実装・保守ガイドライン（厳守事項）

1. **動的インポートの維持**: `@huggingface/transformers` は必ず各エンジンの `load()` 内で `await import("@huggingface/transformers")` とすること（トップレベル import にすると Node 18 環境の Vitest で `sharp` 依存エラーが起き、サイドパネル初期起動も遅くなる）。
2. **排他メモリ解放の徹底**: ASR と LLM を同時に生存させない。モデル設定変更・録音停止・エラー発生時は `WorkerModelClient.forceKill()` による `worker.terminate()` を維持すること。
3. **Sansan API 仕様の厳守**:
   - `startTime` / `endTime` の秒は必ず `:00`（`roundToMinuteIso` を使用）。
   - `externalAttendees` は `companyName` / `lastName` / `firstName` のいずれか必須。
   - コンタクト区分 `type` は `OnlineMeeting`（デフォルト）と `Meeting` の 2 択を維持。
   - 送信前ダイアログをスキップする自動無確認送信は実装しないこと（誤登録・ハルシネーション防止）。
4. **UI 変更時のルール**: 新規 UI 部品は `src/components/ui/` の shadcn/ui コンポーネントと `globals.css` のセマンティック変数（`bg-primary`, `text-muted-foreground` 等）のみを使用し、ハードコード色やサイドパネル幅（360px）で横スクロールが発生するレイアウトを避けること。
