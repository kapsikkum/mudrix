import { useTranslation } from 'react-i18next';
import type { SpaceUpgradeState } from '@mudrix/core';
import { useAllJoinedSpaces } from '@/app/data';
import { Button } from '@/app/components/Button';
import { useSpaceUpgrade } from './useSpaceUpgrade';
import * as css from './SpaceUpgradeNotice.css';

const TEXT: Record<SpaceUpgradeState, string> = {
  moved: 'space.upgrade.moved',
  running: 'space.upgrade.running',
  unfinished: 'space.upgrade.unfinished',
  finishing: 'space.upgrade.finishing',
  unused: 'space.upgrade.unused',
};

interface SpaceUpgradeNoticeProps {
  spaceId: string;
  /** On a page with its own margins, rather than across a whole panel */
  inline?: boolean;
}

/** What an upgrade left to do in a space: join the new one, or finish what stopped */
export function SpaceUpgradeNotice({ spaceId, inline = false }: SpaceUpgradeNoticeProps) {
  const { t } = useTranslation();
  const state = useAllJoinedSpaces().find((s) => s.id === spaceId)?.upgrade;
  const { busy, join, resume, discard, leaveCopy } = useSpaceUpgrade(spaceId);
  if (!state) return null;

  return (
    <div className={inline ? css.card : css.notice} role="status">
      <p className={css.text}>{t(TEXT[state])}</p>
      {state !== 'running' && (
        <div className={css.actions}>
          {state === 'moved' && (
            <Button size="sm" loading={busy} onClick={() => void join()}>
              {t('common.join')}
            </Button>
          )}
          {(state === 'unfinished' || state === 'finishing') && (
            <Button size="sm" loading={busy} onClick={() => void resume()}>
              {t('common.continue')}
            </Button>
          )}
          {state === 'unfinished' && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void discard()}>
              {t('space.upgrade.discard')}
            </Button>
          )}
          {state === 'unused' && (
            <Button size="sm" variant="secondary" loading={busy} onClick={() => void leaveCopy()}>
              {t('common.leave')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
