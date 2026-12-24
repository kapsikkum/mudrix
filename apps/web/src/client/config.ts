import { publicUrl } from '@/util/publicUrl';

/** Self-hosting knobs read from `config.json`; everything else keeps the built-in defaults */
export interface ClientConfig {
  /** Homeservers offered when signing in, and which is preselected */
  homeserverList: string[];
  defaultHomeserver: number | null;
  /** Whether people may type a server that is not in the list; always on when the list is empty */
  allowCustomHomeservers: boolean;
  featuredCommunities: FeaturedCommunities;
}

/** What the Explore screen shows first, and which servers it offers to browse */
export interface FeaturedCommunities {
  /** Space or room IDs/aliases pinned at the top of Explore */
  spaces: string[];
  rooms: string[];
  /** Server names the Explore tabs offer; null keeps the built-in list */
  servers: string[] | null;
}

const DEFAULTS: ClientConfig = {
  homeserverList: [],
  defaultHomeserver: 0,
  allowCustomHomeservers: true,
  featuredCommunities: { spaces: [], rooms: [], servers: null },
};

let config: ClientConfig = DEFAULTS;

export const clientConfig = (): ClientConfig => config;

const isString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

function stringList(
  value: unknown,
  keep: (s: string) => boolean,
  clean: (s: string) => string = (s) => s
): string[] | null {
  if (!Array.isArray(value)) return null;
  return [
    ...new Set(
      value
        .filter(isString)
        .map((s) => clean(s.trim()))
        .filter(keep)
    ),
  ];
}

const isRoomOrAlias = (s: string) => /^(#[^:\s]+:\S+|![^\s]+)$/.test(s);
const isServerName = (s: string) => /^[^\s/]+$/.test(s);
const serverName = (s: string) => s.replace(/^https?:\/\//, '').replace(/\/+$/, '');

function parseFeatured(raw: unknown): FeaturedCommunities {
  const defaults = DEFAULTS.featuredCommunities;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults;
  const { spaces, rooms, servers } = raw as Record<string, unknown>;
  return {
    spaces: stringList(spaces, isRoomOrAlias) ?? defaults.spaces,
    rooms: stringList(rooms, isRoomOrAlias) ?? defaults.rooms,
    servers: stringList(servers, isServerName, serverName) ?? defaults.servers,
  };
}

export async function loadClientConfig(): Promise<void> {
  try {
    // A missing, broken or slow config.json must not hold the app up
    const res = await fetch(publicUrl('config.json'), {
      cache: 'no-store',
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return;
    const raw: unknown = await res.json();
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const values = raw as Record<string, unknown>;
      const list = stringList(values.homeserverList, isServerName, serverName);
      const index = values.defaultHomeserver;
      const count = list?.length ?? 0;
      // Locking people to the list only makes sense when there is a list of the deployment's own
      const allowCustom =
        count === 0 ||
        (typeof values.allowCustomHomeservers === 'boolean'
          ? values.allowCustomHomeservers
          : DEFAULTS.allowCustomHomeservers);
      config = {
        homeserverList: list ?? DEFAULTS.homeserverList,
        defaultHomeserver:
          Number.isInteger(index) && (index as number) >= 0 && (index as number) < count
            ? (index as number)
            : index === null && allowCustom
              ? null
              : DEFAULTS.defaultHomeserver,
        allowCustomHomeservers: allowCustom,
        featuredCommunities: parseFeatured(values.featuredCommunities),
      };
    } else {
      console.warn('config.json is not a JSON object, using the defaults');
    }
  } catch (error) {
    console.warn('Could not read config.json, using the defaults', error);
  }
}
