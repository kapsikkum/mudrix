import type { ReactNode } from 'react';
import {
  CalendarDotsIcon,
  ChalkboardSimpleIcon,
  ChartLineUpIcon,
  FileTextIcon,
  MapTrifoldIcon,
  NotePencilIcon,
  PuzzlePieceIcon,
  SpotifyLogoIcon,
  TwitchLogoIcon,
  VideoCameraIcon,
  YoutubeLogoIcon,
} from '@phosphor-icons/react';
import type { MudrixClient } from '@mudrix/core';
import type { RoomWidget } from '@/app/hooks/useWidgets';
import { hostOf, isSameOriginAsApp } from '@/app/features/integrations/widget';

export function templateIcon(id: string, size: number): ReactNode {
  switch (id) {
    case 'whiteboard':
      return <ChalkboardSimpleIcon size={size} />;
    case 'spotify':
      return <SpotifyLogoIcon size={size} />;
    case 'googleCalendar':
      return <CalendarDotsIcon size={size} />;
    case 'googleDocs':
      return <FileTextIcon size={size} />;
    case 'etherpad':
      return <NotePencilIcon size={size} />;
    case 'openStreetMap':
      return <MapTrifoldIcon size={size} />;
    case 'tradingView':
      return <ChartLineUpIcon size={size} />;
    default:
      return <PuzzlePieceIcon size={size} />;
  }
}

function hostnameOf(url: string): string {
  return hostOf(url, { hostnameOnly: true });
}

function templateOf(widget: RoomWidget): string {
  const host = hostnameOf(widget.url);
  if (host === 'excalidraw.com') return 'whiteboard';
  if (host === 'open.spotify.com' || widget.type === 'spotify') return 'spotify';
  if (host === 'calendar.google.com' || widget.type === 'googlecalendar') return 'googleCalendar';
  if (host === 'docs.google.com' || widget.type === 'googledocs') return 'googleDocs';
  if (widget.type === 'm.etherpad' || widget.type === 'etherpad') return 'etherpad';
  if (host === 'www.openstreetmap.org' || host === 'openstreetmap.org') return 'openStreetMap';
  if (host.endsWith('tradingview.com') || widget.type === 'tradingview') return 'tradingView';
  return '';
}

export function widgetIcon(widget: RoomWidget, size: number): ReactNode {
  const template = templateOf(widget);
  if (template) return templateIcon(template, size);
  if (widget.type === 'm.jitsi' || widget.type === 'jitsi') return <VideoCameraIcon size={size} />;
  if (widget.type === 'youtube') return <YoutubeLogoIcon size={size} />;
  if (widget.type === 'twitch') return <TwitchLogoIcon size={size} />;
  return <PuzzlePieceIcon size={size} />;
}

export function widgetHost(widget: RoomWidget): string {
  return hostnameOf(widget.url) || widget.type;
}

export function toCoreWidget(widget: RoomWidget) {
  return {
    id: widget.stateKey,
    kind: widget.type,
    name: widget.name || null,
    url: widget.url,
    creator: widget.creatorUserId || null,
    data: widget.data,
  };
}

/** The URL to load, with placeholders filled. Widgets that may use the widget API also get its
 * `widgetId` and `parentUrl`; curated sites don't, and some reject them. Resolves to null for a
 * URL that must not be framed: not http(s), carrying credentials, or on the app's own origin,
 * where the frame's sandbox would not hold. */
export async function widgetLoadUrl(
  client: MudrixClient,
  roomId: string,
  widget: RoomWidget,
  theme: 'light' | 'dark',
  language: string
): Promise<string | null> {
  const filled = await client.widgetUrl(roomId, toCoreWidget(widget), theme, language);
  let url: URL;
  try {
    url = new URL(filled);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || isSameOriginAsApp(url.href)) return null;
  if (templateOf(widget)) return url.toString();
  url.searchParams.set('widgetId', widget.stateKey);
  url.searchParams.set('parentUrl', window.location.href.split('#')[0]);
  return url.toString();
}
