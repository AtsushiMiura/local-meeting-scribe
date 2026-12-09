import * as ort from "onnxruntime-web/webgpu";
import { computeLogMelSpectrogram } from "../audio/mel";
import type { TranscriptMode } from "../types";
import { detectWebGpuCapabilities, type DownloadProgress, fetchCachedBinary } from "./cache";

export interface AsrLoadOptions {
  baseUrl: string;
  preferWebGpu: boolean;
  /** Local MV3 extension URL to dist/ort/ so ORT never fetches WASM from external CDNs */
  ortWasmPath?: string;
  onProgress?: (status: string, progress?: DownloadProgress) => void;
}

export interface AsrTranscribeOptions {
  language: string;
  mode: TranscriptMode;
  maxNewTokens?: number;
}

interface SimpleTokenizer {
  vocab: Map<number, string>;
  tokenToId: Map<string, number>;
  eosId: number;
}

function parseTokenizerJson(json: Record<string, unknown>): SimpleTokenizer {
  const vocab = new Map<number, string>();
  const tokenToId = new Map<string, number>();

  const model = json.model as { vocab?: Record<string, number> | Array<[string, number]> } | undefined;
  if (model?.vocab) {
    if (Array.isArray(model.vocab)) {
      model.vocab.forEach(([tok], idx) => {
        vocab.set(idx, tok);
        tokenToId.set(tok, idx);
      });
    } else {
      for (const [tok, id] of Object.entries(model.vocab)) {
        vocab.set(id, tok);
        tokenToId.set(tok, id);
      }
    }
  }

  const added = json.added_tokens as Array<{ id: number; content: string }> | undefined;
  if (Array.isArray(added)) {
    for (const item of added) {
      vocab.set(item.id, item.content);
      tokenToId.set(item.content, item.id);
    }
  }

  const eosId =
    tokenToId.get("<|endoftext|>") ??
    tokenToId.get("</s>") ??
    tokenToId.get("<|endoftranscript|>") ??
    2;

  return { vocab, tokenToId, eosId };
}

function decodeTokens(ids: number[], tokenizer: SimpleTokenizer): string {
  const pieces: string[] = [];
  for (const id of ids) {
    const piece = tokenizer.vocab.get(id);
    if (!piece) continue;
    if (piece.startsWith("<|") && piece.endsWith("|>")) continue;
    pieces.push(piece);
  }
  return pieces.join("").replace(/(?:<0x[0-9a-f]{2}>)+/gi, (run) => {
    const bytes = run.match(/[0-9a-f]{2}(?=>)/gi) ?? [];
    return new TextDecoder().decode(Uint8Array.from(bytes, (hex) => parseInt(hex, 16)));
  }).replace(/▁/g, " ").trim();
}

export function buildCoherePromptIds(
  tokenizer: SimpleTokenizer,
  language: string,
  mode: TranscriptMode
): number[] {
  const modeTok = mode === "verbatim" ? "<|verbatim|>" : "<|clean|>";
  const langTok = language === "auto" ? "<|unklang|>" : `<|${language}|>`;
  const promptTokens = [
    "▁",
    "<|startofcontext|>",
    "<|startoftranscript|>",
    "<|pnc|>",
    modeTok,
    langTok
  ];

  const ids: number[] = [];
  for (const tok of promptTokens) {
    const id = tokenizer.tokenToId.get(tok);
    if (id !== undefined) {
      ids.push(id);
    }
  }
  return ids.length > 0 ? ids : [1];
}

function disposeTensorMap(map: Record<string, ort.Tensor>): void {
  for (const tensor of Object.values(map)) {
    try {
      if (typeof tensor.dispose === "function") {
        tensor.dispose();
      }
    } catch {
      // Ignore already-disposed tensors
    }
  }
}

export interface AsrEngineLike {
  readonly isLoaded: boolean;
  readonly activeProvider: string;
  load(options: AsrLoadOptions): Promise<void>;
  transcribe(samples16k: Float32Array, options: AsrTranscribeOptions): Promise<string>;
  dispose(): Promise<void>;
}

/**
 * Cohere Transcribe 2.0 Nano ONNX Runtime Web engine.
 * - Uses local MV3 `ortWasmPath` and `numThreads = 1` (non-COOP safe).
 * - Explicitly disposes intermediate WebGPU tensors to prevent buffer churn.
 */
export class CohereNanoOnnxEngine implements AsrEngineLike {
  private encoderSession: ort.InferenceSession | null = null;
  private decoderSession: ort.InferenceSession | null = null;
  private tokenizer: SimpleTokenizer | null = null;
  private _activeProvider = "none";

  get isLoaded(): boolean {
    return this.encoderSession !== null && this.decoderSession !== null && this.tokenizer !== null;
  }

  get activeProvider(): string {
    return this._activeProvider;
  }

  async load(options: AsrLoadOptions): Promise<void> {
    if (this.isLoaded) return;

    // MV3 Best Practice: point ORT WASM loader strictly to local extension files
    if (options.ortWasmPath) {
      ort.env.wasm.wasmPaths = options.ortWasmPath;
    }
    ort.env.wasm.numThreads = 1;

    const gpu = options.preferWebGpu
      ? await detectWebGpuCapabilities()
      : { available: false, shaderF16: false };
    const useWebGpu = gpu.available;
    const useFp16Encoder = useWebGpu && gpu.shaderF16;
    const executionProviders: ort.InferenceSession.ExecutionProviderConfig[] = useWebGpu
      ? ["webgpu", "wasm"]
      : ["wasm"];

    this._activeProvider = useWebGpu ? (useFp16Encoder ? "webgpu-fp16" : "webgpu") : "wasm";

    const base = options.baseUrl.replace(/\/+$/, "");
    const encFile = useFp16Encoder ? "encoder-fp16.onnx" : "encoder.onnx";
    const encDataFile = `${encFile}.data`;
    const decFile = "decoder.onnx";
    const decDataFile = "decoder.onnx.data";

    options.onProgress?.("Nano トークナイザ取得中...");
    let tokBytes: Uint8Array;
    try {
      tokBytes = await fetchCachedBinary(`${base}/tokenizer.json`, "tokenizer.json", (p) =>
        options.onProgress?.(`tokenizer.json (${p.percent}%)`, p)
      );
    } catch {
      const officialTokUrl =
        "https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano/resolve/main/tokenizer.json";
      tokBytes = await fetchCachedBinary(officialTokUrl, "tokenizer.json", (p) =>
        options.onProgress?.(`tokenizer.json (${p.percent}%)`, p)
      );
    }
    this.tokenizer = parseTokenizerJson(JSON.parse(new TextDecoder().decode(tokBytes)));

    options.onProgress?.(`Nano エンコーダ取得中 (${encFile})...`);
    const [encOnnx, encData] = await Promise.all([
      fetchCachedBinary(`${base}/${encFile}`, encFile, (p) =>
        options.onProgress?.(`${encFile} (${p.percent}%)`, p)
      ),
      fetchCachedBinary(`${base}/${encDataFile}`, encDataFile, (p) =>
        options.onProgress?.(`${encDataFile} (${p.percent}%)`, p)
      )
    ]);

    options.onProgress?.(`Nano デコーダ取得中 (${decFile})...`);
    const [decOnnx, decData] = await Promise.all([
      fetchCachedBinary(`${base}/${decFile}`, decFile, (p) =>
        options.onProgress?.(`${decFile} (${p.percent}%)`, p)
      ),
      fetchCachedBinary(`${base}/${decDataFile}`, decDataFile, (p) =>
        options.onProgress?.(`${decDataFile} (${p.percent}%)`, p)
      )
    ]);

    options.onProgress?.(`ONNX セッション初期化中 (${this._activeProvider})...`);
    this.encoderSession = await ort.InferenceSession.create(encOnnx, {
      executionProviders,
      externalData: [{ path: encDataFile, data: encData }]
    });

    this.decoderSession = await ort.InferenceSession.create(decOnnx, {
      executionProviders,
      externalData: [{ path: decDataFile, data: decData }]
    });

    options.onProgress?.(`Nano ロード完了 (${this._activeProvider})`);
  }

  async transcribe(samples16k: Float32Array, options: AsrTranscribeOptions): Promise<string> {
    if (!this.encoderSession || !this.decoderSession || !this.tokenizer) {
      throw new Error("ASR エンジンがロードされていません。");
    }

    const mel = computeLogMelSpectrogram(samples16k);
    if (mel.numFrames === 0) return "";

    const encFeeds: Record<string, ort.Tensor> = {};
    for (const name of this.encoderSession.inputNames) {
      if (name.includes("length")) {
        encFeeds[name] = new ort.Tensor("int64", BigInt64Array.from([BigInt(mel.numFrames)]), [1]);
      } else {
        encFeeds[name] = new ort.Tensor("float32", mel.data, [1, mel.numFrames, mel.nMels]);
      }
    }

    const encOut = await this.encoderSession.run(encFeeds, ["cross_k", "cross_v"]).finally(() => disposeTensorMap(encFeeds));

    const promptIds = buildCoherePromptIds(this.tokenizer, options.language, options.mode);
    const generated: number[] = [];
    const maxTokens = options.maxNewTokens ?? 256;

    let pastCache: Record<string, ort.Tensor> = {};
    let currentTokens = promptIds;
    let pastLength = 0;

    try {
      for (let step = 0; step < maxTokens; step++) {
        const decFeeds: Record<string, ort.Tensor> = {};
        const stepOwnedInputs: ort.Tensor[] = [];

        for (const name of this.decoderSession.inputNames) {
          if (name === "input_ids" || name.includes("token")) {
            const t = new ort.Tensor(
              "int64",
              BigInt64Array.from(currentTokens.map((tok) => BigInt(tok))),
              [1, currentTokens.length]
            );
            decFeeds[name] = t;
            stepOwnedInputs.push(t);
          } else if (name === "seqlens_k" || name === "total_seq_len") {
            const length = pastLength + currentTokens.length;
            const scalar = name === "total_seq_len";
            const t = new ort.Tensor("int32", Int32Array.of(scalar ? length : length - 1), scalar ? [] : [1]);
            decFeeds[name] = t;
            stepOwnedInputs.push(t);
          } else if (encOut[name]) {
            decFeeds[name] = encOut[name];
          } else if (pastCache[name]) {
            decFeeds[name] = pastCache[name];
          } else if (name.startsWith("past_")) {
            const meta = this.decoderSession.inputMetadata.find((m) => m.name === name);
            if (!meta?.isTensor || typeof meta.shape[1] !== "number" || typeof meta.shape[3] !== "number") {
              throw new Error(`モデルのキャッシュ形状を取得できません: ${name}`);
            }
            const t = new ort.Tensor("float32", new Float32Array(0), [1, meta.shape[1], 0, meta.shape[3]]);
            decFeeds[name] = t;
            stepOwnedInputs.push(t);
          } else if (name.includes("position") || name.includes("step")) {
            const pos = step === 0 ? 0 : promptIds.length + step - 1;
            const t = new ort.Tensor("int64", BigInt64Array.from([BigInt(pos)]), [1]);
            decFeeds[name] = t;
            stepOwnedInputs.push(t);
          }
        }

        const decOut = await this.decoderSession.run(decFeeds).finally(() => {
          for (const t of stepOwnedInputs) t.dispose();
        });
        pastLength += currentTokens.length;

        const logitsName =
          this.decoderSession.outputNames.find((n) => n.includes("logit")) ??
          this.decoderSession.outputNames[0];
        const logits = decOut[logitsName];
        const logitsData = logits.data as Float32Array;
        const vocabSize = logits.dims[logits.dims.length - 1];
        const lastTokenOffset = logitsData.length - vocabSize;

        let bestId = 0;
        let bestVal = -Infinity;
        for (let v = 0; v < vocabSize; v++) {
          const val = logitsData[lastTokenOffset + v];
          if (val > bestVal) {
            bestVal = val;
            bestId = v;
          }
        }

        // Dispose previous KV cache before swapping in nextCache
        disposeTensorMap(pastCache);
        const nextCache: Record<string, ort.Tensor> = {};
        for (const outName of this.decoderSession.outputNames) {
          if (outName.startsWith("present")) {
            const pastName = outName.replace(/^present/, "past");
            nextCache[pastName] = decOut[outName];
          } else {
            decOut[outName].dispose();
          }
        }
        pastCache = nextCache;

        if (bestId === this.tokenizer.eosId) break;
        generated.push(bestId);
        currentTokens = [bestId];
      }
    } finally {
      disposeTensorMap(pastCache);
      disposeTensorMap(encOut);
    }

    return decodeTokens(generated, this.tokenizer);
  }

  async dispose(): Promise<void> {
    if (this.encoderSession) {
      await this.encoderSession.release();
      this.encoderSession = null;
    }
    if (this.decoderSession) {
      await this.decoderSession.release();
      this.decoderSession = null;
    }
    this.tokenizer = null;
    this._activeProvider = "none";
  }
}
