import type { GlossaryEntry, SummaryTemplate } from "../types";
import { formatGlossaryForPrompt } from "../glossary/glossary";
import { detectWebGpuCapabilities } from "./cache";

export interface SummarizeOptions {
  transcript: string;
  glossary: GlossaryEntry[];
  meetingTitle?: string;
  template?: SummaryTemplate;
  onToken?: (chunk: string) => void;
}

export interface SummarizerLoadOptions {
  modelId: string;
  dtype?: "q4f16" | "q4" | "fp16";
  preferWebGpu: boolean;
  /** Local MV3 extension URL to dist/ort/ */
  ortWasmPath?: string;
  onProgress?: (status: string, percent?: number) => void;
}

export interface SummarizerEngineLike {
  readonly isLoaded: boolean;
  load(options: SummarizerLoadOptions): Promise<void>;
  summarize(options: SummarizeOptions): Promise<string>;
  dispose(): Promise<void>;
}

const STANDARD_FORMAT_BLOCK = [
  "【出力フォーマット（Markdown）】",
  "## 会議の要約",
  "（3〜5行の箇条書き）",
  "",
  "## 決定事項",
  "- ...",
  "",
  "## アクションアイテム（担当・期限が言及されていれば記載）",
  "- [ ] ...",
  "",
  "## 補正した用語（誤認識を直したものがあれば）",
  "- 誤認識 → 正表記（該当なしの場合は省略可）"
].join("\n");

const SANSAN_SALES_FORMAT_BLOCK = [
  "【出力フォーマット（Sansan 商談コンタクト登録用メモ）】",
  "※そのまま Sansan のコンタクトメモ欄へ登録するため、見出しは【】を使い、簡潔かつ読みやすいプレーンテキスト寄り Markdown で出力してください。",
  "",
  "【商談サマリ】",
  "（3行以内で今回の目的と結論）",
  "",
  "【顧客の課題・ニーズ】",
  "- （発言から読み取れた課題・要望）",
  "",
  "【提案内容・顧客の反応】",
  "- （自社から提示した内容と、先方の温度感・懸念点）",
  "",
  "【決定事項】",
  "- （合意したこと。なければ「なし」）",
  "",
  "【ネクストアクション】",
  "- [ ] （担当：自社／先方｜内容｜期限）",
  "",
  "【補足・検討条件（予算・導入時期・決裁者など言及があれば）】",
  "- （言及がなければ省略）"
].join("\n");

export function buildSummaryMessages(
  transcript: string,
  glossary: GlossaryEntry[],
  meetingTitle?: string,
  template: SummaryTemplate = "standard"
): Array<{ role: "system" | "user"; content: string }> {
  const glossaryBlock = formatGlossaryForPrompt(glossary);
  const roleLine =
    template === "sansan-sales"
      ? "あなたは法人営業の商談記録（Sansan コンタクト）作成アシスタントです。"
      : "あなたは医療・ビジネス・社内会議に対応する専門議事録アシスタントです。";

  const formatBlock =
    template === "sansan-sales" ? SANSAN_SALES_FORMAT_BLOCK : STANDARD_FORMAT_BLOCK;

  const systemPrompt = [
    roleLine,
    "以下の用語辞書を参照し、音声認識の誤変換を適切に補正したうえで、正確で簡潔な日本語の記録を作成してください。",
    "",
    "【厳守ルール】",
    "1. 用語辞書にある語は、文脈や音の類似から「聞き間違い」と推定できる場合のみ正規表記へ揃える（無関係な語を無理に置換しない）。",
    "2. 英語の製品名・サービス名・略語（例: Entra ID, HbA1c, PoC, MRR 等）を勝手にカタカナ化しない。",
    "3. 発言にない事実・数値・決定事項を創作しない。",
    "",
    "【参照用 用語辞書（医療・ビジネス・社内用語・製品名）】",
    glossaryBlock,
    "",
    formatBlock
  ].join("\n");

  const userPrompt = [
    meetingTitle ? `会議・商談タイトル: ${meetingTitle}` : "",
    "以下の文字起こしを処理してください。",
    "",
    transcript
  ]
    .filter(Boolean)
    .join("\n");

  return [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt }
  ];
}

/** @deprecated Use buildSummaryMessages */
export const buildMedicalSummaryMessages = buildSummaryMessages;

type TextGenPipeline = {
  (
    messages: Array<{ role: string; content: string }>,
    options: Record<string, unknown>
  ): Promise<Array<{ generated_text: Array<{ role: string; content: string }> | string }>>;
  tokenizer: unknown;
  dispose?: () => Promise<void>;
};

export class Lfm3SummarizerEngine implements SummarizerEngineLike {
  private generator: TextGenPipeline | null = null;
  private TextStreamerCtor: (new (tokenizer: never, opts: Record<string, unknown>) => unknown) | null = null;
  private loadedModelKey = "";

  get isLoaded(): boolean {
    return this.generator !== null;
  }

  async load(options: SummarizerLoadOptions): Promise<void> {
    const dtype = options.dtype ?? "q4f16";
    const modelKey = `${options.modelId}::${dtype}`;
    if (this.generator && this.loadedModelKey === modelKey) return;
    if (this.generator) {
      await this.dispose();
    }

    const gpu = options.preferWebGpu
      ? await detectWebGpuCapabilities()
      : { available: false, shaderF16: false };

    if (!gpu.available) {
      throw new Error(
        "WebGPU が利用できない環境です。ローカル LLM 要約は WebGPU 対応 Chrome（Mac/Windows）で実行してください。"
      );
    }

    const shortName = options.modelId.split("/").pop() ?? options.modelId;
    options.onProgress?.(`${shortName} ランタイムを初期化中...`, 0);
    const { env, pipeline, TextStreamer } = await import("@huggingface/transformers");

    // MV3 Chrome Extension Best Practices
    env.allowLocalModels = false;
    env.useBrowserCache = true;
    const wasmEnv = (
      env as unknown as {
        backends?: { onnx?: { wasm?: { wasmPaths?: string; numThreads?: number } } };
      }
    ).backends?.onnx?.wasm;
    if (wasmEnv) {
      if (options.ortWasmPath) wasmEnv.wasmPaths = options.ortWasmPath + "transformers/";
      wasmEnv.numThreads = 1;
    }

    this.TextStreamerCtor = TextStreamer as unknown as new (
      tokenizer: never,
      opts: Record<string, unknown>
    ) => unknown;

    options.onProgress?.(`${shortName} をロード中 (WebGPU ${dtype})...`, 5);

    const pipe = await pipeline("text-generation", options.modelId, {
      dtype,
      device: "webgpu",
      progress_callback: (info: { status?: string; file?: string; progress?: number }) => {
        if (info.progress !== undefined) {
          options.onProgress?.(
            `${shortName} ダウンロード中: ${info.file ?? ""} (${Math.round(info.progress)}%)`,
            Math.round(info.progress)
          );
        } else if (info.status) {
          options.onProgress?.(`${shortName}: ${info.status}`);
        }
      }
    });

    this.generator = pipe as unknown as TextGenPipeline;
    this.loadedModelKey = modelKey;
    options.onProgress?.(`${shortName} ロード完了`, 100);
  }

  async summarize(options: SummarizeOptions): Promise<string> {
    if (!this.generator) {
      throw new Error("要約モデルがロードされていません。");
    }

    const messages = buildSummaryMessages(
      options.transcript,
      options.glossary,
      options.meetingTitle,
      options.template ?? "standard"
    );

    let streamed = "";
    const streamer =
      options.onToken && this.TextStreamerCtor
        ? new this.TextStreamerCtor(this.generator.tokenizer as never, {
            skip_prompt: true,
            skip_special_tokens: true,
            callback_function: (text: string) => {
              streamed += text;
              options.onToken?.(text);
            }
          })
        : undefined;

    const output = await this.generator(messages, {
      tokenizer_encode_kwargs: { enable_thinking: false },
      max_new_tokens: 1024,
      temperature: 0.1,
      top_k: 50,
      repetition_penalty: 1.1,
      do_sample: false,
      ...(streamer ? { streamer } : {})
    });

    if (streamed.trim().length > 0) {
      return streamed.trim();
    }

    const gen = output[0]?.generated_text;
    if (Array.isArray(gen)) {
      const last = gen[gen.length - 1];
      return (last?.content ?? "").trim();
    }
    return typeof gen === "string" ? gen.trim() : "";
  }

  async dispose(): Promise<void> {
    if (this.generator) {
      if (typeof this.generator.dispose === "function") {
        await this.generator.dispose();
      }
      this.generator = null;
    }
    this.loadedModelKey = "";
  }
}
