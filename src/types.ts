export type CaptureMode = "mic" | "hybrid" | "system";
export type TranscriptMode = "clean" | "verbatim";
export type SummaryTemplate = "standard" | "sansan-sales";
export type ActiveModelState = "idle" | "loading-asr" | "asr-ready" | "loading-llm" | "llm-ready" | "error";
export type AsrBackendType = "cohere-onnx" | "transformers-asr";

export interface TranscriptChunk {
  id: string;
  sessionId: string;
  index: number;
  startSec: number;
  endSec: number;
  rawText: string;
  correctedText: string;
  createdAt: number;
}

export interface MeetingSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  captureMode: CaptureMode;
  language: string;
  transcriptMode: TranscriptMode;
  summaryMarkdown: string;
  status: "recording" | "transcribed" | "summarized";
  durationSec: number;
}

export interface ReplacementRule {
  id: string;
  pattern: string;
  replacement: string;
  isRegex?: boolean;
  note?: string;
}

export interface GlossaryEntry {
  id: string;
  term: string;
  reading?: string;
  aliases: string[];
  category?: string;
  note?: string;
}

export interface AppSettings {
  asrBackend: AsrBackendType;
  asrModelBaseUrl: string;
  llmModelId: string;
  llmDtype: "q4f16" | "q4" | "fp16";
  language: string;
  transcriptMode: TranscriptMode;
  summaryTemplate: SummaryTemplate;
  captureMode: CaptureMode;
  preferWebGpu: boolean;
  autoSummarizeOnStop: boolean;
  maxGlossaryTermsInPrompt: number;
  chunkTargetSec: number;
  /** Automatically purge IndexedDB sessions older than N days (0 = disabled) */
  historyRetentionDays: number;
  /** Per-chunk ASR inference timeout in seconds */
  asrTimeoutSec: number;
  /** LLM summarization timeout in seconds */
  llmTimeoutSec: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  asrBackend: "cohere-onnx",
  asrModelBaseUrl: "https://huggingface.co/rjwittams/cohere-transcribe-2-nano-onnx-q4/resolve/main",
  llmModelId: "onnx-community/LFM3-1.7B-ONNX",
  llmDtype: "q4f16",
  language: "ja",
  transcriptMode: "clean",
  summaryTemplate: "standard",
  captureMode: "hybrid",
  preferWebGpu: true,
  autoSummarizeOnStop: true,
  maxGlossaryTermsInPrompt: 45,
  chunkTargetSec: 20,
  historyRetentionDays: 7,
  asrTimeoutSec: 45,
  llmTimeoutSec: 180
};
