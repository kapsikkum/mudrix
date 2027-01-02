import type { SpaceUpgradeInfo, SpaceVersion } from '@mudrix/core';

type Translate = (key: string, values?: Record<string, unknown>) => string;

/** What the question before an upgrade says, one paragraph per consequence */
export function upgradeWarning(
  t: Translate,
  info: Pick<SpaceUpgradeInfo, 'members' | 'outOfReach'>,
  version: SpaceVersion
): string {
  const lines = [t('space.upgrade.confirm')];
  if (info.members > 0) lines.push(t('space.upgrade.confirmMembers'));
  if (version.permanentOwner) lines.push(t('space.upgrade.confirmOwner'));
  if (info.outOfReach.length > 0)
    lines.push(t('space.upgrade.confirmOutOfReach', { names: info.outOfReach.join(', ') }));
  return lines.join('\n\n');
}

export function errorCodeOf(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : null;
}
