import React, { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { JoinRule } from '@mudrix/core';
import { useTranslation } from 'react-i18next';
import {
  refreshRoomSettings,
  useClient,
  useRoom,
  useRoomDetails,
  useRoomSettings,
} from '@/app/data';
import { useCanSendState } from '@/app/hooks/useCanSendState';
import { useConfirm } from '@/app/hooks/useConfirm';
import { useCropImage } from '@/app/hooks/useCropImage';
import type { ImageCropShape } from '@/app/store/atoms';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import { joinRuleToAccess } from '@/util/matrix';

export type AccessOption = 'invite' | 'restricted' | 'public' | 'knock';

interface Options {
  roomId: string;
  /** The space a "restricted" join rule lets the members of in; with none, no space is allowed. */
  restrictedAllowRoomId: string | null;
  /** The crop mask shown for a new avatar: round for rooms, rounded square for spaces. */
  avatarShape?: ImageCropShape;
}

const JOIN_RULE_OF: Record<AccessOption, JoinRule> = {
  public: 'public',
  restricted: 'restricted',
  knock: 'knock',
  invite: 'invite',
};

/**
 * The name, topic, avatar and join rule of a room or space as one form: the edited values, the
 * current ones from state, what the user may change, and the handlers that pick, remove and save.
 */
export function useIdentityForm({
  roomId,
  restrictedAllowRoomId,
  avatarShape = 'circle',
}: Options) {
  const { t } = useTranslation();
  const client = useClient();
  const queryClient = useQueryClient();
  const confirmDialog = useConfirm();
  const toast = useToast();
  const cropImage = useCropImage();
  const fileRef = useRef<HTMLInputElement>(null);

  const { data: settings } = useRoomSettings(roomId);
  const details = useRoomDetails(roomId);
  const summary = useRoom(roomId);
  const isDm = !!summary?.isDirect;
  const refresh = () => refreshRoomSettings(queryClient, roomId);

  const currentName: string = details?.name ?? settings?.name ?? '';
  const currentTopic: string = details?.topic ?? settings?.topic ?? '';
  const currentAvatarMxc: string | null = details?.avatarUrl ?? settings?.avatarUrl ?? null;
  // A DM without its own avatar shows the other person's, as the room list does
  const shownAvatarMxc = currentAvatarMxc ?? (isDm ? (summary?.dmUserAvatar ?? null) : null);
  const avatarId = (isDm ? summary?.dmUserId : null) ?? roomId;
  const currentJoinRule: string = settings?.joinRule ?? 'invite';

  const can = useCanSendState(roomId);
  const canSetName = can('m.room.name');
  const canSetTopic = can('m.room.topic');
  const canSetAvatar = can('m.room.avatar');
  const canSetJoinRules = can('m.room.join_rules');

  const [name, setName] = useState(currentName);
  const [topic, setTopic] = useState(currentTopic);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [access, setAccess] = useState<AccessOption>(
    joinRuleToAccess(currentJoinRule) as AccessOption
  );
  const [saving, setSaving] = useState(false);
  const [accessSaving, setAccessSaving] = useState(false);

  // The join rule applies as soon as it is picked, so it is not part of the Save button's form
  const isDirty = name !== currentName || topic !== currentTopic || avatarFile !== null;

  useEffect(() => {
    setName(currentName);
    setTopic(currentTopic);
    setAvatarFile(null);
    setAvatarPreview(null);
  }, [roomId, currentName, currentTopic]);

  useEffect(() => {
    setAccess(joinRuleToAccess(currentJoinRule) as AccessOption);
  }, [roomId, currentJoinRule]);

  useEffect(() => {
    if (!avatarPreview) return undefined;
    return () => URL.revokeObjectURL(avatarPreview);
  }, [avatarPreview]);

  const handleAvatarSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    const file = await cropImage(picked, avatarShape);
    if (!file) return;
    setAvatarFile(file);
    setAvatarPreview(URL.createObjectURL(file));
  };

  const handleRemoveAvatar = async () => {
    const ok = await confirmDialog(
      isDm
        ? {
            title: t('room.settings.general.resetAvatar'),
            confirmLabel: t('room.settings.general.resetAvatar'),
            message: t('room.dm.resetAvatarConfirm', {
              name: summary?.dmUserName ?? summary?.dmUserId ?? currentName,
            }),
          }
        : {
            title: t('common.removeAvatar'),
            confirmLabel: t('common.remove'),
            message: t('common.removeAvatarConfirm'),
            danger: true,
          }
    );
    if (!ok) return;
    try {
      await client.removeRoomAvatar(roomId);
      void refresh();
      setAvatarFile(null);
      setAvatarPreview(null);
    } catch (err) {
      toast.error(t('common.saveFailed', { error: getErrorMessage(err) }));
    }
  };

  const handleAccessChange = async (value: AccessOption) => {
    if (!settings || value === access || accessSaving) return;
    setAccess(value);
    setAccessSaving(true);
    try {
      await client.setJoinRule(
        roomId,
        JOIN_RULE_OF[value],
        value === 'restricted' && restrictedAllowRoomId ? [restrictedAllowRoomId] : []
      );
      await refresh();
    } catch (err) {
      setAccess(joinRuleToAccess(currentJoinRule) as AccessOption);
      toast.error(t('common.saveFailed', { error: getErrorMessage(err) }));
    } finally {
      setAccessSaving(false);
    }
  };

  const handleSave = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      const ops: Promise<unknown>[] = [];
      if (avatarFile) {
        const bytes = new Uint8Array(await avatarFile.arrayBuffer());
        ops.push(client.setRoomAvatar(roomId, bytes, avatarFile.type || 'image/png'));
      }
      if (name.trim() !== currentName) ops.push(client.setRoomName(roomId, name.trim()));
      if (topic !== currentTopic) ops.push(client.setRoomTopicMarkdown(roomId, topic));

      await Promise.all(ops);
      void refresh();
      setAvatarFile(null);
      setAvatarPreview(null);
    } catch (err) {
      toast.error(t('common.saveFailed', { error: getErrorMessage(err) }));
    } finally {
      setSaving(false);
    }
  };

  return {
    fileRef,
    currentAvatarMxc,
    shownAvatarMxc,
    avatarId,
    isDm,
    currentName,
    name,
    setName,
    topic,
    setTopic,
    avatarPreview,
    lightboxSrc,
    setLightboxSrc,
    access,
    accessSaving,
    handleAccessChange,
    saving,
    isDirty,
    canSetName,
    canSetTopic,
    canSetAvatar,
    canSetJoinRules,
    handleAvatarSelect,
    handleRemoveAvatar,
    handleSave,
  };
}

export type IdentityForm = ReturnType<typeof useIdentityForm>;
