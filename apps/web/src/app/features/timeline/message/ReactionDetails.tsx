import type { ReactNode } from 'react';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { Avatar } from '@/app/components/Avatar';
import type { ReactionSender } from './reactions';
import * as css from './ReactionDetails.css';

interface ReactionDetailsProps {
  client: MatrixClient;
  /** The reaction drawn large (emoji or custom image); null when the shortcode already is it. */
  emoji: ReactNode | null;
  shortcode: string;
  senders: ReactionSender[];
}

/** The hover card on a reaction chip: the reaction, its shortcode and everyone who reacted. */
export function ReactionDetails({ client, emoji, shortcode, senders }: ReactionDetailsProps) {
  return (
    <div className={css.details}>
      <div className={css.header}>
        {emoji && <span className={css.emoji}>{emoji}</span>}
        <span className={css.shortcode} title={shortcode}>
          {shortcode}
        </span>
      </div>
      <ul className={css.list}>
        {senders.map((s) => (
          <li key={s.userId} className={css.row}>
            <Avatar name={s.name} id={s.userId} mxcUrl={s.avatarMxc} client={client} size="sm" />
            <span className={css.name} title={s.name}>
              {s.name}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
