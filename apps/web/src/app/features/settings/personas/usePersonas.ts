import { useEffect, useState } from 'react';
import type { PersonaCatalog, MudrixClient } from '@mudrix/core';

export function usePersonas(client: MudrixClient | null | undefined): PersonaCatalog | null {
  const [catalog, setCatalog] = useState<PersonaCatalog | null>(null);
  useEffect(() => {
    if (!client) return undefined;
    const subscription = client.watchPersonas(setCatalog);
    return () => subscription.cancel();
  }, [client]);
  return catalog;
}
