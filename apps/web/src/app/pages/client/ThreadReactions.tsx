import { useEffect, useRef } from 'react';
import { useAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SmileyIcon } from '@phosphor-icons/react';
import type { Member, MudrixClient, Reaction } from '@mudrix/core';
import { ReactionChips } from '@/app/features/timeline/message/ReactionChips';
import { useNearViewport } from '@/app/features/timeline/message/nearViewport';
import { emojiPickerAtom } from '@/app/store/atoms/ui';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import { formatUserId } from '@/util/matrix';
import { withOwnReaction } from './threadReactionState';
import * as css from './ThreadListPanel.css';

const reactionsKey = (roomId: string, rootEventId?: string) =>
  rootEventId ? ['messageReactions', roomId, rootEventId] : ['messageReactions', roomId];

const REDACTION_REFRESH_MS = 1000;

/** Keeps the reactions in the thread list in step with the chat. */
export function useThreadReactionUpdates(client: MudrixClient, roomId: string): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reacted = client.watchReactions((event) => {
      if (event.roomId !== roomId) return;
      void queryClient.invalidateQueries({ queryKey: reactionsKey(roomId, event.eventId) });
    });
    // A redaction names the reaction, not its message: any message with reactions may have lost it
    const redacted = client.watchRedactions((event) => {
      if (event.roomId !== roomId) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        void queryClient.invalidateQueries({
          queryKey: reactionsKey(roomId),
          predicate: (query) => (query.state.data as Reaction[] | undefined)?.length !== 0,
        });
      }, REDACTION_REFRESH_MS);
    });
    return () => {
      clearTimeout(timer);
      reacted.cancel();
      redacted.cancel();
    };
  }, [client, roomId, queryClient]);
}

/** Adds or takes back the user's reaction on a thread's first message. */
export function useThreadReact(client: MudrixClient, roomId: string) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const pendingRef = useRef(new Set<string>());

  return async (rootEventId: string, key: string) => {
    const pending = `${rootEventId}|${key}`;
    if (pendingRef.current.has(pending)) return;
    pendingRef.current.add(pending);
    const queryKey = reactionsKey(roomId, rootEventId);
    try {
      const current =
        queryClient.getQueryData<Reaction[]>(queryKey) ??
        (await client.messageReactions(roomId, rootEventId));
      const on = !current.some((r) => r.key === key && r.mine);
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<Reaction[]>(queryKey, (shown) =>
        withOwnReaction(shown ?? current, key, on, client.userId() ?? '')
      );
      await client.setMessageReaction(roomId, rootEventId, key, on);
    } catch (err) {
      toast.error(t('timeline.reactFailedShort', { error: getErrorMessage(err) }));
      void queryClient.invalidateQueries({ queryKey });
    } finally {
      pendingRef.current.delete(pending);
    }
  };
}

interface ThreadReactionsProps {
  client: MudrixClient;
  roomId: string;
  rootEventId: string;
  canReact: boolean;
  memberById: Map<string, Member>;
  onToggle: (key: string) => void;
}

/** The reactions of a thread's first message, loaded once its row comes near. */
export function ThreadReactions({
  client,
  roomId,
  rootEventId,
  canReact,
  memberById,
  onToggle,
}: ThreadReactionsProps) {
  const ref = useRef<HTMLDivElement>(null);
  const near = useNearViewport(ref, true);
  const { data: reactions = [] } = useQuery({
    queryKey: reactionsKey(roomId, rootEventId),
    queryFn: () => client.messageReactions(roomId, rootEventId),
    enabled: near,
    staleTime: 0,
    retry: false,
  });

  return (
    // The row opens the thread on a click, also for clicks in the popovers of the chips
    <div ref={ref} className={css.threadReactions} onClick={(e) => e.stopPropagation()}>
      {reactions.length > 0 && (
        <ReactionChips
          client={client}
          reactions={reactions.map((r) => ({ key: r.key, count: r.count, isOwn: r.mine }))}
          sendersOf={(key) =>
            (reactions.find((r) => r.key === key)?.senders ?? []).map((userId) => {
              const member = memberById.get(userId);
              return {
                userId,
                name: member?.displayName ?? formatUserId(userId),
                avatarMxc: member?.avatarUrl ?? null,
              };
            })
          }
          canReact={canReact}
          onToggle={onToggle}
        />
      )}
    </div>
  );
}

interface AddThreadReactionProps {
  client: MudrixClient;
  roomId: string;
  onPick: (key: string) => void;
}

export function AddThreadReaction({ client, roomId, onPick }: AddThreadReactionProps) {
  const { t } = useTranslation();
  const [picker, setPicker] = useAtom(emojiPickerAtom);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <button
      ref={ref}
      type="button"
      className={css.addReactionButton}
      data-open={picker?.anchor != null && picker.anchor === ref.current}
      aria-label={t('timeline.react')}
      onClick={(e) => {
        e.stopPropagation();
        const { x, y, width, height } = e.currentTarget.getBoundingClientRect();
        setPicker({
          anchor: e.currentTarget,
          anchorRect: { x, y, width, height },
          client,
          roomId,
          onPick: (emoji, mxcUrl) => onPick(mxcUrl ?? emoji),
        });
      }}
    >
      <SmileyIcon size={16} />
    </button>
  );
}
