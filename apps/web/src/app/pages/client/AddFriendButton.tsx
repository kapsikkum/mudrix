import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSetAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import type { MudrixClient } from '@mudrix/core';
import { UserPlusIcon } from '@phosphor-icons/react';
import { recentInvitesAtom, userProfileAtom } from '@/app/store/atoms';
import { Modal } from '@/app/components/Modal';
import { Button } from '@/app/components/Button';
import { UserPickerInput } from '@/app/features/room/UserPickerInput';
import type { UserSuggestion } from '@/app/features/room/useInviteAutocomplete';
import { canOpenProfileFor, typedProfileUserId } from './addFriendSearch';
import * as css from './AddFriendButton.css';

/**
 * "Add friend" for the Home Friends header: opens the shared user search (by Matrix ID or
 * by name, with recents and directory results) and, on picking someone, opens their profile
 * popup anchored to this button. Nothing is sent here — the popup's own Add Friend button
 * runs the consent/confirm and the request, and no DM is created.
 */
export function AddFriendButton({ client }: { client: MudrixClient }) {
  const { t } = useTranslation();
  const setProfile = useSetAtom(userProfileAtom);
  const setRecentInvites = useSetAtom(recentInvitesAtom);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  // The client this search belongs to: an account switch replaces the client object, so a
  // client that is no longer the prop's is the previous account's — close rather than let
  // its suggestions (or its "self") leak into the new account's search.
  const openClientRef = useRef<MudrixClient | null>(null);
  const clientRef = useRef(client);
  clientRef.current = client;

  const myId = client.userId() || null;
  const selfSet = useMemo(() => (myId ? new Set([myId]) : new Set<string>()), [myId]);
  const typedId = typedProfileUserId(query, myId);

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setError(null);
  }, []);

  useEffect(() => {
    if (open && openClientRef.current !== null && openClientRef.current !== client) close();
  }, [client, open, close]);

  const openProfileFor = useCallback(
    (userId: string, picked?: Pick<UserSuggestion, 'displayName' | 'avatarMxc'>) => {
      const currentClient = clientRef.current;
      if (!canOpenProfileFor(userId, currentClient.userId() || null)) {
        setError(t('common.noResults'));
        return;
      }
      if (picked) {
        // Remember them for the shared picker, as the invite and DM searches do.
        setRecentInvites((prev) => {
          const next = prev.filter((u) => u.userId !== userId);
          next.unshift({
            userId,
            displayName: picked.displayName,
            avatarMxc: picked.avatarMxc,
            timestamp: Date.now(),
          });
          return next.slice(0, 20);
        });
      }
      const trigger = buttonRef.current;
      const rect = trigger?.getBoundingClientRect();
      setProfile({
        userId,
        anchorRect: rect
          ? { top: rect.top, left: rect.left, width: rect.width, height: rect.height }
          : {
              top: window.innerHeight / 2,
              left: window.innerWidth / 2,
              width: 1,
              height: 1,
            },
        triggerElement: trigger ?? undefined,
      });
      close();
    },
    [close, setProfile, setRecentInvites, t]
  );

  const handlePick = useCallback(
    (suggestion: UserSuggestion) => {
      openProfileFor(suggestion.userId, suggestion);
    },
    [openProfileFor]
  );

  // Enter (with no suggestion selected) or the footer button: only a full Matrix ID typed
  // by hand may open a profile this way; a bare name must be picked from the results.
  const handleSubmit = useCallback(() => {
    const id = typedProfileUserId(query, clientRef.current.userId() || null);
    if (!id) {
      setError(t('common.noResults'));
      return;
    }
    openProfileFor(id);
  }, [openProfileFor, query, t]);

  const openSearch = () => {
    openClientRef.current = client;
    setQuery('');
    setError(null);
    setOpen(true);
  };

  return (
    <>
      <Button
        ref={buttonRef}
        variant="secondary"
        size="sm"
        aria-label={t('friends.addFriend')}
        onClick={openSearch}
      >
        <UserPlusIcon size={16} />
        <span className={css.label}>{t('friends.addFriend')}</span>
      </Button>
      <Modal
        open={open}
        onClose={close}
        title={t('friends.addFriend')}
        titleIcon={<UserPlusIcon size={18} weight="fill" />}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" disabled={typedId === null} onClick={handleSubmit}>
              {t('friends.addFriend')}
            </Button>
          </>
        }
      >
        {open && (
          <>
            <UserPickerInput
              client={client}
              value={query}
              onValueChange={(value) => {
                setQuery(value);
                setError(null);
              }}
              onPick={handlePick}
              onSubmit={handleSubmit}
              label={t('invite.userId')}
              helperText={t('invite.escapeStages')}
              dropdownHint={t('friends.addFriend')}
              autoFocus
              excludeUserIds={selfSet}
            />
            {error && (
              <p className={css.error} role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </Modal>
    </>
  );
}
