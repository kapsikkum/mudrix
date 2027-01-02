import type { SettingsIndexEntry } from '@/app/components/Settings/SettingsSearch';
import {
  PERMISSION_GROUPS,
  permissionGroupLabelKey,
  permissionRowLabelKey,
} from './permissionMatrix';

export type RoomSettingsTab =
  'general' | 'members' | 'permissions' | 'widgets' | 'emojis' | 'cosmetics' | 'developer';
export type SpaceSettingsTab = 'general' | 'members' | 'permissions' | 'emojis' | 'cosmetics';

function permissions(space: boolean): SettingsIndexEntry<'permissions'>[] {
  return PERMISSION_GROUPS.flatMap((group) => {
    const rows = group.rows.filter((row) => (space ? !row.hideForSpace : !row.onlyForSpace));
    if (rows.length === 0) return [];
    return [
      ['permissions', permissionGroupLabelKey(group.id, space)],
      ...rows.map((row): SettingsIndexEntry<'permissions'> => [
        'permissions',
        permissionRowLabelKey(row.id, space),
      ]),
    ];
  });
}

const SHARED: SettingsIndexEntry<SpaceSettingsTab>[] = [
  ['general', 'room.topic'],
  ['general', 'room.settings.addresses.title'],
  ['general', 'room.settings.security.access'],
  ['members', 'room.settings.members.searchMembers'],
  ['permissions', 'room.settings.roleTags.addRole', 'room.settings.roleTags.description'],
  ['emojis', 'room.settings.emojis.createPack', 'room.settings.emojis.description'],
  ['cosmetics', 'room.settings.cosmetics.title', 'room.settings.cosmetics.description'],
];

export const ROOM_SETTINGS_INDEX: SettingsIndexEntry<RoomSettingsTab>[] = [
  ['general', 'room.name'],
  ...SHARED,
  ['general', 'room.settings.security.messageHistory', 'room.settings.security.historyNote'],
  ['general', 'room.settings.general.e2ee', 'room.settings.general.encryptionNote'],
  ['general', 'room.dm.convert.toDm', 'room.dm.convert.toDmNote'],
  ['general', 'room.settings.bridges.title'],
  ['general', 'room.upgrade.title'],
  ...permissions(false),
  ['widgets', 'room.settings.widgets.description'],
  ['widgets', 'room.settings.widgets.addWidgetBtn'],
  ['developer', 'room.settings.general.id'],
  ['developer', 'developer.roomState.title'],
];

export const SPACE_SETTINGS_INDEX: SettingsIndexEntry<SpaceSettingsTab>[] = [
  ['general', 'space.name'],
  ...SHARED,
  ['general', 'space.settings.general.spaceId'],
  ['general', 'space.upgrade.title'],
  ...permissions(true),
];
