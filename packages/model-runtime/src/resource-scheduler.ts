import { freemem } from "node:os";

export type JobPriority = "interactive" | "normal" | "background";
export interface ScheduleOptions {
  readonly priority?: JobPriority;
  readonly estimatedMemoryBytes: number;
  readonly signal?: AbortSignal;
  readonly prepare?: (signal: AbortSignal) => Promise<void>;
}
export type ScheduleResult<T> =
  | { readonly state: "completed"; readonly value: T }
  | { readonly state: "deferred" };
interface Entry<T> {
  id: string;
  options: ScheduleOptions;
  task: (signal: AbortSignal) => Promise<T>;
  resolve: (result: ScheduleResult<T>) => void;
  reject: (error: unknown) => void;
  controller: AbortController;
  order: number;
}

/** Single-concurrency scheduler with bounded memory, priority ordering, and cancellation. */
export class ResourceScheduler {
  private readonly queue: Entry<unknown>[] = [];
  private readonly running = new Map<string, AbortController>();
  private order = 0;
  private disposed = false;
  constructor(
    private readonly options: {
      maxConcurrency?: number;
      reservedMemoryBytes?: number;
      availableMemory?: () => number;
    } = {},
  ) {}

  schedule<T>(
    id: string,
    options: ScheduleOptions,
    task: (signal: AbortSignal) => Promise<T>,
  ): Promise<ScheduleResult<T>> {
    if (this.disposed)
      return Promise.reject(new Error("Resource scheduler is disposed."));
    if (this.queue.some((item) => item.id === id) || this.running.has(id))
      return Promise.reject(
        new Error("A job with this ID is already scheduled."),
      );
    return new Promise<ScheduleResult<T>>((resolve, reject) => {
      const controller = new AbortController();
      const entry: Entry<T> = {
        id,
        options,
        task,
        resolve,
        reject,
        controller,
        order: this.order++,
      };
      this.queue.push(entry as Entry<unknown>);
      this.sortQueue();
      if (options.signal?.aborted) {
        this.cancel(id, options.signal.reason);
        return;
      }
      options.signal?.addEventListener(
        "abort",
        () => this.cancel(id, options.signal?.reason),
        { once: true },
      );
      void this.drain();
    });
  }

  cancel(id: string, reason: unknown = new Error("Job cancelled.")): boolean {
    const index = this.queue.findIndex((item) => item.id === id);
    if (index >= 0) {
      const [entry] = this.queue.splice(index, 1);
      entry.controller.abort(reason);
      entry.reject(reason);
      return true;
    }
    const controller = this.running.get(id);
    if (controller) {
      controller.abort(reason);
      return true;
    }
    return false;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const entry of [...this.queue])
      this.cancel(entry.id, new Error("Scheduler disposed."));
    for (const [id] of this.running)
      this.cancel(id, new Error("Scheduler disposed."));
  }
  private sortQueue(): void {
    const rank: Record<JobPriority, number> = {
      interactive: 0,
      normal: 1,
      background: 2,
    };
    this.queue.sort(
      (a, b) =>
        rank[a.options.priority ?? "normal"] -
          rank[b.options.priority ?? "normal"] || a.order - b.order,
    );
  }
  private async drain(): Promise<void> {
    while (
      !this.disposed &&
      this.running.size < (this.options.maxConcurrency ?? 1) &&
      this.queue.length
    ) {
      const entry = this.queue.shift()!;
      this.running.set(entry.id, entry.controller);
      try {
        await entry.options.prepare?.(entry.controller.signal);
      } catch (error) {
        this.running.delete(entry.id);
        entry.reject(error);
        continue;
      }
      if (entry.controller.signal.aborted) {
        this.running.delete(entry.id);
        entry.reject(entry.controller.signal.reason);
        continue;
      }
      const free = (this.options.availableMemory ?? freemem)();
      const reserve = this.options.reservedMemoryBytes ?? 512 * 1024 ** 2;
      if (free < entry.options.estimatedMemoryBytes + reserve) {
        this.running.delete(entry.id);
        entry.resolve({ state: "deferred" });
        continue;
      }
      void entry
        .task(entry.controller.signal)
        .then(
          (value) => entry.resolve({ state: "completed", value }),
          (error) => entry.reject(error),
        )
        .finally(() => {
          this.running.delete(entry.id);
          void this.drain();
        });
    }
  }
}
