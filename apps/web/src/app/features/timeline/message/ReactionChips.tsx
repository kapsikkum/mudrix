import { useCallback, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { AuthMediaImg } from '@/app/components/AuthMediaImg';
import { Tooltip } from '@/app/components/Tooltip';
import { emojiToShortcode } from '@/app/features/timeline/emojiData';
import { useImagePacksContext, type ImagePackImage } from '@/app/hooks/useImagePacks';
import type { ReactionSender } from './reactions';
import { formatReactorNames } from './reactorNames';
import { ReactorsSheet } from './ReactorsSheet';
import { ReactionDetails } from './ReactionDetails';
import * as reactionDetailsCss from './ReactionDetails.css';
import * as css from '../Timeline.css';

function findMxcShortcode(packs: Map<string, ImagePackImage>, mxcUrl: string): string | null {
  for (const [shortcode, img] of packs) {
    if (img.url === mxcUrl) return shortcode;
  }
  return null;
}

function wrapShortcode(value: string | null | undefined): string | null {
  if (!value) return null;
  return value.startsWith(':') ? value : `:${value}:`;
}

export interface ReactionChip {
  key: string;
  count: number;
  isOwn: boolean;
  shortcode?: string;
}

interface ReactionChipsProps {
  client: MatrixClient;
  reactions: ReactionChip[];
  sendersOf: (key: string) => ReactionSender[];
  canReact: boolean;
  onToggle: (key: string) => void;
  className?: string;
  /** Shown after the chips, like the button that adds a reaction */
  children?: ReactNode;
}

/** The reactions of one message, most used first: a click adds or takes back the user's own. */
export function ReactionChips({
  client,
  reactions,
  sendersOf,
  canReact,
  onToggle,
  className,
  children,
}: ReactionChipsProps) {
  const { t, i18n } = useTranslation();
  const imagePacks = useImagePacksContext();

  const [failedReactions, setFailedReactions] = useState<Set<string>>(new Set());
  const markFailed = useCallback((key: string) => {
    setFailedReactions((prev) => new Set(prev).add(key));
  }, []);

  const renderReactionKey = (key: string) => {
    if (failedReactions.has(key)) return <>{key}</>;
    const pack = imagePacks.get(key.replace(/^:/, '').replace(/:$/, ''));
    const imgUrl = pack?.url ?? (key.startsWith('mxc://') ? key : null);
    if (!imgUrl) return <>{key}</>;
    return (
      <AuthMediaImg
        client={client}
        mxcUrl={imgUrl}
        alt={key}
        className={css.reactionImg}
        onError={() => markFailed(key)}
      />
    );
  };

  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!canReact) return;
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-reaction-key]');
    if (btn?.dataset.reactionKey) onToggle(btn.dataset.reactionKey);
  };

  // Touch: a long press on a reaction chip lists who reacted instead of opening the message menu.
  const [reactors, setReactors] = useState<{ key: string; anchor: HTMLElement } | null>(null);
  const reactorsAnchorRef = useRef<HTMLElement | null>(null);
  reactorsAnchorRef.current = reactors?.anchor ?? null;
  const handleContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    if (!window.matchMedia('(pointer: coarse)').matches) return;
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-reaction-key]');
    if (!btn?.dataset.reactionKey) return;
    e.preventDefault();
    e.stopPropagation();
    setReactors({ key: btn.dataset.reactionKey, anchor: btn });
  };

  return (
    <div
      className={className ? `${css.reactionsBar} ${className}` : css.reactionsBar}
      role="group"
      aria-label={t('timeline.reactions')}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
    >
      {[...reactions]
        .sort((a, b) => b.count - a.count)
        .map((r) => {
          const shortcode =
            wrapShortcode(r.shortcode) ??
            emojiToShortcode(r.key) ??
            wrapShortcode(
              r.key.startsWith('mxc://') ? findMxcShortcode(imagePacks, r.key) : null
            ) ??
            r.key;
          const senders = sendersOf(r.key);
          return (
            <Tooltip
              key={r.key}
              interactive
              placement="top"
              className={reactionDetailsCss.tooltip}
              content={
                <ReactionDetails
                  client={client}
                  emoji={
                    shortcode === r.key && !r.key.startsWith('mxc://')
                      ? null
                      : renderReactionKey(r.key)
                  }
                  shortcode={shortcode}
                  senders={senders}
                />
              }
            >
              <button
                type="button"
                data-reaction-key={r.key}
                data-own={r.isOwn}
                className={r.isOwn ? css.reactionChipOwn : css.reactionChip}
                aria-label={t('timeline.reactedWith', {
                  emoji: shortcode,
                  names: formatReactorNames(
                    senders.map((s) => s.name),
                    i18n.language,
                    t
                  ),
                  count: senders.length,
                })}
              >
                {renderReactionKey(r.key)}
                <span className={css.reactionCount}>{r.count}</span>
              </button>
            </Tooltip>
          );
        })}
      {children}
      {reactors && (
        <ReactorsSheet
          anchorRef={reactorsAnchorRef}
          client={client}
          senders={sendersOf(reactors.key)}
          emoji={renderReactionKey(reactors.key)}
          onClose={() => setReactors(null)}
        />
      )}
    </div>
  );
}
