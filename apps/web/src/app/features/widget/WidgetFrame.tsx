import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ClientWidgetApi, Widget } from 'matrix-widget-api';
import type { IRoomEvent } from 'matrix-widget-api';
import type { MudrixClient, RoomEvent } from '@mudrix/core';
import type { RoomWidget } from '@/app/hooks/useWidgets';
import { Modal } from '@/app/components/Modal';
import { Button } from '@/app/components/Button';
import { Toggle } from '@/app/components/Toggle';
import { Spinner } from '@/app/components/Spinner';
import {
  IntegrationWidgetDriver,
  type CapabilityPrompt,
} from '@/app/features/integrations/ui/IntegrationWidgetDriver';
import { getWidgetCapabilityDef } from '@/app/features/integrations/widgetCapabilities';
import { ROOM_WIDGET_ALLOW, ROOM_WIDGET_SANDBOX } from '@/app/features/integrations/widget';
import { STORAGE_KEY_WIDGET_PERMISSIONS } from '@/const/storageKeys';
import * as css from './WidgetsPanel.css';

const MESSAGE_TYPE = 'm.room.message';

interface Props {
  client: MudrixClient;
  roomId: string;
  widget: RoomWidget;
  url: string;
}

type Pending = {
  offered: readonly string[];
  resolve: (decision: { approved: string[]; remember: boolean }) => void;
};

/** What the person decided for a widget: the ids they were asked about and the ones they allowed. */
type Remembered = { asked: string[]; approved: string[] };

function readRemembered(key: string): Remembered | null {
  try {
    const all = JSON.parse(localStorage.getItem(STORAGE_KEY_WIDGET_PERMISSIONS) ?? '{}');
    const entry = all?.[key];
    if (!entry || !Array.isArray(entry.asked) || !Array.isArray(entry.approved)) return null;
    const strings = (list: unknown[]) => list.filter((c): c is string => typeof c === 'string');
    return { asked: strings(entry.asked), approved: strings(entry.approved) };
  } catch {
    return null;
  }
}

function writeRemembered(key: string, entry: Remembered) {
  try {
    const all = JSON.parse(localStorage.getItem(STORAGE_KEY_WIDGET_PERMISSIONS) ?? '{}');
    localStorage.setItem(STORAGE_KEY_WIDGET_PERMISSIONS, JSON.stringify({ ...all, [key]: entry }));
  } catch {
    // storage full or unavailable: ask again next time
  }
}

/** A sync event as the Widget API shows it. */
const toRaw = (ev: RoomEvent): IRoomEvent => ({
  type: ev.type,
  sender: ev.sender,
  event_id: ev.eventId,
  room_id: ev.roomId,
  origin_server_ts: ev.originServerTs,
  content:
    typeof ev.content === 'object' && ev.content !== null && !Array.isArray(ev.content)
      ? (ev.content as Record<string, unknown>)
      : {},
  unsigned: {},
});

/**
 * A room widget in a sandboxed frame. It talks to the app through the same driver as integration
 * widgets, so it can only ask for what the capability catalogue offers, limited to this room, and
 * gets only what the person allows.
 */
export function WidgetFrame({ client, roomId, widget, url }: Props) {
  const { t } = useTranslation();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [remember, setRemember] = useState(true);
  // The address that has finished loading. A new one remounts the frame, so the spinner covers it
  // again until that one loads.
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const loading = loadedUrl !== url;

  const userId = client.userId() ?? '';
  const permissionKey = JSON.stringify([userId, roomId, widget.stateKey, widget.url]);

  const prompt = useCallback<CapabilityPrompt>(
    async (offered) => {
      const remembered = readRemembered(permissionKey);
      if (remembered && offered.every((id) => remembered.asked.includes(id)))
        return remembered.approved.filter((id) => offered.includes(id));
      const decision = await new Promise<{ approved: string[]; remember: boolean }>((resolve) => {
        setChosen(new Set(offered));
        setRemember(true);
        setPending({ offered, resolve });
      });
      if (decision.remember)
        writeRemembered(permissionKey, { asked: [...offered], approved: decision.approved });
      return decision.approved;
    },
    [permissionKey]
  );

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return undefined;
    const driver = new IntegrationWidgetDriver(client, roomId, [], [], prompt);
    const api = new ClientWidgetApi(
      new Widget({
        id: widget.stateKey,
        creatorUserId: widget.creatorUserId || userId,
        type: widget.type,
        url: widget.url,
        name: widget.name,
        data: widget.data,
      }),
      iframe,
      driver
    );
    api.setViewedRoomId(roomId);
    // The library only passes on the messages the widget was allowed to read.
    const subscription = client.watchRoomEvents([MESSAGE_TYPE], (ev) => {
      if (ev.roomId !== roomId || ev.type !== MESSAGE_TYPE) return;
      api.feedEvent(toRaw(ev)).catch(() => {});
    });
    return () => {
      subscription.cancel();
      driver.stop();
      api.stop();
      api.removeAllListeners();
      setPending((current) => {
        current?.resolve({ approved: [], remember: false });
        return null;
      });
    };
  }, [client, roomId, widget, url, prompt, userId]);

  const decide = (approved: string[]) => {
    pending?.resolve({ approved, remember });
    setPending(null);
  };

  const label = (id: string) => {
    const def = getWidgetCapabilityDef(id);
    return def ? t(def.descriptionKey) : id;
  };

  return (
    <>
      {loading && (
        <div className={css.frameLoading}>
          <Spinner />
        </div>
      )}
      <iframe
        ref={iframeRef}
        key={url}
        className={css.frame}
        onLoad={() => setLoadedUrl(url)}
        src={url}
        title={widget.name || widget.type}
        allow={ROOM_WIDGET_ALLOW}
        sandbox={ROOM_WIDGET_SANDBOX}
        referrerPolicy="strict-origin-when-cross-origin"
      />
      <Modal
        open={!!pending}
        onClose={() => decide([])}
        title={t('room.widgets.permissions.title', { name: widget.name || widget.type })}
        footer={
          <>
            <Button variant="secondary" onClick={() => decide([])}>
              {t('room.widgets.permissions.deny')}
            </Button>
            <Button variant="primary" onClick={() => decide([...chosen])}>
              {t('room.widgets.permissions.allow')}
            </Button>
          </>
        }
      >
        <p className={css.permissionIntro}>{t('room.widgets.permissions.intro')}</p>
        <ul className={css.permissionList}>
          {pending?.offered.map((id) => (
            <li key={id} className={css.permissionRow}>
              <span>{label(id)}</span>
              <Toggle
                size="sm"
                checked={chosen.has(id)}
                ariaLabel={label(id)}
                onChange={(on) =>
                  setChosen((prev) => {
                    const next = new Set(prev);
                    if (on) next.add(id);
                    else next.delete(id);
                    return next;
                  })
                }
              />
            </li>
          ))}
        </ul>
        <div className={css.permissionRow}>
          <span>{t('room.widgets.permissions.remember')}</span>
          <Toggle
            size="sm"
            checked={remember}
            onChange={setRemember}
            ariaLabel={t('room.widgets.permissions.remember')}
          />
        </div>
      </Modal>
    </>
  );
}
