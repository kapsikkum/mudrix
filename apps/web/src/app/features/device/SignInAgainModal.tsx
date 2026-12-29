import { useState } from 'react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import {
  recoveryKeyModalAtom,
  sessionVerificationAtom,
  signInAgainOpenAtom,
} from '@/app/store/atoms';
import { getMatrixClientOrNull, logout } from '@/client/initMatrix';
import { errorCode } from '@/core/client';
import { Modal } from '@/app/components/Modal';
import { Button } from '@/app/components/Button';
import { useConfirm } from '@/app/hooks/useConfirm';
import { getErrorMessage } from '@/util/error';
import * as css from './SignInAgainModal.css';

/** Ends a session whose keys no longer match the server's, once the recovery key is known to work */
export function SignInAgainModal() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const [open, setOpen] = useAtom(signInAgainOpenAtom);
  const { hasRecoveryKey, status } = useAtomValue(sessionVerificationAtom);
  const setRecoveryKeyModal = useSetAtom(recoveryKeyModalAtom);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Known here before the verification state catches up with a key that was just made
  const [created, setCreated] = useState(false);
  const canCheck = hasRecoveryKey || created;
  // Only a verified session holds the identity keys a recovery key is made for
  const canCreate = !canCheck && status === 'verified';

  const close = () => {
    if (busy) return;
    setOpen(false);
    setKey('');
    setError(null);
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      const code = errorCode(err);
      setError(
        code === 'wrongRecoveryKey'
          ? t('verification.session.invalidKey')
          : code === 'noKeyBackup'
            ? t('verification.signInAgain.noBackup')
            : getErrorMessage(err)
      );
    } finally {
      setBusy(false);
    }
  };

  const createKey = () =>
    run(async () => {
      const recoveryKey = await getMatrixClientOrNull()?.enableRecovery();
      if (!recoveryKey) return;
      setCreated(true);
      setRecoveryKeyModal({ open: true, recoveryKey, isRegenerating: false });
    });

  const checkAndSignOut = () =>
    run(async () => {
      await getMatrixClientOrNull()?.checkRecoveryKey(key.trim());
      await logout();
    });

  const signOutUnchecked = async () => {
    const ok = await confirm({
      title: t('verification.signInAgain.skipTitle'),
      message: t('verification.signInAgain.skipBody'),
      confirmLabel: t('auth.signOut'),
      danger: true,
    });
    if (ok) await run(() => logout());
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('verification.signInAgain.title')}
      size="md"
      footer={
        <>
          <Button
            variant={canCheck || canCreate ? 'secondary' : 'primary'}
            disabled={busy}
            onClick={() => void signOutUnchecked()}
          >
            {canCheck || canCreate ? t('verification.signInAgain.skip') : t('auth.signOut')}
          </Button>
          {canCheck && (
            <Button
              variant="primary"
              loading={busy}
              disabled={!key.trim()}
              onClick={() => void checkAndSignOut()}
            >
              {t('verification.signInAgain.check')}
            </Button>
          )}
          {canCreate && (
            <Button variant="primary" loading={busy} onClick={() => void createKey()}>
              {t('settings.encryption.setUpRecoveryKey')}
            </Button>
          )}
        </>
      }
    >
      <p className={css.text}>{t('verification.signInAgain.why')}</p>
      <p className={css.text}>
        {canCheck
          ? t('verification.signInAgain.enterKey')
          : canCreate
            ? t('verification.signInAgain.noKey')
            : t('verification.signInAgain.noWay')}
      </p>
      {canCheck && (
        <textarea
          data-dialog-autofocus
          className={css.input}
          aria-label={t('settings.encryption.recoveryKey')}
          placeholder="EsTq XofW VuGm Tele ..."
          value={key}
          disabled={busy}
          onChange={(e) => {
            setKey(e.target.value);
            setError(null);
          }}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
        />
      )}
      {error && (
        <p className={css.error} role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
