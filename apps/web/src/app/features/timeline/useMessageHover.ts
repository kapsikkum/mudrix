import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

const CLEAR_DELAY_MS = 160;

/** Which message the pointer is on. Only the rows it moves between draw again, not the list around them. */
export class MessageHover {
  private current: string | null = null;
  private clearTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();

  get = (): string | null => this.current;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Clearing waits a moment, so the pointer can cross to the actions beside the message */
  set = (eventId: string | null): void => {
    this.dispose();
    if (eventId === null) this.clearTimer = setTimeout(() => this.apply(null), CLEAR_DELAY_MS);
    else this.apply(eventId);
  };

  dispose = (): void => clearTimeout(this.clearTimer);

  private apply(eventId: string | null): void {
    if (this.current === eventId) return;
    this.current = eventId;
    for (const listener of [...this.listeners]) listener();
  }
}

export function useMessageHover(): MessageHover {
  const [hover] = useState(() => new MessageHover());
  useEffect(() => hover.dispose, [hover]);
  return hover;
}

export function useIsHovered(hover: MessageHover, eventId: string): boolean {
  return useSyncExternalStore(
    hover.subscribe,
    useCallback(() => hover.get() === eventId, [hover, eventId])
  );
}
