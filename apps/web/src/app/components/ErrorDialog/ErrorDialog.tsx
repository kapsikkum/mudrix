import { useEffect, useRef } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { useTranslation } from 'react-i18next';
import { WarningCircleIcon } from '@phosphor-icons/react';
import { developerModeAtom, errorDialogAtom } from '@/app/store/atoms';
import { Dialog } from '@/app/components/Dialog/Dialog';
import { Button } from '@/app/components/Button/Button';
import { zIndex } from '@/theme/zIndex';
import * as css from './ErrorDialog.css';

export function ErrorDialog() {
  const { t } = useTranslation();
  const [state, setState] = useAtom(errorDialogAtom);
  const devMode = useAtomValue(developerModeAtom);
  const okButtonRef = useRef<HTMLButtonElement>(null);

  const close = () => {
    state.resolve?.();
    setState({ open: false, title: '', message: '' });
  };

  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (!state.open) return;
    const raf = requestAnimationFrame(() => {
      okButtonRef.current?.focus();
    });
    const handleEnter = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return;
      const target = e.target as HTMLElement | null;
      if (target?.tagName === 'SUMMARY') return;
      e.preventDefault();
      closeRef.current();
    };
    window.addEventListener('keydown', handleEnter);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', handleEnter);
    };
  }, [state.open]);

  const showDetails = devMode && !!state.details && state.details !== state.message;

  return (
    <Dialog
      open={state.open}
      onClose={close}
      ariaLabel={state.title || t('errors.title')}
      size="sm"
      maxWidth="400px"
      zIndex={zIndex.alert}
      footerClassName={css.footer}
      footer={
        <Button
          ref={okButtonRef}
          variant="primary"
          size="md"
          className={css.okayButton}
          onClick={close}
        >
          {state.buttonLabel ?? t('errors.okay')}
        </Button>
      }
    >
      <div className={css.content} role="alert">
        <div className={css.iconBadge} aria-hidden="true">
          <WarningCircleIcon size={28} weight="fill" />
        </div>
        <h2 className={css.title}>{state.title || t('errors.title')}</h2>
        <p className={css.message}>{state.message}</p>
        {showDetails && (
          <details className={css.details}>
            <summary className={css.detailsSummary}>{t('errors.showDetails')}</summary>
            <pre className={css.detailsBody}>{state.details}</pre>
          </details>
        )}
      </div>
    </Dialog>
  );
}
