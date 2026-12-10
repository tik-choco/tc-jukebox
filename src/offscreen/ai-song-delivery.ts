import { AppError } from "../shared/app-error";

type Task = {
  did: string; id: string; revision?: number; deadline: number;
  run: (ready: (revision: number) => boolean) => Promise<void>;
  promise: Promise<void>; resolve: () => void; started: Promise<void>; startResolve: () => void; timer?: ReturnType<typeof setTimeout>;
};

/** Keep ciphertext preparation bounded and apply backpressure per authenticated friend. */
export class SongDelivery {
  private cancelling = false;
  private readonly tasks = new Map<string, Task>();
  private readonly active = new Set<Task>();
  private readonly queued: Task[] = [];
  enqueue(did: string, id: string, run: Task["run"]): Promise<void> {
    const key = `${did}\n${id}`;
    const existing = this.tasks.get(key); if (existing) return existing.started;
    if (this.tasks.size >= 1000) throw new AppError("errAiSongDeliveryQueueFull");
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    let startResolve!: () => void;
    const started = new Promise<void>(done => { startResolve = done; });
    const task = { did, id, run, promise, resolve, started, startResolve, deadline: 0 };
    this.tasks.set(key, task); this.queued.push(task); this.pump();
    return started;
  }
  wait(did: string, id: string): Promise<void> { return this.tasks.get(`${did}\n${id}`)?.promise ?? Promise.resolve(); }
  pinned(id: string): boolean { return [...this.active].some(task => task.id === id); }
  acknowledge(did: string, id: string, revision: number, status: "done" | "busy" | "failed"): void {
    const task = this.tasks.get(`${did}\n${id}`);
    if (!task || !this.active.has(task) || task.revision !== revision) return;
    if (status !== "busy") { this.finish(task); return; }
    clearTimeout(task.timer); this.active.delete(task);
    task.timer = setTimeout(() => {
      if (this.tasks.get(`${did}\n${id}`) !== task) return;
      this.queued.push(task); this.pump();
    }, 1000);
    this.pump();
  }
  cancel(did?: string, id?: string): void {
    this.cancelling = true;
    for (const task of [...this.tasks.values()]) if ((!did || task.did === did) && (!id || task.id === id)) this.finish(task);
    this.cancelling = false;
    this.pump();
  }
  private finish(task: Task): void {
    if (this.tasks.get(`${task.did}\n${task.id}`) !== task) return;
    clearTimeout(task.timer); this.tasks.delete(`${task.did}\n${task.id}`); this.active.delete(task);
    const index = this.queued.indexOf(task); if (index >= 0) this.queued.splice(index, 1);
    task.resolve(); task.startResolve(); this.pump();
  }
  private pump(): void {
    if (this.cancelling) return;
    while (this.active.size < 2) {
      const index = this.queued.findIndex(task => ![...this.active].some(active => active.did === task.did));
      if (index < 0) return;
      const task = this.queued.splice(index, 1)[0];
      task.deadline ||= Date.now() + 5 * 60_000;
      if (Date.now() >= task.deadline) { this.finish(task); continue; }
      this.active.add(task);
      task.timer = setTimeout(() => this.finish(task), task.deadline - Date.now());
      void task.run(revision => {
        if (!this.active.has(task) || this.tasks.get(`${task.did}\n${task.id}`) !== task) return false;
        task.revision = revision; return true;
      }).then(task.startResolve, () => this.finish(task));
    }
  }
}
