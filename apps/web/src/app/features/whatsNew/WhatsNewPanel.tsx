import { useId, useMemo } from 'react';
import { useAtom, useSetAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import { CaretDownIcon, NewspaperIcon } from '@phosphor-icons/react';
import { Button } from '@/app/components/Button';
import { whatsNewOpenAtom, whatsNewPanelStateAtom, whatsNewSeenAtom } from '@/app/store/atoms';
import { latestWhatsNew } from './whatsNew';
import { isWhatsNewUnread, noteHighlights, resolveWhatsNewExpanded } from './whatsNewPanelState';
import * as css from './WhatsNewPanel.css';

export type WhatsNewPanelVariant = 'footer' | 'home';

/**
 * What's new as a collapsible footer. Above 768px it sits below the scrolling Active now list;
 * at 768px and below that column is hidden, so HomeWelcome renders the same panel at the end of
 * Home instead (the home variant hides itself above 768px, so only one is ever visible).
 * Expanding it by hand and Read all mark the version seen; the automatic open for a new version
 * only derives the expanded state and writes nothing.
 */
export function WhatsNewPanel({ variant }: { variant: WhatsNewPanelVariant }) {
  const { t, i18n } = useTranslation();
  const [seen, setSeen] = useAtom(whatsNewSeenAtom);
  const [stored, setStored] = useAtom(whatsNewPanelStateAtom);
  const setWhatsNewOpen = useSetAtom(whatsNewOpenAtom);
  const uid = useId().replace(/:/g, '');
  const titleId = `whatsnew-title-${uid}`;
  const bodyId = `whatsnew-body-${uid}`;

  const entry = useMemo(() => latestWhatsNew(i18n.language), [i18n.language]);
  const highlights = useMemo(() => (entry ? noteHighlights(entry.markdown) : []), [entry]);

  if (!entry) return null;

  const expanded = resolveWhatsNewExpanded(stored, entry.version);
  // The footer opens upward from the bottom of the sidebar; Home opens downward.
  const pointsUp = variant === 'footer' ? !expanded : expanded;
  const unread = isWhatsNewUnread(seen, entry.version);

  const toggle = () => {
    const next = !expanded;
    setStored({ version: entry.version, expanded: next });
    if (next) setSeen(entry.version);
  };

  const readAll = () => {
    setSeen(entry.version);
    setWhatsNewOpen(true);
  };

  return (
    <section className={variant === 'footer' ? css.footer : css.home} aria-labelledby={titleId}>
      <h2 className={css.heading}>
        <button
          type="button"
          className={css.headerButton}
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={toggle}
        >
          <span className={css.headerIcon} aria-hidden>
            <NewspaperIcon size={16} />
          </span>
          <span id={titleId} className={css.title}>
            {t('timeline.home.whatsNewHeading')}
          </span>
          {unread && (
            <>
              <span className={css.unreadDot} aria-hidden />
              <span className={css.srOnly}>{t('whatsNew.unread')}</span>
            </>
          )}
          <span className={css.version}>{entry.version}</span>
          <CaretDownIcon size={16} className={pointsUp ? css.chevronUp : css.chevron} aria-hidden />
        </button>
      </h2>
      <div id={bodyId} className={expanded ? css.bodyOpen : css.body}>
        <div className={css.clip}>
          {highlights.length > 0 && (
            <ul className={expanded ? css.notesOpen : css.notes}>
              {highlights.map(({ title, text }) => (
                <li key={`${title}${text}`} className={css.note}>
                  {title && <span className={css.noteTitle}>{title}</span>}
                  <span className={css.noteText}>{text}</span>
                </li>
              ))}
            </ul>
          )}
          <Button size="sm" variant="secondary" className={css.readAll} onClick={readAll}>
            {t('timeline.home.readAll')}
          </Button>
        </div>
      </div>
    </section>
  );
}
