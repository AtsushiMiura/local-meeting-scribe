/**
 * Bounded FIFO async queue with backpressure protection.
 * Prevents unbounded Float32Array accumulation in RAM if ASR inference falls behind live audio.
 */
export class BoundedAsyncQueue<T> {
  private readonly maxPending: number;
  private readonly handler: (item: T) => Promise<void>;
  private readonly onDrop?: (dropped: T) => void;

  private pending: T[] = [];
  private running = false;
  private idleResolvers: Array<() => void> = [];

  constructor(options: {
    maxPending: number;
    handler: (item: T) => Promise<void>;
    onDrop?: (dropped: T) => void;
  }) {
    this.maxPending = Math.max(1, options.maxPending);
    this.handler = options.handler;
    this.onDrop = options.onDrop;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  enqueue(item: T): void {
    if (this.pending.length >= this.maxPending) {
      const dropped = this.pending.shift();
      if (dropped !== undefined) {
        this.onDrop?.(dropped);
      }
    }
    this.pending.push(item);
    if (!this.running) {
      this.drain().catch(() => {});
    }
  }

  clear(): void {
    this.pending = [];
  }

  waitUntilIdle(): Promise<void> {
    if (!this.running && this.pending.length === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.idleResolvers.push(resolve);
    });
  }

  private async drain(): Promise<void> {
    this.running = true;
    try {
      while (this.pending.length > 0) {
        const next = this.pending.shift()!;
        try {
          await this.handler(next);
        } catch {
          // Handler is responsible for reporting errors; keep draining remaining items
        }
      }
    } finally {
      this.running = false;
      const resolvers = this.idleResolvers.splice(0, this.idleResolvers.length);
      for (const r of resolvers) r();
    }
  }
}
