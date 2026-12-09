import type { ActiveModelState, AppSettings, GlossaryEntry } from "../types";
import type { WorkerRequest, WorkerResponse } from "./inference.worker";

export interface WorkerClientCallbacks {
  onStateChange?: (state: ActiveModelState, detail?: string, percent?: number) => void;
}

export interface WorkerLike {
  onmessage: ((ev: MessageEvent<WorkerResponse>) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
  postMessage(message: WorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

interface PendingCall {
  resolve: (value: string) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  onToken?: (token: string) => void;
}

/**
 * Manages the dedicated inference Web Worker with hard memory reclamation.
 * Calling `forceReset()` / switching from ASR to LLM terminates the Worker,
 * guaranteeing full WASM heap and WebGPU buffer reclamation (onnxruntime#21673).
 */
export class WorkerModelClient {
  private worker: WorkerLike | null = null;
  private workerMode: "none" | "asr" | "llm" = "none";
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private readonly callbacks: WorkerClientCallbacks;
  private readonly workerFactory: () => WorkerLike;

  constructor(
    callbacks: WorkerClientCallbacks = {},
    workerFactory?: () => WorkerLike
  ) {
    this.callbacks = callbacks;
    this.workerFactory =
      workerFactory ??
      (() =>
        new Worker(new URL("./inference.worker.ts", import.meta.url), {
          type: "module"
        }));
  }

  get activeMode(): "none" | "asr" | "llm" {
    return this.workerMode;
  }

  private getOrtWasmPath(): string {
    if (typeof chrome !== "undefined" && chrome.runtime?.getURL) {
      return chrome.runtime.getURL("ort/");
    }
    return "./ort/";
  }

  private ensureWorker(mode: "asr" | "llm"): WorkerLike {
    if (this.worker && this.workerMode === mode) {
      return this.worker;
    }
    // Switching between ASR and LLM always terminates the previous Worker
    // to guarantee 100% WASM heap + WebGPU buffer release.
    if (this.worker) {
      this.terminateWorker("モデル切替のため旧ワーカーを終了しました");
    }

    const w = this.workerFactory();
    w.onmessage = (ev: MessageEvent<WorkerResponse>) => this.handleMessage(ev.data);
    w.onerror = (ev: ErrorEvent) => {
      const msg = ev.message || "推論ワーカーで予期せぬエラーが発生しました";
      this.callbacks.onStateChange?.("error", msg);
      this.terminateWorker(msg);
    };
    this.worker = w;
    this.workerMode = mode;
    return w;
  }

  private handleMessage(msg: WorkerResponse): void {
    if (msg.type === "status") {
      this.callbacks.onStateChange?.(msg.state, msg.detail, msg.percent);
      return;
    }
    if (msg.type === "token") {
      this.pending.get(msg.id)?.onToken?.(msg.token);
      return;
    }
    const call = this.pending.get(msg.id);
    if (!call) return;
    if (call.timer) clearTimeout(call.timer);
    this.pending.delete(msg.id);

    if (msg.type === "result") {
      call.resolve(msg.value ?? "");
    } else if (msg.type === "error") {
      call.reject(new Error(msg.message));
    }
  }

  private sendRequest(
    worker: WorkerLike,
    req: WorkerRequest,
    timeoutMs: number,
    transfer?: Transferable[],
    onToken?: (token: string) => void
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(req.id);
              this.terminateWorker(`推論がタイムアウト (${Math.round(timeoutMs / 1000)}秒) したため強制停止しました`);
              reject(new Error(`推論タイムアウト (${Math.round(timeoutMs / 1000)}秒)`));
            }, timeoutMs)
          : null;

      this.pending.set(req.id, { resolve, reject, timer, onToken });
      worker.postMessage(req, transfer);
    });
  }

  async ensureAsrReady(settings: AppSettings): Promise<void> {
    const worker = this.ensureWorker("asr");
    const id = this.nextId++;
    await this.sendRequest(
      worker,
      { id, type: "load-asr", settings, ortWasmPath: this.getOrtWasmPath() },
      0
    );
  }

  async transcribeChunk(samples16k: Float32Array, settings: AppSettings): Promise<string> {
    const worker = this.ensureWorker("asr");
    const id = this.nextId++;
    // Transfer a copy so caller buffer isn't detached unexpectedly
    const copy = new Float32Array(samples16k);
    return this.sendRequest(
      worker,
      { id, type: "transcribe", samples: copy, settings },
      settings.asrTimeoutSec * 1000,
      [copy.buffer]
    );
  }

  async summarizeExclusive(params: {
    transcript: string;
    glossary: GlossaryEntry[];
    settings: AppSettings;
    meetingTitle?: string;
    onToken?: (tok: string) => void;
  }): Promise<string> {
    // 1. Terminate ASR worker completely before spawning LLM worker
    const worker = this.ensureWorker("llm");
    const id = this.nextId++;
    try {
      const summary = await this.sendRequest(
        worker,
        {
          id,
          type: "summarize",
          transcript: params.transcript,
          glossary: params.glossary,
          settings: params.settings,
          ortWasmPath: this.getOrtWasmPath(),
          meetingTitle: params.meetingTitle
        },
        params.settings.llmTimeoutSec * 1000,
        undefined,
        params.onToken
      );
      return summary;
    } finally {
      // 2. Always terminate LLM worker immediately after summary to free ~1.2GB GPU/WASM RAM
      this.terminateWorker("要約完了・GPU/WASM メモリ完全解放済", false);
    }
  }

  /**
   * Emergency kill switch / explicit memory reclamation.
   * Immediately kills the active inference Worker and rejects any in-flight call.
   */
  forceKill(reason = "強制停止し、モデルメモリを解放しました"): void {
    this.terminateWorker(reason, true);
  }

  private terminateWorker(reason: string, isErrorOrKill = false): void {
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
      this.worker = null;
    }
    this.workerMode = "none";

    for (const [, call] of this.pending) {
      if (call.timer) clearTimeout(call.timer);
      call.reject(new Error(reason));
    }
    this.pending.clear();

    this.callbacks.onStateChange?.("idle", isErrorOrKill ? reason : reason, 0);
  }
}
