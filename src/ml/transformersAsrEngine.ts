import type { AsrEngineLike, AsrLoadOptions, AsrTranscribeOptions } from "./asrEngine";
import { detectWebGpuCapabilities } from "./cache";

type AsrPipeline = {
  (audio: Float32Array, options?: Record<string, unknown>): Promise<{ text?: string }>;
  dispose?: () => Promise<void>;
};

/**
 * Generic Transformers.js ASR adapter (Whisper / future ONNX ASR models).
 * Enables zero-rewrite model swapping whenever a new Transformers.js-supported ASR model releases.
 */
export class TransformersAsrEngine implements AsrEngineLike {
  private asrPipe: AsrPipeline | null = null;
  private _activeProvider = "none";

  get isLoaded(): boolean {
    return this.asrPipe !== null;
  }

  get activeProvider(): string {
    return this._activeProvider;
  }

  async load(options: AsrLoadOptions): Promise<void> {
    if (this.asrPipe) return;

    const gpu = options.preferWebGpu
      ? await detectWebGpuCapabilities()
      : { available: false, shaderF16: false };
    const device = gpu.available ? "webgpu" : "wasm";
    this._activeProvider = device;

    options.onProgress?.(`Transformers.js ASR 初期化中 (${device})...`);
    const { env, pipeline } = await import("@huggingface/transformers");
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

    const pipe = await pipeline("automatic-speech-recognition", options.baseUrl, {
      device,
      dtype: device === "webgpu" ? "fp16" : "q8",
      progress_callback: (info: { file?: string; progress?: number; status?: string }) => {
        if (info.progress !== undefined) {
          options.onProgress?.(`ASR DL: ${info.file ?? ""} (${Math.round(info.progress)}%)`, {
            file: info.file ?? "model",
            loaded: Math.round(info.progress),
            total: 100,
            percent: Math.round(info.progress)
          });
        }
      }
    });

    this.asrPipe = pipe as unknown as AsrPipeline;
    options.onProgress?.(`ASR ロード完了 (${device})`);
  }

  async transcribe(samples16k: Float32Array, options: AsrTranscribeOptions): Promise<string> {
    if (!this.asrPipe) throw new Error("ASR エンジンがロードされていません。");
    const out = await this.asrPipe(samples16k, {
      language: options.language === "auto" ? undefined : options.language,
      task: "transcribe"
    });
    return (out?.text ?? "").trim();
  }

  async dispose(): Promise<void> {
    if (this.asrPipe) {
      if (typeof this.asrPipe.dispose === "function") {
        await this.asrPipe.dispose();
      }
      this.asrPipe = null;
    }
    this._activeProvider = "none";
  }
}
