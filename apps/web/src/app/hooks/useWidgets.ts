import { useState, useMemo, useCallback, useEffect } from 'react';
import type { Widget, MudrixClient } from '@mudrix/core';
import { useAccountData } from '@/app/data';

export const WIDGET_TYPES = {
  STICKER_PICKER: 'm.stickerpicker',
} as const;

export interface RoomWidget {
  stateKey: string;
  type: string;
  url: string;
  name: string;
  data: Record<string, unknown>;
  creatorUserId: string;
}

const USER_WIDGETS_EVENT = 'm.widgets';

type UserWidgetsContent = Record<string, { content?: Record<string, unknown>; sender?: string }>;

function readUserStickerWidget(
  client: MudrixClient | null,
  content: UserWidgetsContent | null
): RoomWidget | undefined {
  for (const [id, entry] of Object.entries(content ?? {})) {
    const widget = entry?.content;
    const url = typeof widget?.url === 'string' ? widget.url : '';
    if (widget?.type !== WIDGET_TYPES.STICKER_PICKER || !url.startsWith('https://')) continue;
    return {
      stateKey: id,
      type: WIDGET_TYPES.STICKER_PICKER,
      url,
      name: typeof widget.name === 'string' ? widget.name : '',
      data: (widget.data as Record<string, unknown>) ?? {},
      creatorUserId: entry.sender ?? client?.userId() ?? '',
    };
  }
  return undefined;
}

function toRoomWidget(widget: Widget): RoomWidget {
  return {
    stateKey: widget.id,
    type: widget.kind,
    url: widget.url ?? '',
    name: widget.name ?? '',
    data: widget.data ?? {},
    creatorUserId: widget.creator ?? '',
  };
}

export function useWidgets(client: MudrixClient | null, roomId: string | null) {
  // null until the room's widgets have been read
  const [roomWidgets, setRoomWidgets] = useState<Widget[] | null>(null);

  useEffect(() => {
    setRoomWidgets(null);
    if (!client || !roomId) return;
    const subscription = client.watchWidgets(roomId, setRoomWidgets);
    return () => subscription.cancel();
  }, [client, roomId]);

  const widgets = useMemo(
    () => (roomWidgets ?? []).filter((w) => !!w.kind).map(toRoomWidget),
    [roomWidgets]
  );

  const userWidgets = useAccountData<UserWidgetsContent>(USER_WIDGETS_EVENT);
  const stickerWidget = useMemo(
    () => readUserStickerWidget(client, userWidgets),
    [client, userWidgets]
  );
  const hasSticker = !!stickerWidget;

  const removeWidget = useCallback(
    async (stateKey: string) => {
      if (!client || !roomId) return;
      await client.removeWidget(roomId, stateKey);
    },
    [client, roomId]
  );

  /** Adds a widget from the gallery; `link` for the templates that need one. */
  const addWidget = useCallback(
    async (template: string, name: string, link: string | null) => {
      if (!client || !roomId) return;
      await client.addWidget(roomId, template, name, link);
    },
    [client, roomId]
  );

  /** Renames a widget and changes its address, keeping the rest of it. */
  const editWidget = useCallback(
    async (stateKey: string, name: string, url: string) => {
      if (!client || !roomId) return;
      await client.editWidget(roomId, stateKey, name, url);
    },
    [client, roomId]
  );

  return {
    widgets,
    loaded: roomWidgets !== null,
    stickerWidget,
    hasSticker,
    removeWidget,
    addWidget,
    editWidget,
  };
}
