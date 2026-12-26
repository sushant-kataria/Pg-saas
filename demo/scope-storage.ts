/**
 * Browsers have no AsyncLocalStorage. server.ts runs one request at a time, so one value is
 * enough. A request made inside another one is for the same person, and shares its value.
 */
export class AsyncLocalStorage<T> {
  private store: T | undefined;
  private depth = 0;
  getStore() { return this.store; }
  async run<R>(store: T, fn: () => Promise<R>): Promise<R> {
    if (this.depth === 0) this.store = store;
    this.depth++;
    try {
      return await fn();
    } finally {
      if (--this.depth === 0) this.store = undefined;
    }
  }
}
