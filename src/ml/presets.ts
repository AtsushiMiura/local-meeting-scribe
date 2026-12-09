import type { AsrBackendType } from "../types";

export interface AsrPreset {
  id: string;
  label: string;
  backend: AsrBackendType;
  modelRef: string;
  license: string;
  approxSize: string;
}

export interface LlmPreset {
  id: string;
  label: string;
  modelId: string;
  dtype: "q4f16" | "q4" | "fp16";
  license: string;
  approxSize: string;
}

/**
 * Curated ASR presets. Adding a new ONNX / Transformers.js ASR model
 * only requires appending an entry here (no UI or worker rewiring).
 */
export const ASR_PRESETS: AsrPreset[] = [
  {
    id: "cohere-nano-q4",
    label: "Cohere Transcribe 2 Nano (4-bit ONNX・推奨)",
    backend: "cohere-onnx",
    modelRef: "https://huggingface.co/rjwittams/cohere-transcribe-2-nano-onnx-q4/resolve/main",
    license: "Apache 2.0",
    approxSize: "約 286 MB"
  },
  {
    id: "whisper-small-onnx",
    label: "Whisper Small (Transformers.js 汎用フォールバック)",
    backend: "transformers-asr",
    modelRef: "onnx-community/whisper-small",
    license: "MIT",
    approxSize: "約 250 MB"
  }
];

/**
 * Curated LLM presets for post-ASR terminology correction & summarization.
 * Includes an Apache 2.0 alternative in case company revenue exceeds LFM3's $10M cap.
 */
export const LLM_PRESETS: LlmPreset[] = [
  {
    id: "lfm3-1.7b",
    label: "LFM3-1.7B (q4f16 / 256K文脈・推奨)",
    modelId: "onnx-community/LFM3-1.7B-ONNX",
    dtype: "q4f16",
    license: "LFM Open License v1.0 (<$10M無償)",
    approxSize: "約 1.1 GB"
  },
  {
    id: "qwen3-1.7b",
    label: "Qwen3-1.7B (q4f16 / Apache 2.0 代替)",
    modelId: "onnx-community/Qwen3-1.7B-ONNX",
    dtype: "q4f16",
    license: "Apache 2.0 (売上制限なし)",
    approxSize: "約 1.1 GB"
  }
];
