import type { MeetingSession, TranscriptChunk } from "../types";
import { BoundedAsyncQueue } from "./chunkQueue";
import type { AudioChunkEvent } from "./chunker";

interface TranscriptCallbacks {
  transcribe(samples: Float32Array): Promise<string>;
  correct(text: string): string;
  save(chunk: TranscriptChunk, session: MeetingSession): Promise<void>;
  onUpdate(session: MeetingSession, chunks: TranscriptChunk[]): void;
  onError(error: unknown): void;
  onDrop(): void;
}

/** One queue and chunk index per recording, including the final drain after stop. */
export class RecordingTranscript {
  readonly queue: BoundedAsyncQueue<AudioChunkEvent>;
  chunks: TranscriptChunk[] = [];
  private cancelled = false;

  constructor(public session: MeetingSession, callbacks: TranscriptCallbacks) {
    this.queue = new BoundedAsyncQueue({
      maxPending: 5,
      onDrop: callbacks.onDrop,
      handler: async (audio) => {
        try {
          const rawText = await callbacks.transcribe(audio.samples);
          if (this.cancelled || !rawText.trim()) return;
          const index = this.chunks.length;
          const chunk: TranscriptChunk = {
            id: `${this.session.id}-${index}`,
            sessionId: this.session.id,
            index,
            startSec: audio.startSec,
            endSec: audio.endSec,
            rawText,
            correctedText: callbacks.correct(rawText),
            createdAt: Date.now()
          };
          const updated = {
            ...this.session,
            durationSec: Math.max(this.session.durationSec, audio.endSec),
            updatedAt: chunk.createdAt
          };
          await callbacks.save(chunk, updated);
          this.session = updated;
          this.chunks = [...this.chunks, chunk];
          if (!this.cancelled) callbacks.onUpdate(updated, this.chunks);
        } catch (error) {
          if (!this.cancelled) callbacks.onError(error);
        }
      }
    });
  }

  get isCancelled(): boolean {
    return this.cancelled;
  }

  cancel(): void {
    this.cancelled = true;
    this.queue.clear();
  }
}
