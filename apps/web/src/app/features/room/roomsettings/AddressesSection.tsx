import { useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { TrashIcon } from '@phosphor-icons/react';
import { Button, IconButton } from '@/app/components/Button';
import { Input } from '@/app/components/Input';
import { Toggle } from '@/app/components/Toggle';
import { useToast } from '@/app/hooks/useToast';
import { useConfirm } from '@/app/hooks/useConfirm';
import { getErrorMessage } from '@/util/error';
import * as css from '@/app/components/Settings/Settings.css';
import { vars } from '@/theme/vars.css';
import type { RoomAliases } from './useRoomAliases';
import { fontSize } from '@/theme/typeScale';

function isValidAlias(value: string): boolean {
  return /^#[A-Za-z0-9.\-_/=]+:[A-Za-z0-9.\-_]+$/.test(value);
}

const ROW_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '10px 12px',
  borderRadius: 8,
  backgroundColor: vars.color.bgSecondary,
  marginBottom: 6,
};

const ALIAS_STYLE: CSSProperties = {
  flex: 1,
  fontSize: fontSize.sm,
  fontFamily: 'monospace',
  color: vars.color.textPrimary,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

/** A room's or space's published addresses: the directory listing, the list, and a field to add one. */
export function AddressesSection({ aliases }: { aliases: RoomAliases }) {
  const { t } = useTranslation();
  const toast = useToast();
  const confirmDialog = useConfirm();
  const {
    canonicalAlias,
    canEdit,
    published,
    canPublish,
    onAdd,
    onRemove,
    onSetCanonical,
    onPublish,
  } = aliases;
  const [newAlias, setNewAlias] = useState('');
  const [adding, setAdding] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const canAdd = canEdit && isValidAlias(newAlias.trim());

  const publish = async (value: boolean) => {
    setPublishing(true);
    try {
      await onPublish(value);
    } catch (err) {
      toast.error(
        /not (allowed|permitted) to publish/i.test(getErrorMessage(err))
          ? t('room.settings.addresses.publishRefused')
          : getErrorMessage(err)
      );
    } finally {
      setPublishing(false);
    }
  };

  const add = async () => {
    const trimmed = newAlias.trim();
    if (!isValidAlias(trimmed)) return;
    setAdding(true);
    try {
      await onAdd(trimmed);
      setNewAlias('');
    } catch (err) {
      toast.error(
        getErrorMessage(err).includes('already in use')
          ? t('room.settings.addresses.aliasInUse')
          : t('room.settings.addresses.invalidFormat')
      );
    } finally {
      setAdding(false);
    }
  };

  const guarded = (action: (alias: string) => Promise<void>) => async (alias: string) => {
    try {
      await action(alias);
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };
  const remove = async (alias: string) => {
    const confirmed = await confirmDialog({
      title: t('room.settings.addresses.removeTitle'),
      message: t('room.settings.addresses.removeConfirm', { alias }),
      danger: true,
      confirmLabel: t('common.remove'),
    });
    if (!confirmed) return;
    await guarded(onRemove)(alias);
  };
  const setMain = guarded(onSetCanonical);

  return (
    <div className={css.section}>
      <h3 className={css.sectionTitle}>{t('room.settings.addresses.title')}</h3>

      <div className={css.settingRow}>
        <div className={css.settingInfo}>
          <span className={css.settingLabel}>{t('room.settings.addresses.publish')}</span>
          <span className={css.settingNote}>
            {canPublish
              ? t('room.settings.addresses.publishNote')
              : t('room.settings.addresses.publishNeedsPublic')}
          </span>
        </div>
        <Toggle
          checked={published}
          disabled={!canEdit || !canPublish || publishing}
          onChange={(checked) => void publish(checked)}
          ariaLabel={t('room.settings.addresses.publish')}
        />
      </div>

      {canonicalAlias ? (
        <div style={ROW_STYLE}>
          <span style={ALIAS_STYLE}>{canonicalAlias}</span>
          <span
            style={{
              fontSize: fontSize.xs,
              fontWeight: 600,
              padding: '2px 8px',
              borderRadius: 10,
              backgroundColor: vars.color.accent,
              color: vars.color.onAccent,
              flexShrink: 0,
            }}
          >
            {t('room.settings.addresses.mainAddress')}
          </span>
          <IconButton
            size="sm"
            onClick={() => remove(canonicalAlias)}
            aria-label={t('common.remove')}
            disabled={!canEdit}
          >
            <TrashIcon size={14} />
          </IconButton>
        </div>
      ) : (
        <p className={css.settingNote}>{t('room.settings.addresses.noAddresses')}</p>
      )}

      {aliases.aliases.map((alias) => (
        <div key={alias} style={ROW_STYLE}>
          <span style={ALIAS_STYLE}>{alias}</span>
          <Button variant="secondary" size="sm" onClick={() => setMain(alias)} disabled={!canEdit}>
            {t('room.settings.addresses.mainAddress')}
          </Button>
          <IconButton
            size="sm"
            onClick={() => remove(alias)}
            aria-label={t('common.remove')}
            disabled={!canEdit}
          >
            <TrashIcon size={14} />
          </IconButton>
        </div>
      ))}

      <div className={css.flexRowWrap} style={{ marginTop: 16 }}>
        <div className={css.flexOne}>
          <Input
            placeholder={t('room.settings.addresses.addressPlaceholder')}
            value={newAlias}
            onChange={(e) => setNewAlias(e.target.value)}
            disabled={!canEdit}
          />
        </div>
        <Button variant="primary" loading={adding} onClick={add} disabled={!canAdd}>
          {t('room.settings.addresses.addAddress')}
        </Button>
      </div>
    </div>
  );
}
