import { clientConfig } from '@/client/config';

export interface PresetServer {
  label: string;
  value: string;
}

export const PRESET_SERVERS: PresetServer[] = [
  { label: 'matrix.org', value: 'https://matrix.org' },
  { label: 'mozilla.org', value: 'https://mozilla.org' },
  { label: 'unredacted.org', value: 'https://unredacted.org' },
];

/** The servers to offer: the deployment's config.json list, or the built-in one */
export function presetServers(): PresetServer[] {
  const configured = clientConfig().homeserverList;
  if (configured.length === 0) return PRESET_SERVERS;
  return configured.map((value) => ({
    label: value.replace(/^https?:\/\//, '').replace(/\/+$/, ''),
    value,
  }));
}
