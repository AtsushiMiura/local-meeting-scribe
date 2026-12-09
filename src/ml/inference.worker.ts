import type { ActiveModelState, AppSettings, AsrBackendType, GlossaryEntry } from "../types";
import { selectRelevantGlossaryEntries } from "../glossary/glossary";
import { CohereNanoOnnxEngine, type AsrEngineLike } from "./asrEngine";
import { TransformersAsrEngine } from "./transformersAsrEngine";
import { Lfm3SummarizerEngine } from "./summarizerEngine";

export type WorkerRequest =
  | { id: number; type: "load-asr"; settings: AppSettings; ortWasmPath: string }
  | { id: number; type: "transcribe"; samples: Float32Array; settings: AppSettings }
  | {
      id: number;
      type: "summarize";
      transcript: string;
      glossary: GlossaryEntry[];
      settings: AppSettings;
      ortWasmPath: string;
      meetingTitle?: string;
    }
  | { id: number; type: "dispose" };

export type WorkerResponse =
  | { type: "status"; state: ActiveModelState; detail?: string; percent?: number }
  | { type: "token"; id: number; token: string }
  | { type: "result"; id: number; value?: string }
  | { type: "error"; id: number; message: string };

let asr: AsrEngineLike | null = null;
let activeAsrBackend: AsrBackendType | null = null;
const llm = new Lfm3SummarizerEngine();

function post(msg: WorkerResponse): void {
  self.postMessage(msg);
}

async function getOrCreateAsrEngine(backend: AsrBackendType): Promise<AsrEngineLike> {
  if (asr && activeAsrBackend === backend) {
    return asr;
  }
  if (asr) {
    await asr.dispose();
    asr = null;
  }
  asr = backend === "transformers-asr" ? new TransformersAsrEngine() : new CohereNanoOnnxEngine();
  activeAsrBackend = backend;
  return asr;
}

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    if (req.type === "load-asr") {
      if (llm.isLoaded) await llm.dispose();
      const backend = req.settings.asrBackend ?? "cohere-onnx";
      const engine = await getOrCreateAsrEngine(backend);
      const label = backend === "transformers-asr" ? "Transformers.js ASR" : "Cohere Nano";
      post({ type: "status", state: "loading-asr", detail: `${label} を準備中...`, percent: 0 });
      await engine.load({
        baseUrl: req.settings.asrModelBaseUrl,
        preferWebGpu: req.settings.preferWebGpu,
        ortWasmPath: req.ortWasmPath,
        onProgress: (detail, p) => {
          post({ type: "status", state: "loading-asr", detail, percent: p?.percent });
        }
      });
      post({
        type: "status",
        state: "asr-ready",
        detail: `${label} ロード済 (${engine.activeProvider})`,
        percent: 100
      });
      post({ type: "result", id: req.id });
      return;
    }

    if (req.type === "transcribe") {
      if (!asr || !asr.isLoaded) {
        throw new Error("ASR モデルがロードされていません。");
      }
      const text = await asr.transcribe(req.samples, {
        language: req.settings.language,
        mode: req.settings.transcriptMode
      });
      post({ type: "result", id: req.id, value: text });
      return;
    }

    if (req.type === "summarize") {
      if (asr?.isLoaded) await asr.dispose();
      const relevant = selectRelevantGlossaryEntries(
        req.transcript,
        req.glossary,
        req.settings.maxGlossaryTermsInPrompt
      );
      const shortLlm = req.settings.llmModelId.split("/").pop() ?? req.settings.llmModelId;
      post({ type: "status", state: "loading-llm", detail: `${shortLlm} をロード中...`, percent: 0 });
      await llm.load({
        modelId: req.settings.llmModelId,
        dtype: req.settings.llmDtype ?? "q4f16",
        preferWebGpu: req.settings.preferWebGpu,
        ortWasmPath: req.ortWasmPath,
        onProgress: (detail, percent) => {
          post({ type: "status", state: "loading-llm", detail, percent });
        }
      });
      const tplLabel = req.settings.summaryTemplate === "sansan-sales" ? "Sansan商談形式" : "標準議事録";
      post({
        type: "status",
        state: "llm-ready",
        detail: `${shortLlm} で要約中 (${tplLabel} / 辞書 ${relevant.length}語)...`
      });
      const summary = await llm.summarize({
        transcript: req.transcript,
        glossary: relevant,
        meetingTitle: req.meetingTitle,
        template: req.settings.summaryTemplate ?? "standard",
        onToken: (token) => post({ type: "token", id: req.id, token })
      });
      await llm.dispose();
      post({ type: "result", id: req.id, value: summary });
      return;
    }

    if (req.type === "dispose") {
      if (asr) {
        await asr.dispose();
        asr = null;
        activeAsrBackend = null;
      }
      await llm.dispose();
      post({ type: "status", state: "idle", detail: "モデル解放済" });
      post({ type: "result", id: req.id });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    post({ type: "status", state: "error", detail: message });
    post({ type: "error", id: req.id, message });
  }
};
