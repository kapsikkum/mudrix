import { useTranslation } from 'react-i18next';
import { ChatCircleIcon, ClockIcon, HardDrivesIcon } from '@phosphor-icons/react';
import { useAtomValue } from 'jotai';
import type { MudrixClient } from '@mudrix/core';
import { Avatar } from '@/app/components/Avatar';
import { Button } from '@/app/components/Button';
import { useBannerGradient } from '@/app/hooks/useBannerGradient';
import {
  useActiveStatus,
  useExtendedProfile,
  useLiveActivities,
} from '@/app/hooks/useExtendedProfile';
import { useImageEdgeColor } from '@/app/hooks/useImageEdgeColor';
import { useProfile } from '@/app/hooks/useProfile';
import { useUserBannerBlob } from '@/app/hooks/useUserBanner';
import { ownPresenceAtom, presenceVisibleAtom } from '@/app/store/atoms';
import * as memberCss from '@/app/features/room/MembersList.css';
import { effectiveDotPresence, type MudrixCosmetics } from '@/util/profileCosmetics';
import { ActivityCards } from './ActivityCards';
import { ListDecoratedAvatar, ListNameplate } from './ListCosmetics';
import { useHomeserverSoftware } from './ProfileCosmetics';
import { ExpandableBio, LocalTime, StatusMessageRow } from './ProfileExtras';
import {
  ProfileAvatarActions,
  ProfileCover,
  ProfileNameSection,
  ProfilePopoverCard,
} from './ProfilePopoverCard';
import * as cardCss from './ProfileCard.css';
import * as popupCss from './UserProfilePopup.css';
import * as css from './ProfilePreview.css';

const NOTHING = () => {};

/**
 * Your profile card as other people see it, and your row in a member list, with `draft` in place
 * of what is saved. Only to look at. `only` draws one of the two, and the card without what is
 * under your name, for where there is little room.
 */
export function ProfilePreview({
  client,
  draft,
  only,
}: {
  client: MudrixClient;
  draft?: Partial<MudrixCosmetics>;
  only?: 'card' | 'row';
}) {
  const { t } = useTranslation();
  const userId = client.userId() ?? '';
  const { data: saved } = useExtendedProfile(client, userId, { urgent: true });
  const fields = saved && { ...saved, ...draft };
  const { profile } = useProfile(client);
  const name = profile?.displayName || userId.split(':')[0].replace('@', '');
  const avatarMxc = profile?.avatarUrl ?? null;
  const { data: bannerSrc } = useUserBannerBlob(client, fields?.bannerMxc);
  const bannerColor = useImageEdgeColor(bannerSrc);
  const gradient = useBannerGradient(client, avatarMxc, name, userId);
  const activities = useLiveActivities(fields?.activities);
  const status = useActiveStatus(fields?.status);
  const software = useHomeserverSoftware(client, userId);
  const showPresence = useAtomValue(presenceVisibleAtom);
  const ownPresence = useAtomValue(ownPresenceAtom);
  const presence = showPresence ? effectiveDotPresence(ownPresence, status?.mode) : undefined;
  const accent = fields?.accent ?? null;

  return (
    <div className={css.preview} inert>
      {only !== 'row' && (
        <div className={css.card} data-framed={fields?.profileFrame ? true : undefined}>
          <ProfilePopoverCard
            client={client}
            fields={fields}
            washColor={bannerColor ?? accent}
            banner={
              <div className={popupCss.popoverBanner}>
                <ProfileCover
                  mxc={fields?.bannerMxc}
                  src={bannerSrc}
                  accent={accent}
                  gradient={gradient}
                />
              </div>
            }
            avatar={
              <div className={popupCss.popoverAvatarWrap}>
                <Avatar
                  name={name}
                  id={userId}
                  mxcUrl={avatarMxc}
                  client={client}
                  size="xl"
                  placeholder="logo"
                  presence={presence}
                />
              </div>
            }
            avatarActions={<ProfileAvatarActions userId={userId} isOwn={false} isIgnored={false} />}
            name={
              <ProfileNameSection
                name={name}
                userId={userId}
                fields={fields}
                status={status}
                software={software}
              />
            }
          >
            {!only && (
              <>
                <ActivityCards activities={activities} />
                {fields?.bio && (
                  <>
                    <strong className={popupCss.notesLabel}>
                      {t('profile.cosmetics.aboutMe')}
                    </strong>
                    <ExpandableBio
                      text={fields.bio}
                      displayName={name}
                      plain
                      open={false}
                      onViewFull={NOTHING}
                      onClose={NOTHING}
                    />
                  </>
                )}
                <div className={popupCss.infoRow}>
                  <span className={popupCss.infoIcon}>
                    <HardDrivesIcon size={14} />
                  </span>
                  <span className={popupCss.infoValue}>
                    {userId.slice(userId.indexOf(':') + 1)}
                  </span>
                </div>
                {fields?.timezone && (
                  <div className={popupCss.infoRow}>
                    <span className={popupCss.infoIcon}>
                      <ClockIcon size={14} />
                    </span>
                    <span className={popupCss.infoValue}>
                      <LocalTime timeZone={fields.timezone} />
                    </span>
                  </div>
                )}
                <StatusMessageRow client={client} userId={userId} />
                <div className={popupCss.primaryRow}>
                  <Button variant="primary" className={popupCss.primaryBtn}>
                    <ChatCircleIcon size={16} />
                    {t('profile.message')}
                  </Button>
                </div>
                <span className={cardCss.viewProfileButton}>{t('profile.viewFullProfile')}</span>
              </>
            )}
          </ProfilePopoverCard>
        </div>
      )}

      {only !== 'card' && (
        <div className={css.memberList}>
          <div className={memberCss.memberRow}>
            <ListNameplate nameplate={fields?.nameplate} client={client} />
            <ListDecoratedAvatar decoration={fields?.avatarDecoration ?? null} client={client}>
              <Avatar
                name={name}
                id={userId}
                mxcUrl={avatarMxc}
                client={client}
                size="sm"
                placeholder="logo"
                presence={presence}
              />
            </ListDecoratedAvatar>
            <span className={memberCss.memberTextColumn}>
              <span className={memberCss.memberName}>{name}</span>
              {status?.text && (
                <span className={memberCss.memberStatus}>
                  {status.emoji && (
                    <span className={memberCss.memberStatusEmoji}>{status.emoji}</span>
                  )}
                  <span className={memberCss.memberStatusText}>{status.text}</span>
                </span>
              )}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
