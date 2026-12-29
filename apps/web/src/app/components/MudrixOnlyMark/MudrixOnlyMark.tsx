import { useTranslation } from 'react-i18next';
import { WizardMark } from '@/app/components/Avatar/WizardMark';
import { Tooltip } from '@/app/components/Tooltip';
import { useCoarsePointer } from '@/app/hooks/useCoarsePointer';
import { useToast } from '@/app/hooks/useToast';
import * as css from './MudrixOnlyMark.css';

/**
 * Small Mudrix logo beside a setting whose result other Matrix clients don't show. A touch
 * screen has no hover, so a tap says the same in a toast.
 */
export function MudrixOnlyMark() {
  const { t } = useTranslation();
  const toast = useToast();
  const coarse = useCoarsePointer();
  const label = t('settings.mudrixOnly');
  return (
    <Tooltip content={label} placement="top" closeOnPointerDown={false}>
      <button
        type="button"
        className={css.mark}
        aria-label={label}
        onClick={coarse ? () => toast.info(label) : undefined}
      >
        <WizardMark className={css.logo} />
      </button>
    </Tooltip>
  );
}
