import { useEffect } from 'react';
import { useAtom, useSetAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import {
  SpinnerGapIcon,
  CheckCircleIcon,
  XCircleIcon,
  XIcon,
  CheckIcon,
} from '@phosphor-icons/react';
import { emojiVerificationAtom, sessionVerificationAtom } from '@/app/store/atoms';
import { Modal } from '@/app/components/Modal';
import { Button } from '@/app/components/Button';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { vars } from '@/theme/vars.css';
import { evaluateSessionVerification, waitForDeviceVerified } from './sessionVerification';
import {
  canConfirmVerification,
  stopSasVerification,
  verificationComparison,
} from './startSasVerification';
import * as css from './EmojiVerificationModal.css';

function cancelNote(code: string | undefined) {
  if (code === 'm.key_mismatch') return 'verification.cancelledKeys';
  if (code === 'm.timeout') return 'verification.cancelledTimeout';
  return 'verification.cancelledNote';
}

export function EmojiVerificationModal() {
  const { t } = useTranslation();
  const [state, setAtom] = useAtom(emojiVerificationAtom);
  const setVerification = useSetAtom(sessionVerificationAtom);
  const isUserVerification = !!state.request && !state.request.isSelfVerification();

  // This session just became verified: tell the title bar and Home straight away instead of waiting
  // for the next trust event. The core settles its state a moment after the flow finishes.
  useEffect(() => {
    if (state.phase !== 'done' || !state.request?.isSelfVerification()) return;
    const client = getMatrixClientOrNull();
    if (!client) return;
    let cancelled = false;
    void (async () => {
      await waitForDeviceVerified(client);
      const next = await evaluateSessionVerification(client).catch(() => null);
      if (!cancelled && next) setVerification(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [state.phase, state.request, setVerification]);

  const close = () => {
    stopSasVerification();
    setAtom({ open: false, phase: 'waiting' });
  };

  const handleConfirm = async () => {
    const request = state.request;
    if (!request || !canConfirmVerification(state.emojis, state.decimals)) return;
    // Not verified until the other side confirms as well: the flow reports `done` then
    setAtom((prev) => (prev.request === request ? { ...prev, phase: 'confirmed' } : prev));
    try {
      await request.confirm();
    } catch {
      setAtom((prev) =>
        prev.request === request && prev.phase === 'confirmed'
          ? { ...prev, phase: 'cancelled' }
          : prev
      );
    }
  };

  const handleMismatch = () => {
    const request = state.request;
    if (!request) return;
    void request.mismatch().catch(() => {});
    setAtom((prev) => (prev.request === request ? { ...prev, phase: 'cancelled' } : prev));
  };

  const handleCancel = () => {
    if (state.request) {
      void state.request.cancel().catch(() => {
        /* ignore */
      });
    }
    close();
  };

  const renderBody = () => {
    if (state.phase === 'waiting' || state.phase === 'confirmed') {
      return (
        <div className={css.waitingMsg}>
          <SpinnerGapIcon size={24} className="icon-spin" style={{ color: vars.color.accent }} />
          <span>
            {state.phase === 'confirmed'
              ? isUserVerification
                ? t('verification.waitingForConfirmUser', { user: state.otherUserId })
                : t('verification.waitingForConfirm')
              : isUserVerification
                ? t('verification.waitingFor', { user: state.otherUserId })
                : t('verification.waitingForOther')}
          </span>
        </div>
      );
    }

    if (state.phase === 'comparing') {
      const comparison = verificationComparison(state.emojis, state.decimals);
      if (!comparison) {
        return <p className={css.instructions}>{t('verification.nothingToCompare')}</p>;
      }
      if (comparison.kind === 'numbers') {
        return (
          <>
            <p className={css.instructions}>
              {isUserVerification
                ? t('verification.compareNumbersUser', { user: state.otherUserId })
                : t('verification.compareNumbersDevices')}
            </p>
            <div className={css.numberRow} role="list">
              {comparison.numbers.map((number, index) => (
                <span key={index} className={css.number} role="listitem">
                  {number}
                </span>
              ))}
            </div>
          </>
        );
      }
      return (
        <>
          <p className={css.instructions}>
            {isUserVerification
              ? t('verification.compareEmojisUser', { user: state.otherUserId })
              : t('verification.compareEmojisDevices')}
          </p>
          <div className={css.emojiGrid}>
            {comparison.emojis.map(({ symbol: emoji, description: name }) => (
              <div key={emoji} className={css.emojiItem}>
                <span className={css.emojiChar}>{emoji}</span>
                <span className={css.emojiName}>{name}</span>
              </div>
            ))}
          </div>
        </>
      );
    }

    if (state.phase === 'done') {
      return (
        <div className={css.doneMsg}>
          <CheckCircleIcon size={32} style={{ color: vars.color.success }} />
          <span className={css.doneMsgTitle}>{t('verification.complete')}</span>
          <span className={css.doneMsgSubtitle}>
            {isUserVerification
              ? t('verification.deviceVerified', { user: state.otherUserId })
              : t('verification.deviceVerifiedOther')}
          </span>
        </div>
      );
    }

    if (state.phase === 'cancelled') {
      return (
        <div className={css.doneMsg}>
          <XCircleIcon size={32} style={{ color: vars.color.danger }} />
          <span className={css.doneMsgTitle}>{t('verification.cancelled')}</span>
          <span className={css.doneMsgSubtitle}>{t(cancelNote(state.cancelCode))}</span>
        </div>
      );
    }

    return null;
  };

  const renderFooter = () => {
    if (state.phase === 'waiting' || state.phase === 'confirmed') {
      return (
        <Button variant="secondary" size="md" onClick={handleCancel}>
          {t('common.cancel')}
        </Button>
      );
    }
    if (state.phase === 'comparing') {
      if (!canConfirmVerification(state.emojis, state.decimals)) {
        return (
          <Button variant="secondary" size="md" onClick={handleCancel}>
            {t('common.cancel')}
          </Button>
        );
      }
      return (
        <>
          <Button variant="secondary" size="md" onClick={handleMismatch}>
            <XIcon size={14} />
            {t('verification.theyDontMatch')}
          </Button>
          <Button variant="primary" size="md" onClick={handleConfirm}>
            <CheckIcon size={14} />
            {t('verification.theyMatch')}
          </Button>
        </>
      );
    }
    return (
      <Button variant="primary" size="md" onClick={close}>
        {t('common.done')}
      </Button>
    );
  };

  return (
    <Modal
      open={state.open}
      onClose={state.phase === 'done' || state.phase === 'cancelled' ? close : handleCancel}
      title={isUserVerification ? t('verification.verifyUser') : t('verification.verifyDevice')}
      size="md"
      zIndex={8500}
      footer={renderFooter()}
    >
      {renderBody()}
    </Modal>
  );
}
