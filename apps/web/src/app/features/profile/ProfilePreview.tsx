import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { MudrixClient } from '@mudrix/core';
import { Avatar } from '@/app/components/Avatar';
import { useActiveStatus, useExtendedProfile } from '@/app/hooks/useExtendedProfile';
import { useProfile } from '@/app/hooks/useProfile';
import { useUserBannerBlob } from '@/app/hooks/useUserBanner';
import { vars } from '@/theme/vars.css';
import { accentGradient, type MudrixCosmetics } from '@/util/profileCosmetics';
import { formatPronouns } from '@/util/profileFields';
import { DecoratedAvatar, NameplateWrapper, ProfileBadges, StatusPill } from './ProfileCosmetics';
import { ProfileEffect } from './ProfileEffect';
import { ProfileFrame } from './ProfileFrame';
import * as cardCss from './ProfileCard.css';
import * as css from './ProfilePreview.css';

const FALLBACK_BANNER = '#5865f2';

/** Your own profile card, with `draft` in place of what is saved. `compact` leaves the bio out. */
export function ProfilePreview({
  client,
  draft,
  compact = false,
}: {
  client: MudrixClient;
  draft?: Partial<MudrixCosmetics>;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const userId = client.userId() ?? '';
  const { data: fields } = useExtendedProfile(client, userId, { urgent: true });
  const { profile } = useProfile(client);
  const { data: bannerSrc } = useUserBannerBlob(client, fields?.bannerMxc);
  const status = useActiveStatus(fields?.status);
  const { accent, avatarDecoration, profileEffect, nameplate, profileFrame } = {
    accent: null,
    avatarDecoration: null,
    profileEffect: null,
    nameplate: null,
    profileFrame: null,
    ...fields,
    ...draft,
  };
  const localpart = userId.split(':')[0].replace('@', '');
  const displayName = profile?.displayName || localpart;

  return (
    <div
      className={compact ? `${css.card} ${css.compact}` : css.card}
      data-framed={profileFrame ? true : undefined}
      style={
        accent
          ? ({
              '--card-accent': accent,
              borderColor: `color-mix(in srgb, var(--card-accent) 70%, ${vars.color.border})`,
            } as CSSProperties)
          : undefined
      }
    >
      <div className={css.bannerWrap}>
        {bannerSrc ? (
          <img src={bannerSrc} alt="" className={css.banner} />
        ) : (
          <div
            className={css.bannerFallback}
            style={{ background: accent ? accentGradient(accent) : FALLBACK_BANNER }}
          />
        )}
        {accent && <div className={cardCss.coverTint} />}
      </div>

      <div className={css.avatarRow}>
        <DecoratedAvatar decoration={avatarDecoration} client={client}>
          <div className={css.avatarWrap}>
            <Avatar
              name={displayName}
              id={userId}
              mxcUrl={profile?.avatarUrl ?? null}
              client={client}
              size="xl"
              placeholder="logo"
            />
          </div>
        </DecoratedAvatar>
      </div>

      <div className={css.body}>
        <NameplateWrapper nameplate={nameplate} client={client}>
          <span className={css.displayName}>{displayName}</span>
        </NameplateWrapper>
        <span className={css.userId}>@{localpart}</span>
        {fields && fields.pronouns.length > 0 && (
          <span className={css.pronouns}>{formatPronouns(fields.pronouns)}</span>
        )}
        {status && (status.emoji || status.text) && (
          <div style={{ marginTop: '6px', marginBottom: '2px' }}>
            <StatusPill status={status} />
          </div>
        )}
        <ProfileBadges
          userId={userId}
          showMudrix={!!fields?.isMudrixUser}
          floating
          style={{ top: 12, insetInlineEnd: 14 }}
        />
        {!compact && (
          <>
            <div className={css.divider} />
            <span className={css.sectionHeader}>{t('profile.cosmetics.aboutMe')}</span>
            <span className={css.bio}>{fields?.bio || t('profile.cosmetics.bioPlaceholder')}</span>
          </>
        )}
      </div>

      {profileEffect && <ProfileEffect effect={profileEffect} />}
      {profileFrame && <ProfileFrame frame={profileFrame} client={client} />}
    </div>
  );
}
