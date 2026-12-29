import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtom, useSetAtom } from 'jotai';
import { ArrowCounterClockwiseIcon, SmileyIcon, SparkleIcon } from '@phosphor-icons/react';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { settingsPageAtom } from '@/app/store/atoms';
import { Button } from '@/app/components/Button';
import { Field } from '@/app/components/Field';
import { Input } from '@/app/components/Input';
import { MudrixOnlyMark } from '@/app/components/MudrixOnlyMark';
import { Toggle } from '@/app/components/Toggle';
import { useToast } from '@/app/hooks/useToast';
import {
  useActiveStatus,
  useExtendedProfile,
  useExtendedProfileMutations,
  useExtendedProfileSupport,
} from '@/app/hooks/useExtendedProfile';
import { CustomStatusModal } from '@/app/features/profile/CustomStatusModal';
import {
  PROFILE_BADGES,
  StatusPill,
  type BadgeDefinition,
} from '@/app/features/profile/ProfileCosmetics';
import { ProfilePreview } from '@/app/features/profile/ProfilePreview';
import { getErrorMessage } from '@/util/error';
import {
  ACCENT_PRESETS,
  normalizeHex,
  readableTextColor,
  type MudrixCosmetics,
} from '@/util/profileCosmetics';
import { mergeAccentDraft } from '@/util/profileDrafts';
import * as css from './ProfileStyle.css';

const DEFAULT_PICKER_COLOR = '#5865f2';

/** The switch of a badge that can be turned off; a hook per badge, so it lives in its own component. */
function BadgeSwitch({
  badge,
}: {
  badge: BadgeDefinition & { atom: NonNullable<BadgeDefinition['atom']> };
}) {
  const { t } = useTranslation();
  const [on, setOn] = useAtom(badge.atom);
  return <Toggle checked={on} onChange={setOn} ariaLabel={t(badge.labelKey)} />;
}

/** One badge in the Badges list: what it looks like, what it is, and how to turn it off. */
function BadgeItem({ badge }: { badge: BadgeDefinition }) {
  const { t } = useTranslation();
  const { Icon, atom } = badge;
  return (
    <div className={css.badgeItem}>
      <span className={css.badgeIcon}>
        <Icon />
      </span>
      <span className={css.badgeText}>
        <span className={css.badgeTitle}>{t(badge.labelKey)}</span>
        <span className={css.badgeHint}>{t(badge.hintKey)}</span>
      </span>
      {atom ? (
        <BadgeSwitch badge={{ ...badge, atom }} />
      ) : (
        <span className={css.badgeAuto}>{t('profile.badges.automatic')}</span>
      )}
    </div>
  );
}

/** Account settings for how your profile looks, with a preview. Cosmetics have their own page. */
export function ProfileStyle() {
  const { t } = useTranslation();
  const client = getMatrixClientOrNull();
  const toast = useToast();
  const setSettingsPage = useSetAtom(settingsPageAtom);
  const { supported, loading: supportLoading } = useExtendedProfileSupport(client);
  const myId = client?.userId() ?? null;
  const { data: fields } = useExtendedProfile(client, myId, { urgent: true });
  const { saveFields, busy } = useExtendedProfileMutations(client);
  const status = useActiveStatus(fields?.status);

  const [statusOpen, setStatusOpen] = useState(false);
  const [accent, setAccent] = useState('');

  // Seed on first load / account change only; a refetch triggered by saving bio/banner in
  // the same view must not revert a colour that is still being edited.
  const accentRef = useRef(accent);
  accentRef.current = accent;
  const seededForRef = useRef<string | null>(null);
  const prevFieldsRef = useRef<MudrixCosmetics | null>(null);
  useEffect(() => {
    if (!fields) return;
    const accountKey = myId ?? '';
    const prevFields = prevFieldsRef.current;
    setAccent(
      seededForRef.current !== accountKey || !prevFields
        ? (fields.accent ?? '')
        : mergeAccentDraft(prevFields.accent, fields.accent, accentRef.current)
    );
    seededForRef.current = accountKey;
    prevFieldsRef.current = fields;
  }, [fields, myId]);

  if (!client) return null;

  const disabled = !supported || supportLoading;
  const accentHex = normalizeHex(accent);
  const accentInvalid = accent.trim() !== '' && !accentHex;
  const dirty = !!fields && !accentInvalid && accentHex !== fields.accent;

  const handleSave = async () => {
    try {
      await saveFields({ accent: accentHex });
      // The save landed: reset the draft to its stored (normalised) form explicitly.
      setAccent(accentHex ?? '');
      toast.success(t('settings.account.profileSaved'));
    } catch (err) {
      toast.error(t('common.saveFailed', { error: getErrorMessage(err) }));
    }
  };

  return (
    <div className={css.group}>
      <h4 className={css.groupTitle} data-subsection={t('profile.cosmetics.title')}>
        {t('profile.cosmetics.title')}
      </h4>
      <p className={css.note}>{t('profile.cosmetics.note')}</p>

      <div className={css.customizerLayout}>
        <div className={css.editorCol}>
          <Field
            label={t('settings.cosmetics.title')}
            hint={t('settings.cosmetics.changeNote')}
            mark={<MudrixOnlyMark />}
          >
            <div>
              <Button variant="secondary" onClick={() => setSettingsPage('cosmetics')}>
                <SparkleIcon size={16} />
                {t('settings.cosmetics.change')}
              </Button>
            </div>
          </Field>

          {/* Status Section */}
          <Field label={t('profile.status.title')} mark={<MudrixOnlyMark />}>
            <div className={css.statusRow}>
              {status && (status.emoji || status.text) ? (
                <StatusPill status={status} />
              ) : (
                <span className={css.note}>{t('profile.status.none')}</span>
              )}
              <Button
                size="sm"
                variant="secondary"
                disabled={disabled}
                onClick={() => setStatusOpen(true)}
              >
                <SmileyIcon size={14} />
                {status ? t('profile.status.edit') : t('profile.status.set')}
              </Button>
            </div>
          </Field>
          <CustomStatusModal open={statusOpen} onClose={() => setStatusOpen(false)} />

          {/* Accent Color Section */}
          <Field
            label={t('profile.accent.title')}
            mark={<MudrixOnlyMark />}
            hint={t('profile.accent.hint')}
            error={accentInvalid ? t('profile.accent.invalid') : undefined}
          >
            <div className={css.swatches}>
              {ACCENT_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={css.swatch}
                  style={{ backgroundColor: preset }}
                  aria-pressed={accentHex === preset}
                  aria-label={preset}
                  disabled={disabled}
                  onClick={() => setAccent(preset)}
                />
              ))}
            </div>
            <div className={css.colorInputRow}>
              <input
                type="color"
                className={css.colorInput}
                value={accentHex ?? DEFAULT_PICKER_COLOR}
                onChange={(e) => setAccent(e.target.value)}
                disabled={disabled}
                aria-label={t('profile.accent.title')}
              />
              <Input
                className={css.hexInput}
                value={accent}
                onChange={(e) => setAccent(e.target.value)}
                placeholder="#5865f2"
                maxLength={7}
                spellCheck={false}
                disabled={disabled}
                aria-label={t('profile.accent.hex')}
              />
              {accentHex && (
                <span
                  className={css.accentPreview}
                  style={{ backgroundColor: accentHex, color: readableTextColor(accentHex) }}
                >
                  {t('profile.accent.preview')}
                </span>
              )}
              {accent !== '' && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={disabled}
                  onClick={() => setAccent('')}
                >
                  {t('profile.accent.reset')}
                </Button>
              )}
            </div>
          </Field>

          {/* Badge: automatic, not a picker - see useEnsureMudrixUserFlag */}
          <Field label={t('profile.badges.title')}>
            <div className={css.badgeList}>
              {PROFILE_BADGES.map((badge) => (
                <BadgeItem key={badge.id} badge={badge} />
              ))}
            </div>
          </Field>
        </div>

        <div className={css.previewCol}>
          <h4 className={css.previewHeading}>{t('profile.cosmetics.preview')}</h4>
          <ProfilePreview client={client} draft={{ accent: accentHex }} />
        </div>
      </div>

      {dirty && (
        <div className={css.floatingSaveBar}>
          <span className={css.floatingSaveText}>{t('profile.cosmetics.unsavedChanges')}</span>
          <div className={css.floatingSaveActions}>
            <Button
              variant="secondary"
              size="sm"
              disabled={disabled || busy}
              onClick={() => setAccent(fields?.accent ?? '')}
            >
              <ArrowCounterClockwiseIcon size={14} />
              {t('profile.cosmetics.resetChanges')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={disabled}
              loading={busy}
              onClick={handleSave}
            >
              {t('profile.cosmetics.saveChanges')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
