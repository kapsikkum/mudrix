import { useEffect, useState } from 'react';
import type { MudrixClient } from '@mudrix/core';
import { watchAccountData } from '@/app/data/accountData';

/**
 * The content of the first of `types` the account has data for, kept current. Lists that moved
 * to a new name read the older names as a fallback, so nothing people stored is lost.
 */
export function useFirstAccountData(
  client: MudrixClient | null | undefined,
  types: readonly string[]
): unknown {
  const key = types.join('\n');
  const [contents, setContents] = useState<Array<unknown>>(() => types.map(() => null));

  useEffect(() => {
    if (!client) return undefined;
    const names = key.split('\n');
    const subscriptions = names.map((type, index) =>
      watchAccountData(client, type, (content) =>
        setContents((prev) => {
          const next = prev.slice();
          next[index] = content ?? null;
          return next;
        })
      )
    );
    return () => subscriptions.forEach((s) => s.cancel());
  }, [client, key]);

  return contents.find((content) => content !== null && content !== undefined) ?? null;
}
