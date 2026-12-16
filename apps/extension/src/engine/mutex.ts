/**
 * Promise mutex: tasks run strictly one at a time, in submission order (I-SW-06).
 * A failing task rejects its own caller and never blocks the queue.
 */
export class Mutex {
  #tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(task, task);
    this.#tail = result.catch(() => undefined);
    return result;
  }
}
