import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { FlagIcon, LinkSimpleIcon, ProhibitInsetIcon } from '@phosphor-icons/react';
import type { MudrixClient } from '@mudrix/core';
import { CopyButton, IconButton } from '@/app/components/Button';
import { Tooltip } from '@/app/components/Tooltip';
import { SoundboardMuteButton } from '@/app/features/soundboard/SoundboardPersonUi';
import { makeUserPermalink } from '@/util/matrix';
import { accentGradient, type MudrixCosmetics } from '@/util/profileCosmetics';
import { formatPronouns } from '@/util/profileFields';
import { DecoratedAvatar, ProfileBadges, StatusPill } from './ProfileCosmetics';
import { ProfileEffect } from './ProfileEffect';
import { ProfileFrame } from './ProfileFrame';
import * as cardCss from './ProfileCard.css';
import * as css from './UserProfilePopup.css';

type CardCosmetics = Pick<MudrixCosmetics, 'avatarDecoration' | 'profileEffect' | 'profileFrame'>;

export function ProfileCover({
  mxc,
  src,
  accent,
  gradient,
}: {
  mxc: string | null | undefined;
  src: string | null | undefined;
  accent: string | null;
  /** Shown without a banner or an accent */
  gradient: string;
}) {
  return (
    <>
      {mxc && src ? (
        <img src={src} alt="" className={css.cover} />
      ) : mxc ? (
        <div className={css.coverNeutral} />
      ) : (
        <div
          className={css.coverFallback}
          style={{ background: accent ? accentGradient(accent) : gradient }}
        />
      )}
      {accent && <div className={cardCss.coverTint} />}
    </>
  );
}

export function ProfileNameSection({
  titleId,
  name,
  userId,
  fields,
  status,
  software,
}: {
  titleId?: string;
  name: string;
  userId: string;
  fields: { pronouns: Parameters<typeof formatPronouns>[0]; isMudrixUser: boolean } | undefined;
  status: MudrixCosmetics['status'];
  software: Parameters<typeof ProfileBadges>[0]['software'];
}) {
  const badges = (fields?.isMudrixUser ? 1 : 0) + (software ? 1 : 0);
  return (
    <div
      className={css.nameSection}
      style={{ '--badge-room': badges ? `${badges * 30 + 6}px` : '0px' } as CSSProperties}
    >
      <span id={titleId} className={css.displayName}>
        <bdi>{name}</bdi>
      </span>

      <div className={css.userIdRow}>
        <span className={css.userId}>{userId.split(':')[0]}</span>
        <CopyButton text={userId} size="xs" />
      </div>
      {fields && fields.pronouns.length > 0 && (
        <span className={css.pronouns}>{formatPronouns(fields.pronouns)}</span>
      )}
      {status && <StatusPill status={status} />}
      <ProfileBadges showMudrix={!!fields?.isMudrixUser} software={software} floating />
    </div>
  );
}

export function ProfileAvatarActions({
  userId,
  isOwn,
  isIgnored,
  onIgnore,
  onReport,
}: {
  userId: string;
  isOwn: boolean;
  isIgnored: boolean;
  onIgnore?: () => void;
  onReport?: () => void;
}) {
  const { t } = useTranslation();
  const ignoreLabel = t(isIgnored ? 'profile.unignoreUser' : 'profile.ignoreUser');
  return (
    <div className={css.avatarActions}>
      <CopyButton
        text={makeUserPermalink(userId)}
        size="xs"
        copyLabel={t('common.copyLink')}
        icon={<LinkSimpleIcon size={12} />}
      />
      {!isOwn && (
        <>
          <SoundboardMuteButton userId={userId} />
          <Tooltip content={ignoreLabel}>
            <IconButton size="xs" danger={!isIgnored} onClick={onIgnore} aria-label={ignoreLabel}>
              <ProhibitInsetIcon size={14} />
            </IconButton>
          </Tooltip>
          <Tooltip content={t('settings.account.reportUser')}>
            <IconButton
              size="xs"
              danger
              onClick={onReport}
              aria-label={t('settings.account.reportUser')}
            >
              <FlagIcon size={14} />
            </IconButton>
          </Tooltip>
        </>
      )}
    </div>
  );
}

/** What is drawn over and around a card; its parent must not clip, since frames reach past the edges */
export function ProfileCardCosmetics({
  fields,
  client,
}: {
  fields: CardCosmetics | null | undefined;
  client: MudrixClient | null;
}) {
  return (
    <>
      {fields?.profileEffect && <ProfileEffect effect={fields.profileEffect} />}
      {fields?.profileFrame && <ProfileFrame frame={fields.profileFrame} client={client} />}
    </>
  );
}

/** The small profile card: what the popup shows, and what previews of your own profile show */
export function ProfilePopoverCard({
  client,
  fields,
  washColor,
  banner,
  avatar,
  avatarActions,
  name,
  children,
}: {
  client: MudrixClient | null;
  fields: CardCosmetics | null | undefined;
  washColor: string | null | undefined;
  banner: ReactNode;
  avatar: ReactNode;
  avatarActions: ReactNode;
  name: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      <ProfileCardCosmetics fields={fields} client={client} />
      <div
        className={css.popoverInner}
        style={washColor ? ({ '--card-accent': washColor } as CSSProperties) : undefined}
      >
        <div className={css.popoverCoverWrap}>{banner}</div>
        <div className={css.popoverBody}>
          <div className={css.popoverTopRow}>
            <div className={css.popoverAvatarRow}>
              <DecoratedAvatar decoration={fields?.avatarDecoration ?? null} client={client}>
                {avatar}
              </DecoratedAvatar>
              {avatarActions}
            </div>
            {name}
          </div>
          {children}
        </div>
      </div>
    </>
  );
}
