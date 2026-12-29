import { applyAccountData } from './accountData';

/** The parts of the client this needs */
interface AccountDataStore {
  accountData(eventType: string): Promise<unknown>;
  setAccountData(eventType: string, content: Record<string, unknown>): Promise<unknown>;
}

const queues = new WeakMap<object, Map<string, Promise<unknown>>>();

/** The content of the first of `types` the server has an event for; a failed read throws. */
async function readFirst(client: AccountDataStore, types: readonly string[]): Promise<unknown> {
  for (const type of types) {
    const content = await client.accountData(type);
    if (content !== null && content !== undefined) return content;
  }
  return null;
}

/**
 * Changes one account data document that is kept as a whole list. It reads what the server has
 * now (an older name in `types` only when the server has nothing under the first), lets `change`
 * edit that and writes the result under the first name. `change` returns the new content, or
 * nothing when there is nothing to write. A read that fails writes nothing and rejects. Changes
 * to the same document of the same client run one after the other. Resolves to whether it wrote.
 */
export function changeAccountData(
  client: AccountDataStore,
  types: readonly string[],
  change: (current: unknown) => Record<string, unknown> | null | undefined
): Promise<boolean> {
  const run = async (): Promise<boolean> => {
    const next = change(await readFirst(client, types));
    if (!next) return false;
    await client.setAccountData(types[0], next);
    applyAccountData(client, types[0], next);
    return true;
  };
  let byType = queues.get(client);
  if (!byType) {
    byType = new Map();
    queues.set(client, byType);
  }
  const queued = (byType.get(types[0]) ?? Promise.resolve()).then(run, run);
  byType.set(types[0], queued);
  return queued;
}
