import {
  EventDirection,
  MatrixCapabilities,
  WidgetDriver,
  WidgetEventCapability,
} from 'matrix-widget-api';
import type { Capability, IRoomEvent, ISendEventDetails } from 'matrix-widget-api';
import type {
  JsonValue,
  RoomEvent,
  Subscription,
  MudrixClient as MatrixClient,
} from '@mudrix/core';
import { isDeclaredEventType, validateCustomEventContent } from '../customEvents';
import { mergeRoomEvents } from '../widgetEvents';
import { offeredCapabilityIds, resolveCapabilities } from '../widget';

/** The one standard room event type a widget may send or read (besides its own declared types). */
const MESSAGE_TYPE = 'm.room.message';
/** The only state event types a widget may read. */
const READABLE_STATE_TYPES: readonly string[] = ['m.room.name', 'm.room.topic'];
const MESSAGE_MSGTYPES: readonly string[] = [
  'm.text',
  'm.notice',
  'm.emote',
  'm.image',
  'm.file',
  'm.audio',
  'm.video',
];
const MAX_TIMELINE_EVENTS = 200;
const HISTORY_PAGE_SIZE = 100;
const HISTORY_PAGES = 4;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Uploads per widget session: the widget cannot use the account's media storage without limit. */
const MAX_UPLOADS = 20;
/** Message types that point at media. */
const MEDIA_MSGTYPES: readonly string[] = ['m.image', 'm.file', 'm.audio', 'm.video'];
const MXC_URI = /^mxc:\/\/[^/\s]+\/[^/\s]+$/;

/**
 * Asks the person which of the offered catalogue ids to allow and resolves to the allowed ones.
 * Used for room widgets, which have no manifest that was approved at install.
 */
export type CapabilityPrompt = (offered: readonly string[]) => Promise<readonly string[]>;

const SEND_MESSAGE = WidgetEventCapability.forRoomEvent(EventDirection.Send, MESSAGE_TYPE).raw;
const READ_MESSAGES = WidgetEventCapability.forRoomEvent(EventDirection.Receive, MESSAGE_TYPE).raw;
const sendCustom = (type: string) =>
  WidgetEventCapability.forRoomEvent(EventDirection.Send, type).raw;
const readCustom = (type: string) =>
  WidgetEventCapability.forRoomEvent(EventDirection.Receive, type).raw;
const readState = (type: string) =>
  WidgetEventCapability.forStateEvent(EventDirection.Receive, type).raw;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The mxc:// uris an m.room.message content refers to (file, encrypted file and thumbnails). */
function contentMediaUris(content: unknown): string[] {
  if (!isRecord(content)) return [];
  const out: unknown[] = [content.url];
  if (isRecord(content.file)) out.push(content.file.url);
  if (isRecord(content.info)) {
    out.push(content.info.thumbnail_url);
    if (isRecord(content.info.thumbnail_file)) out.push(content.info.thumbnail_file.url);
  }
  return out.filter((u): u is string => typeof u === 'string');
}

/** A sync event as the Widget API shows it. */
const toRaw = (ev: RoomEvent): IRoomEvent => ({
  type: ev.type,
  sender: ev.sender,
  event_id: ev.eventId,
  room_id: ev.roomId,
  origin_server_ts: ev.originServerTs,
  content: isRecord(ev.content) ? ev.content : {},
  unsigned: {},
});

/**
 * The Widget API driver for integration widgets and for room widgets. An integration widget gets
 * the capabilities its manifest declared and the person approved at install; a room widget gets
 * what the person allows when it asks (see `CapabilityPrompt`), from the same catalogue.
 * It implements only what the capability
 * catalogue can grant (send/read m.room.message, read m.room.name and m.room.topic, upload and
 * download files) plus send/read of the custom room event types the integration declared and the
 * person approved (never state events). Every method re-checks that the call is for the one room
 * the widget was opened in and for an allowed event type. Everything else keeps the library default, which
 * refuses or returns nothing (to-device, account data, delayed events, OpenID, navigation...).
 */
export class IntegrationWidgetDriver extends WidgetDriver {
  private granted = new Set<string>();
  /** The files this widget uploaded itself: the only media its own messages may point at. */
  private uploaded = new Set<string>();
  /** The newest room events, oldest first: recent history plus what arrived since the widget opened. */
  private seen: RoomEvent[] = [];
  private history: Promise<void> | null = null;
  private readonly subscription: Subscription;

  constructor(
    private readonly client: MatrixClient,
    private readonly roomId: string,
    /** The catalogue ids the integration declared (and the person approved). */
    private readonly approvedIds: readonly string[],
    /** The custom room event types the integration declared (and the person approved). */
    private readonly approvedEvents: readonly string[] = [],
    /** For room widgets: asks which catalogue ids to allow when the widget requests them. */
    private readonly prompt?: CapabilityPrompt
  ) {
    super();
    this.subscription = client.watchRoomEvents([MESSAGE_TYPE, ...approvedEvents], (ev) => {
      if (ev.roomId !== this.roomId) return;
      this.seen = mergeRoomEvents(this.seen, [ev], MAX_TIMELINE_EVENTS);
    });
  }

  /** Reads the room's recent history once, on the first read a granted capability allows. */
  private loadHistory(): Promise<void> {
    this.history ??= (async () => {
      const types = [MESSAGE_TYPE, ...this.approvedEvents];
      const older: RoomEvent[] = [];
      let from: string | null = null;
      try {
        for (let page = 0; page < HISTORY_PAGES && older.length < MAX_TIMELINE_EVENTS; page += 1) {
          const got = await this.client.roomEvents(this.roomId, types, HISTORY_PAGE_SIZE, from);
          older.push(...got.events);
          from = got.next;
          if (!from) break;
        }
      } catch {
        // history is best effort; live events still arrive
      }
      this.seen = mergeRoomEvents(this.seen, older, MAX_TIMELINE_EVENTS);
    })();
    return this.history;
  }

  /** Stops collecting room events; the widget API is gone. */
  stop(): void {
    this.subscription.cancel();
  }

  async validateCapabilities(requested: Set<Capability>): Promise<Set<Capability>> {
    let approvedIds = this.approvedIds;
    if (this.prompt) {
      const offered = offeredCapabilityIds(requested);
      const allowed = offered.length > 0 ? await this.prompt(offered) : [];
      approvedIds = allowed.filter((id) => offered.includes(id));
    }
    this.granted = resolveCapabilities(requested, approvedIds, this.roomId, this.approvedEvents);
    return new Set(this.granted);
  }

  private requireRoom(roomId: string | null | undefined): void {
    // An empty room id means "the room the user is looking at", which is this one.
    if (roomId && roomId !== this.roomId)
      throw new Error('This widget can only use the room it was opened in');
  }

  private requireGranted(capability: string): void {
    if (!this.granted.has(capability)) throw new Error('This widget is not allowed to do that');
  }

  async sendEvent(
    eventType: string,
    content: unknown,
    stateKey: string | null = null,
    roomId: string | null = null
  ): Promise<ISendEventDetails> {
    this.requireRoom(roomId);
    if (stateKey !== null && stateKey !== undefined)
      throw new Error('This widget can only send messages and its own declared events');
    if (eventType !== MESSAGE_TYPE) return this.sendCustomEvent(eventType, content);
    this.requireGranted(SEND_MESSAGE);
    if (
      !isRecord(content) ||
      typeof content.body !== 'string' ||
      typeof content.msgtype !== 'string' ||
      !MESSAGE_MSGTYPES.includes(content.msgtype)
    )
      throw new Error('Not a message');
    // Same rules as for custom events: no edits of other messages, replies, mentions or huge bodies.
    const bad = validateCustomEventContent(content);
    if (bad) throw new Error(bad);
    const uris = contentMediaUris(content);
    if (MEDIA_MSGTYPES.includes(content.msgtype) || uris.length > 0) {
      if (uris.length === 0 || uris.some((u) => !this.uploaded.has(u)))
        throw new Error('A message can only point at files this widget uploaded');
    }
    const eventId = await this.client.sendEvent(
      this.roomId,
      MESSAGE_TYPE,
      content as unknown as JsonValue
    );
    return { roomId: this.roomId, eventId };
  }

  /** A room event of a type the integration declared; never state, never a reply or mention. */
  private async sendCustomEvent(eventType: string, content: unknown): Promise<ISendEventDetails> {
    if (!isDeclaredEventType(eventType, this.approvedEvents))
      throw new Error('This widget can only send messages and its own declared events');
    this.requireGranted(sendCustom(eventType));
    const problem = validateCustomEventContent(content);
    if (problem) throw new Error(problem);
    const eventId = await this.client.sendEvent(
      this.roomId,
      eventType,
      content as unknown as JsonValue
    );
    return { roomId: this.roomId, eventId };
  }

  async readRoomTimeline(
    roomId: string,
    eventType: string,
    msgtype: string | undefined,
    stateKey: string | undefined,
    limit: number,
    since: string | undefined
  ): Promise<IRoomEvent[]> {
    this.requireRoom(roomId);
    if (stateKey !== undefined) return this.readRoomState(roomId, eventType, stateKey);
    const isMessage = eventType === MESSAGE_TYPE;
    if (!isMessage && !isDeclaredEventType(eventType, this.approvedEvents))
      throw new Error('This widget can only read messages and its own declared events');
    this.requireGranted(isMessage ? READ_MESSAGES : readCustom(eventType));
    await this.loadHistory();
    let events = this.seen.filter(
      (ev) =>
        ev.type === eventType &&
        (isMessage
          ? msgtype === undefined || (isRecord(ev.content) && ev.content.msgtype === msgtype)
          : true)
    );
    if (since) {
      const at = events.findIndex((ev) => ev.eventId === since);
      events = at >= 0 ? events.slice(at + 1) : [];
    }
    const max = limit > 0 ? Math.min(limit, MAX_TIMELINE_EVENTS) : MAX_TIMELINE_EVENTS;
    const slice = since ? events.slice(0, max) : events.slice(-max);
    return slice.map(toRaw);
  }

  async readRoomState(
    roomId: string,
    eventType: string,
    stateKey: string | undefined
  ): Promise<IRoomEvent[]> {
    this.requireRoom(roomId);
    if (!READABLE_STATE_TYPES.includes(eventType))
      throw new Error("This widget can only read the room's name and topic");
    this.requireGranted(readState(eventType));
    if (stateKey !== undefined && stateKey !== '') return [];
    const [view] = await this.client.stateEventsWithSender(this.roomId, [eventType]);
    if (!view) return [];
    return [
      {
        type: view.type,
        sender: view.sender,
        event_id: view.eventId ?? '',
        room_id: view.roomId,
        state_key: view.stateKey,
        origin_server_ts: view.originServerTs,
        content: isRecord(view.content) ? view.content : {},
        unsigned: {},
      },
    ];
  }

  async uploadFile(file: XMLHttpRequestBodyInit): Promise<{ contentUri: string }> {
    this.requireGranted(MatrixCapabilities.MSC4039UploadFile);
    if (!(file instanceof Blob)) throw new Error('Not a file');
    if (file.size > MAX_FILE_BYTES) throw new Error('The file is too large');
    if (this.uploaded.size >= MAX_UPLOADS)
      throw new Error('Too many files uploaded by this widget');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const contentUri = await this.client.uploadMedia(
      bytes,
      file.type || 'application/octet-stream'
    );
    this.uploaded.add(contentUri);
    return { contentUri };
  }

  async downloadFile(contentUri: string): Promise<{ file: XMLHttpRequestBodyInit }> {
    this.requireGranted(MatrixCapabilities.MSC4039DownloadFile);
    if (typeof contentUri !== 'string' || !MXC_URI.test(contentUri)) throw new Error('Not a file');
    // Only files that messages in the open room refer to, never arbitrary media on the server.
    await this.loadHistory();
    const inRoom = this.seen.some(
      (ev) => ev.type === MESSAGE_TYPE && contentMediaUris(ev.content).includes(contentUri)
    );
    if (!inRoom) throw new Error('That file is not in this room');
    const bytes = await this.client.media({ url: contentUri });
    if (bytes.byteLength > MAX_FILE_BYTES) throw new Error('The file is too large');
    return { file: new Blob([new Uint8Array(bytes)]) };
  }
}
