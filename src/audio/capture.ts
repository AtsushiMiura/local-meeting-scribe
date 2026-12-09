import type { CaptureMode } from "../types";
import { AudioChunkEvent, computeRms, resampleTo16k, VadAudioChunker } from "./chunker";

export interface CaptureCallbacks {
  onLevel: (rms: number) => void;
  onChunk: (chunk: AudioChunkEvent) => void;
  onSystemStreamEnded?: () => void;
  onTrackWarning?: (message: string) => void;
}

export class MeetingAudioCapture {
  private audioCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private displayStream: MediaStream | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private fallbackProcessor: ScriptProcessorNode | null = null;
  private deviceChangeHandler: (() => void) | null = null;
  private chunker: VadAudioChunker;
  private active = false;
  private controller: AbortController | null = null;

  constructor(targetChunkSec = 20) {
    this.chunker = new VadAudioChunker({ targetChunkSec });
  }

  async start(
    mode: CaptureMode,
    callbacks: CaptureCallbacks,
    prepare?: () => Promise<void>
  ): Promise<void> {
    if (this.controller) return;
    const controller = new AbortController();
    this.controller = controller;
    try {
      await this.startCapture(mode, callbacks, controller.signal, prepare);
    } catch (error) {
      if (this.controller === controller) this.stopSync();
      throw error;
    }
  }

  private async startCapture(
    mode: CaptureMode,
    callbacks: CaptureCallbacks,
    signal: AbortSignal,
    prepare?: () => Promise<void>
  ): Promise<void> {
    // A permission picker may resolve after the user has already cancelled startup.
    function claimStream(stream: MediaStream): MediaStream {
      if (signal.aborted) {
        for (const track of stream.getTracks()) track.stop();
        signal.throwIfAborted();
      }
      return stream;
    }
    this.chunker.reset();

    const streamsToMix: MediaStream[] = [];

    if (mode === "system" || mode === "hybrid") {
      this.displayStream = claimStream(await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        } as MediaTrackConstraints
      }));

      // Immediately stop the video track; we only need system audio
      for (const vTrack of this.displayStream.getVideoTracks()) {
        vTrack.stop();
        this.displayStream.removeTrack(vTrack);
      }

      const audioTracks = this.displayStream.getAudioTracks();
      if (audioTracks.length === 0) {
        throw new Error(
          "システム音声トラックが取得できませんでした。画面共有ダイアログで「システムオーディオも共有」にチェックを入れてください。"
        );
      }

      audioTracks[0].addEventListener("ended", () => {
        callbacks.onSystemStreamEnded?.();
      });
      audioTracks[0].onmute = () =>
        callbacks.onTrackWarning?.("システム音声の共有が一時中断されました。");

      streamsToMix.push(this.displayStream);
    }

    if (mode === "mic" || mode === "hybrid") {
      this.micStream = claimStream(await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1
        },
        video: false
      }));

      const micTrack = this.micStream.getAudioTracks()[0];
      if (micTrack) {
        micTrack.onmute = () =>
          callbacks.onTrackWarning?.("マイク入力がミュートまたは中断されました。");
        micTrack.onended = () =>
          callbacks.onTrackWarning?.("マイクデバイスが切断されました。録音を確認してください。");
      }
      streamsToMix.push(this.micStream);
    }

    await prepare?.();
    signal.throwIfAborted();

    if (navigator.mediaDevices?.addEventListener) {
      this.deviceChangeHandler = () => {
        callbacks.onTrackWarning?.("オーディオデバイスの変更を検知しました（Bluetooth 切替等）。");
      };
      navigator.mediaDevices.addEventListener("devicechange", this.deviceChangeHandler);
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.audioCtx = new AudioCtx();
    if (this.audioCtx.state === "suspended") {
      await this.audioCtx.resume();
      signal.throwIfAborted();
    }

    const mixBus = this.audioCtx.createGain();
    mixBus.gain.value = streamsToMix.length > 1 ? 0.85 : 1.0;

    for (const stream of streamsToMix) {
      const src = this.audioCtx.createMediaStreamSource(stream);
      src.connect(mixBus);
    }

    const srcRate = this.audioCtx.sampleRate;
    const handlePcmFrame = (pcm: Float32Array) => {
      if (!this.active) return;
      const resampled = resampleTo16k(pcm, srcRate);
      callbacks.onLevel(computeRms(resampled));
      const emitted = this.chunker.push(resampled);
      if (emitted) {
        callbacks.onChunk(emitted);
      }
    };

    const silentGain = this.audioCtx.createGain();
    silentGain.gain.value = 0;

    // Prefer AudioWorkletProcessor (MV3 best practice: load via extension URL, not blob:)
    const workletUrl =
      typeof chrome !== "undefined" && chrome.runtime?.getURL
        ? chrome.runtime.getURL("pcm-worklet.js")
        : "./pcm-worklet.js";

    if (this.audioCtx.audioWorklet) {
      try {
        await this.audioCtx.audioWorklet.addModule(workletUrl);
        signal.throwIfAborted();
        this.workletNode = new AudioWorkletNode(this.audioCtx, "pcm-capture-processor", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1
        });
        this.workletNode.port.onmessage = (ev: MessageEvent<Float32Array>) => {
          if (ev.data instanceof Float32Array) {
            handlePcmFrame(ev.data);
          }
        };
        mixBus.connect(this.workletNode);
        this.workletNode.connect(silentGain);
        silentGain.connect(this.audioCtx.destination);
        this.active = true;
        return;
      } catch (err) {
        signal.throwIfAborted();
        console.warn("AudioWorklet unavailable, falling back to ScriptProcessorNode:", err);
      }
    }

    // Safe fallback if AudioWorklet fails to initialize
    this.fallbackProcessor = this.audioCtx.createScriptProcessor(4096, 1, 1);
    this.fallbackProcessor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);
      handlePcmFrame(copy);
    };
    mixBus.connect(this.fallbackProcessor);
    this.fallbackProcessor.connect(silentGain);
    silentGain.connect(this.audioCtx.destination);
    this.active = true;
  }

  stop(): AudioChunkEvent | null {
    const tail = this.chunker.flush(false);
    this.stopSync();
    return tail;
  }

  private stopSync(): void {
    this.controller?.abort();
    this.controller = null;
    this.active = false;
    if (this.deviceChangeHandler && navigator.mediaDevices?.removeEventListener) {
      navigator.mediaDevices.removeEventListener("devicechange", this.deviceChangeHandler);
      this.deviceChangeHandler = null;
    }
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.fallbackProcessor) {
      this.fallbackProcessor.disconnect();
      this.fallbackProcessor.onaudioprocess = null;
      this.fallbackProcessor = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    for (const stream of [this.micStream, this.displayStream]) {
      if (stream) {
        for (const t of stream.getTracks()) t.stop();
      }
    }
    this.micStream = null;
    this.displayStream = null;
  }
}
