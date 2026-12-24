import type { DefaultRole, MemberRole, RoleTag, RoomRoles } from '@mudrix/core';

/**
 * Role tags: names, colours and icons for power levels, stored in a room's
 * `in.cinny.room.power_level_tags` state (the format Cinny and Sable use). They are cosmetic.
 *
 * A room without the event shows the usual Admin, Moderator and Member labels and no colours.
 * Where a Modern space gives someone a role colour (`space/roleColors.ts`), that colour wins; a
 * tag's colour comes next, then the usual name colour.
 */

type Translate = (key: string, options?: Record<string, unknown>) => string;

const DEFAULT_ROLE_LABELS: Record<DefaultRole, string> = {
  founder: 'room.members.founder',
  admin: 'room.members.admin',
  moderator: 'room.members.moderator',
  member: 'room.members.member',
};

/** Someone's role: their own power level's, or the room's default for people not listed. */
export function roleOf(roles: RoomRoles | undefined, userId: string): MemberRole | undefined {
  if (!roles) return undefined;
  return roles.users.find((u) => u.userId === userId)?.role ?? roles.defaultRole;
}

/** The colour a room's role tags give someone, if the room set one. */
export function tagColorOf(
  roles: RoomRoles | undefined,
  userId: string | null | undefined
): string | undefined {
  if (!roles?.hasEvent || !userId) return undefined;
  return roleOf(roles, userId)?.color ?? undefined;
}

export function tagName(tag: Pick<RoleTag, 'name' | 'defaultRole'>, t: Translate): string | null {
  if (tag.name) return tag.name;
  return tag.defaultRole ? t(DEFAULT_ROLE_LABELS[tag.defaultRole]) : null;
}

export function roleLabel(role: MemberRole, t: Translate): string {
  const base = tagName(role, t);
  if (!base) return t('room.members.levelFallback', { level: role.level ?? '∞' });
  if (role.exact || role.level === null) return base;
  return t('room.members.roleAtLevel', { role: base, level: role.level });
}

export const tagKey = (level: number | null) => (level === null ? 'founder' : String(level));

/** The role a power level gets (`null` for the room's creators), as the core works it out. */
export function roleForLevel(roles: RoomRoles, level: number | null): MemberRole {
  const from = (tag: RoleTag, exact: boolean): MemberRole => ({
    level,
    name: tag.name,
    defaultRole: tag.defaultRole,
    exact,
    color: tag.color,
    icon: exact ? tag.icon : null,
  });
  if (level === null) {
    const founder = roles.tags.find((tag) => tag.level === null);
    return founder
      ? from(founder, true)
      : { level, name: null, defaultRole: 'founder', exact: true, color: null, icon: null };
  }
  const exact = roles.tags.find((tag) => tag.level === level);
  if (exact) return from(exact, true);
  const lower = roles.tags
    .filter((tag) => tag.level !== null && tag.level < level)
    .sort((a, b) => (b.level ?? 0) - (a.level ?? 0))[0];
  return lower
    ? from(lower, false)
    : { level, name: null, defaultRole: null, exact: false, color: null, icon: null };
}
