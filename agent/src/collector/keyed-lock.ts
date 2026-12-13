import { Mutex } from '../mutex.js';

/** One holder per key at a time; others wait in arrival order. Idle keys are forgotten. */
export class KeyedLock {
  private readonly locks = new Map<string, { mutex: Mutex; users: number }>();

  /** Resolves with the release function once the caller holds `key`. */
  acquire(key: string): Promise<() => void> {
    let entry = this.locks.get(key);
    if (!entry) {
      entry = { mutex: new Mutex(), users: 0 };
      this.locks.set(key, entry);
    }
    const held = entry;
    held.users += 1;
    return new Promise((resolveAcquired) => {
      // The held section ends when the holder calls release; it cannot fail, so its promise needs no handling.
      void held.mutex.run(
        () =>
          new Promise<void>((resolveHeld) => {
            let released = false;
            resolveAcquired(() => {
              if (released) return;
              released = true;
              held.users -= 1;
              if (held.users === 0 && this.locks.get(key) === held) this.locks.delete(key);
              resolveHeld();
            });
          }),
      );
    });
  }

  isLocked(key: string): boolean {
    return this.locks.has(key);
  }
}
