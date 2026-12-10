/**
 * Test doubles without type assertions: an instance of the real class (its prototype, no constructor
 * side effects) with selected members replaced. Overrides are type-checked against the class.
 */
export function stub<T extends object>(cls: abstract new (...args: never[]) => T, overrides: Partial<T> = {}): T {
  const instance: T = Object.create(cls.prototype);
  return Object.assign(instance, overrides);
}

/** Runs `fn` and returns what it threw (undefined when it did not throw). */
export function captureError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}
