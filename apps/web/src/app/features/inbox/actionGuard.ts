/** One action at a time, claimed synchronously before any await. */
export interface ActionGuard {
  readonly current: string | null;
  /** Claims the guard for `id`; false when an action is already running (even a re-entrant one). */
  begin(id: string): boolean;
  /** Releases the guard, but only for the action that claimed it. */
  end(id: string): void;
}

/**
 * The synchronous half of the friend-action busy state. Kept free of React so the race it
 * exists to prevent — two clicks in the same tick, before state re-renders — is testable:
 * the claim lands in the same call stack as the click, never after an await.
 */
export function createActionGuard(): ActionGuard {
  let current: string | null = null;
  return {
    get current() {
      return current;
    },
    begin(id: string) {
      if (current !== null) return false;
      current = id;
      return true;
    },
    end(id: string) {
      if (current === id) current = null;
    },
  };
}
