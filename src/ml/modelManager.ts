import type { ActiveModelState, AppSettings, GlossaryEntry } from "../types";
import { selectRelevantGlossaryEntries } from "../glossary/glossary";
import { CohereNanoOnnxEngine, type AsrEngineLike } from "./asrEngine";
import { Lfm3SummarizerEngine, type SummarizerEngineLike } from "./summarizerEngine";

export interface ModelManagerCallbacks {
  onStateChange?: (state: ActiveModelState, detail?: string, percent?: number) => void;
}

/**
 * Enforces an exclusive GPU memory lifecycle:
 * Cohere Transcribe 2 Nano (ASR) and LFM3-1.7B (LLM) are NEVER loaded simultaneously.
 */
export class ExclusiveModelManager {
  private readonly asr: AsrEngineLike;
  private readonly llm: SummarizerEngineLike;
  private state: ActiveModelState = "idle";
  private callbacks: ModelManagerCallbacks;

  constructor(
    callbacks: ModelManagerCallbacks = {},
    asrEngine: AsrEngineLike = new CohereNanoOnnxEngine(),
    llmEngine: SummarizerEngineLike = new Lfm3SummarizerEngine()
  ) {
    this.callbacks = callbacks;
    this.asr = asrEngine;
    this.llm = llmEngine;
  }

  get currentState(): ActiveModelState {
    return this.state;
  }

  get asrLoaded(): boolean {
    return this.asr.isLoaded;
  }

  get llmLoaded(): boolean {
    return this.llm.isLoaded;
  }

  private setState(state: ActiveModelState, detail?: string, percent?: number): void {
    this.state = state;
    this.callbacks.onStateChange?.(state, detail, percent);
  }

  async ensureAsrReady(settings: AppSettings): Promise<void> {
    if (this.llm.isLoaded) {
      await this.llm.dispose();
    }
    if (this.asr.isLoaded) {
      this.setState("asr-ready", `Nano 待機中 (${this.asr.activeProvider})`);
      return;
    }

    this.setState("loading-asr", "Cohere Transcribe 2 Nano を準備中...", 0);
    try {
      await this.asr.load({
        baseUrl: settings.asrModelBaseUrl,
        preferWebGpu: settings.preferWebGpu,
        onProgress: (status, p) => {
          this.setState("loading-asr", status, p?.percent);
        }
      });
      this.setState("asr-ready", `Nano ロード済 (${this.asr.activeProvider})`, 100);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setState("error", `ASR ロード失敗: ${msg}`);
      throw err;
    }
  }

  async transcribeChunk(samples16k: Float32Array, settings: AppSettings): Promise<string> {
    if (!this.asr.isLoaded) {
      await this.ensureAsrReady(settings);
    }
    return this.asr.transcribe(samples16k, {
      language: settings.language,
      mode: settings.transcriptMode
    });
  }

  async releaseAsr(): Promise<void> {
    if (this.asr.isLoaded) {
      await this.asr.dispose();
    }
    if (!this.llm.isLoaded) {
      this.setState("idle", "モデル解放済");
    }
  }

  async summarizeExclusive(params: {
    transcript: string;
    glossary: GlossaryEntry[];
    settings: AppSettings;
    meetingTitle?: string;
    onToken?: (tok: string) => void;
  }): Promise<string> {
    // 1. Always release ASR before loading LFM3 to avoid GPU OOM
    if (this.asr.isLoaded) {
      await this.asr.dispose();
    }

    const relevantGlossary = selectRelevantGlossaryEntries(
      params.transcript,
      params.glossary,
      params.settings.maxGlossaryTermsInPrompt
    );

    this.setState("loading-llm", "LFM3-1.7B をロード中...", 0);
    try {
      await this.llm.load({
        modelId: params.settings.llmModelId,
        preferWebGpu: params.settings.preferWebGpu,
        onProgress: (status, percent) => {
          this.setState("loading-llm", status, percent);
        }
      });

      this.setState("llm-ready", `LFM3-1.7B で要約・用語補正中 (辞書 ${relevantGlossary.length}語)...`);
      const summary = await this.llm.summarize({
        transcript: params.transcript,
        glossary: relevantGlossary,
        meetingTitle: params.meetingTitle,
        onToken: params.onToken
      });

      return summary;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setState("error", `要約エラー: ${msg}`);
      throw err;
    } finally {
      // 2. Always dispose LFM3 right after summarization to keep browser RAM light
      await this.llm.dispose();
      if (this.state !== "error") {
        this.setState("idle", "要約完了・GPUメモリ解放済");
      }
    }
  }

  async disposeAll(): Promise<void> {
    await this.asr.dispose();
    await this.llm.dispose();
    this.setState("idle", "待機中");
  }
}
