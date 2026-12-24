import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import type { RoleTag, RoleTagChange, RoleTagCopy } from '@mudrix/core';
import {
  CopyIcon,
  PencilSimpleIcon,
  PlusIcon,
  ProhibitIcon,
  SmileyIcon,
  UploadSimpleIcon,
  XIcon,
} from '@phosphor-icons/react';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import {
  parentSpacesOf,
  queryKeys,
  useAllJoinedSpaces,
  useRoomRoleTags,
  useSpaceGraph,
} from '@/app/data';
import { Button, IconButton } from '@/app/components/Button';
import { emojiPickerAtom } from '@/app/store/atoms';
import { Input } from '@/app/components/Input';
import { Field } from '@/app/components/Field';
import { Modal } from '@/app/components/Modal';
import { useToast } from '@/app/hooks/useToast';
import { useConfirm } from '@/app/hooks/useConfirm';
import { getErrorMessage } from '@/util/error';
import { isHexColor } from '@/theme/colorMath';
import { tagKey, tagName } from '../roles';
import { RoleIcon } from '../RoleBits';
import * as panelCss from '@/app/components/Settings/Settings.css';
import * as css from './RolesSection.css';

type Translate = (key: string, options?: Record<string, unknown>) => string;

const MAX_NAME_LENGTH = 64;
const MAX_LEVEL = Number.MAX_SAFE_INTEGER;
const SWATCHES = [
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#14b8a6',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
];
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

interface Draft {
  isNew: boolean;
  level: number | null;
  name: string;
  color: string | null;
  icon: string | null;
}

/**
 * A room without role tags shows Admin, Moderator and Member: the first change writes those too,
 * so adding one role doesn't make the others disappear.
 */
function defaultsAsChanges(
  tags: RoleTag[],
  t: Translate,
  except: (number | null)[]
): RoleTagChange[] {
  return tags
    .filter((tag) => tag.name === null && tag.defaultRole && !except.includes(tag.level))
    .map((tag) => ({
      level: tag.level,
      tag: {
        name: tagName(tag, t) ?? String(tag.level),
        color: tag.color && isHexColor(tag.color) ? tag.color : null,
        icon: tag.icon?.key ?? null,
      },
    }));
}

function levelText(tag: RoleTag, t: Translate): string {
  return tag.level === null ? t('room.settings.roleTags.founderLevel') : String(tag.level);
}

export function RolesSection({ roomId, isSpace }: { roomId: string; isSpace?: boolean }) {
  const { t } = useTranslation();
  const client = getMatrixClientOrNull();
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirmDialog = useConfirm();
  const { data: roles, isLoading } = useRoomRoleTags(roomId);
  const graph = useSpaceGraph();
  const spaces = useAllJoinedSpaces();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);

  const parents = useMemo(
    () => (isSpace ? [] : parentSpacesOf(graph, roomId)),
    [graph, roomId, isSpace]
  );
  const spaceName = (id: string) => spaces.find((s) => s.id === id)?.name ?? id;

  const refresh = (id = roomId) =>
    queryClient.invalidateQueries({ queryKey: queryKeys.roomRoleTags(id) });

  const save = async (changes: RoleTagChange[]) => {
    if (!client || !roles) return false;
    const all = roles.hasEvent
      ? changes
      : [
          ...defaultsAsChanges(
            roles.tags,
            t,
            changes.map((c) => c.level)
          ),
          ...changes,
        ];
    setBusy(true);
    try {
      await client.setRoleTags(roomId, all);
      await refresh();
      return true;
    } catch (err) {
      toast.error(t('room.settings.roleTags.saveFailed', { error: getErrorMessage(err) }));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const reportCopy = (report: RoleTagCopy) => {
    if (report.updated.length > 0)
      toast.success(t('room.settings.roleTags.copyDone', { count: report.updated.length }));
    if (report.skipped.length > 0)
      toast.info(t('room.settings.roleTags.copySkipped', { count: report.skipped.length }));
    if (report.failed.length > 0)
      toast.error(t('room.settings.roleTags.copyFailed', { count: report.failed.length }));
    for (const id of report.updated) void refresh(id);
  };

  const sourceHasTags = async (spaceId: string) => {
    if (!client) return false;
    const source = await client.roomRoles(spaceId);
    if (!source.hasEvent) toast.info(t('room.settings.roleTags.copyNothing'));
    return source.hasEvent;
  };

  const copyToRooms = async () => {
    if (!client || !roles) return;
    if (!roles.hasEvent) {
      toast.info(t('room.settings.roleTags.copyNothing'));
      return;
    }
    const confirmed = await confirmDialog({
      title: t('room.settings.roleTags.copyToRoomsConfirm'),
      message: t('room.settings.roleTags.copyToRoomsHint'),
      confirmLabel: t('room.settings.roleTags.copyToRooms'),
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      reportCopy(await client.copyRoleTagsToChildren(roomId));
    } catch (err) {
      toast.error(t('room.settings.roleTags.copyError', { error: getErrorMessage(err) }));
    } finally {
      setBusy(false);
    }
  };

  const copyFromSpace = async (spaceId: string) => {
    if (!client) return;
    try {
      if (!(await sourceHasTags(spaceId))) return;
      const confirmed = await confirmDialog({
        title: t('room.settings.roleTags.copyFromSpaceConfirm', { name: spaceName(spaceId) }),
        message: t('room.settings.roleTags.copyFromSpaceHint'),
        confirmLabel: t('room.settings.roleTags.copyFromSpace'),
      });
      if (!confirmed) return;
      setBusy(true);
      reportCopy(await client.copyRoleTags(spaceId, [roomId]));
    } catch (err) {
      toast.error(t('room.settings.roleTags.copyError', { error: getErrorMessage(err) }));
    } finally {
      setBusy(false);
    }
  };

  const canEdit = !!roles?.canEdit;

  return (
    <div>
      <p className={panelCss.settingNote}>{t('room.settings.roleTags.description')}</p>
      {roles && !canEdit && (
        <p className={panelCss.settingNote}>{t('room.settings.roleTags.noPermission')}</p>
      )}

      {canEdit && (
        <div className={css.toolbar}>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() =>
              setDraft({ isNew: true, level: null, name: '', color: null, icon: null })
            }
          >
            <PlusIcon size={16} className={css.buttonIcon} />
            {t('room.settings.roleTags.addRole')}
          </Button>
          {isSpace && (
            <Button variant="secondary" disabled={busy} onClick={() => void copyToRooms()}>
              <CopyIcon size={16} className={css.buttonIcon} />
              {t('room.settings.roleTags.copyToRooms')}
            </Button>
          )}
          {parents.map((spaceId) => (
            <Button
              key={spaceId}
              variant="secondary"
              disabled={busy}
              onClick={() => void copyFromSpace(spaceId)}
            >
              <CopyIcon size={16} className={css.buttonIcon} />
              {parents.length > 1
                ? `${t('room.settings.roleTags.copyFromSpace')}: ${spaceName(spaceId)}`
                : t('room.settings.roleTags.copyFromSpace')}
            </Button>
          ))}
        </div>
      )}

      {isLoading && !roles ? null : (
        <div className={css.list}>
          {roles?.tags.map((tag) => {
            const label = tagName(tag, t) ?? String(tag.level);
            const color = tag.color ?? undefined;
            return (
              <button
                key={tagKey(tag.level)}
                type="button"
                className={css.row}
                disabled={!canEdit || busy}
                onClick={() =>
                  setDraft({
                    isNew: false,
                    level: tag.level,
                    name: label,
                    color: tag.color,
                    icon: tag.icon?.key ?? null,
                  })
                }
              >
                <span
                  className={css.swatch}
                  style={color ? { backgroundColor: color, borderColor: color } : undefined}
                />
                <span className={css.rowName} style={{ color }}>
                  {label}
                </span>
                <RoleIcon icon={tag.icon} label={label} />
                <span className={css.rowLevel}>{levelText(tag, t)}</span>
                {canEdit && <PencilSimpleIcon size={14} className={css.rowEdit} />}
              </button>
            );
          })}
        </div>
      )}

      {draft && roles && (
        <RoleEditor
          key={draft.isNew ? 'new' : tagKey(draft.level)}
          roomId={roomId}
          draft={draft}
          tags={roles.tags}
          busy={busy}
          onClose={() => setDraft(null)}
          onSave={async (change) => {
            if (await save([change])) setDraft(null);
          }}
          onRemove={async () => {
            const confirmed = await confirmDialog({
              title: t('room.settings.roleTags.removeRole'),
              message: t('room.settings.roleTags.removeConfirm', { name: draft.name }),
              confirmLabel: t('room.settings.roleTags.removeRole'),
              danger: true,
            });
            if (confirmed && (await save([{ level: draft.level, tag: null }]))) setDraft(null);
          }}
        />
      )}
    </div>
  );
}

function RoleEditor({
  roomId,
  draft,
  tags,
  busy,
  onClose,
  onSave,
  onRemove,
}: {
  roomId: string;
  draft: Draft;
  tags: RoleTag[];
  busy: boolean;
  onClose: () => void;
  onSave: (change: RoleTagChange) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const client = getMatrixClientOrNull();
  const [name, setName] = useState(draft.name);
  const [level, setLevel] = useState(draft.level === null ? '' : String(draft.level));
  const [color, setColor] = useState<string | null>(draft.color);
  const [icon, setIcon] = useState<string | null>(draft.icon);
  const [picker, setPicker] = useAtom(emojiPickerAtom);
  const pickerAnchor = useRef<HTMLElement | null>(null);
  const pickerOpen = !!picker && picker.anchor === pickerAnchor.current;
  const [submitted, setSubmitted] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const parsedLevel = Number(level.trim());
  const levelError = !draft.isNew
    ? undefined
    : !/^-?\d+$/.test(level.trim()) || Math.abs(parsedLevel) > MAX_LEVEL
      ? t('room.settings.roleTags.levelInvalid')
      : tags.some((tag) => tag.level === parsedLevel)
        ? t('room.settings.roleTags.levelTaken')
        : undefined;
  const nameError = name.trim() ? undefined : t('room.settings.roleTags.nameRequired');
  const isFounder = !draft.isNew && draft.level === null;
  const existing = tags.find((tag) => !draft.isNew && tag.level === draft.level);
  const removable = !!existing && existing.name !== null;

  const submit = () => {
    setSubmitted(true);
    if (nameError || levelError) return;
    onSave({
      level: draft.isNew ? parsedLevel : draft.level,
      tag: { name: name.trim(), color, icon },
    });
  };

  const upload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (fileRef.current) fileRef.current.value = '';
    if (!file || !client) return;
    if (!IMAGE_TYPES.includes(file.type)) {
      toast.error(t('room.settings.emojis.unsupportedFormat'));
      return;
    }
    try {
      setIcon(await client.uploadMedia(new Uint8Array(await file.arrayBuffer()), file.type));
    } catch (err) {
      toast.error(t('room.settings.roleTags.saveFailed', { error: getErrorMessage(err) }));
    }
  };

  useEffect(
    () => () => {
      if (pickerAnchor.current) setPicker((p) => (p?.anchor === pickerAnchor.current ? null : p));
    },
    [setPicker]
  );

  const iconData = icon ? { key: icon, isImage: icon.startsWith('mxc://') } : null;

  return (
    <Modal
      open
      onClose={onClose}
      title={t(draft.isNew ? 'room.settings.roleTags.newRole' : 'room.settings.roleTags.editRole')}
      footer={
        <>
          {removable && (
            <Button variant="danger" disabled={busy} onClick={onRemove} className={css.removeBtn}>
              {t('room.settings.roleTags.removeRole')}
            </Button>
          )}
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={busy} onClick={submit}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className={css.form}>
        <Input
          label={t('room.settings.roleTags.name')}
          value={name}
          maxLength={MAX_NAME_LENGTH}
          autoFocus
          error={submitted ? nameError : undefined}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
        />
        <Input
          label={t('room.settings.roleTags.level')}
          value={isFounder ? t('room.settings.roleTags.founderLevel') : level}
          inputMode="numeric"
          disabled={!draft.isNew}
          error={submitted ? levelError : undefined}
          onChange={(e) => setLevel(e.target.value)}
        />

        <Field label={t('room.settings.roleTags.color')}>
          <div className={css.swatches}>
            <button
              type="button"
              className={`${css.swatchButton} ${color === null ? css.swatchSelected : ''}`}
              title={t('room.settings.roleTags.noColor')}
              aria-label={t('room.settings.roleTags.noColor')}
              onClick={() => setColor(null)}
            >
              <ProhibitIcon size={16} />
            </button>
            {SWATCHES.map((swatch) => (
              <button
                key={swatch}
                type="button"
                aria-label={swatch}
                className={`${css.swatchButton} ${color === swatch ? css.swatchSelected : ''}`}
                style={{ backgroundColor: swatch }}
                onClick={() => setColor(swatch)}
              />
            ))}
            <label
              className={`${css.swatchButton} ${css.customSwatch} ${
                color && !SWATCHES.includes(color) ? css.swatchSelected : ''
              }`}
              style={color && !SWATCHES.includes(color) ? { backgroundColor: color } : undefined}
              title={t('room.settings.roleTags.customColor')}
            >
              <PlusIcon size={14} />
              <input
                type="color"
                className={css.colorInput}
                aria-label={t('room.settings.roleTags.customColor')}
                value={color ?? SWATCHES[0]}
                onChange={(e) => setColor(e.target.value.toLowerCase())}
              />
            </label>
          </div>
        </Field>

        <Field label={t('room.settings.roleTags.icon')}>
          <div className={css.iconRow}>
            <div className={css.iconSlot}>
              <IconButton
                size="md"
                active={pickerOpen}
                tooltip={t('room.settings.roleTags.chooseEmoji')}
                aria-label={t('room.settings.roleTags.chooseEmoji')}
                aria-expanded={pickerOpen}
                onClick={(e) => {
                  if (!client) return;
                  if (pickerOpen) {
                    setPicker(null);
                    return;
                  }
                  pickerAnchor.current = e.currentTarget;
                  setPicker({
                    anchor: e.currentTarget,
                    client,
                    roomId,
                    onPick: (emoji, mxcUrl) => {
                      setIcon(mxcUrl ?? emoji);
                      setPicker(null);
                    },
                  });
                }}
              >
                {iconData ? <RoleIcon icon={iconData} /> : <SmileyIcon size={20} />}
              </IconButton>
              {icon && (
                <button
                  type="button"
                  className={css.iconRemove}
                  aria-label={t('room.settings.roleTags.removeIcon')}
                  title={t('room.settings.roleTags.removeIcon')}
                  onClick={() => setIcon(null)}
                >
                  <XIcon size={12} weight="bold" />
                </button>
              )}
            </div>
            <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>
              <UploadSimpleIcon size={14} className={css.buttonIcon} />
              {t('room.settings.roleTags.uploadImage')}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept={IMAGE_TYPES.join(',')}
              className={panelCss.hiddenInput}
              onChange={(e) => void upload(e)}
            />
          </div>
        </Field>
      </div>
    </Modal>
  );
}
