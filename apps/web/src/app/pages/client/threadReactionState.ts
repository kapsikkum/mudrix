import type { Reaction } from '@mudrix/core';

/** The reactions once the user's own with `key` is there (or gone), before the server says so. */
export function withOwnReaction(
  reactions: Reaction[],
  key: string,
  on: boolean,
  userId: string
): Reaction[] {
  if (on && !reactions.some((r) => r.key === key)) {
    return [...reactions, { key, count: 1, mine: true, senders: [userId] }];
  }
  return reactions
    .map((r) => {
      if (r.key !== key || r.mine === on) return r;
      const others = r.senders.filter((sender) => sender !== userId);
      const senders = on ? [...others, userId] : others;
      return { ...r, mine: on, senders, count: senders.length };
    })
    .filter((r) => r.count > 0);
}
