import { useEffect, useMemo } from 'react';
import { useAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { GithubLogoIcon, GlobeSimpleIcon } from '@phosphor-icons/react';
import { Dialog } from '@/app/components/Dialog/Dialog';
import { Tooltip } from '@/app/components/Tooltip';
import { whatsNewOpenAtom, whatsNewSeenAtom } from '@/app/store/atoms';
import { useSyncReady } from '@/app/hooks/useSync';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { SOURCE_URL } from '@/const/links';
import { parseMatrixToUrl } from '@/util/matrixTo';
import { latestWhatsNew } from './whatsNew';
import { isWhatsNewAutoOpen } from './whatsNewPanelState';
import * as css from './WhatsNewModal.css';
import { ArrowSquareOutIcon } from '@/app/components/icons/directional';

const CHANGELOG_URL = `${SOURCE_URL}/releases`;

function formatDate(date: string, language: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const [, y, m, d] = match;
  return new Intl.DateTimeFormat(language, { dateStyle: 'long' }).format(
    new Date(Number(y), Number(m) - 1, Number(d))
  );
}

export function WhatsNewModal() {
  const { t, i18n } = useTranslation();
  const syncReady = useSyncReady();
  const isNarrow = useMediaQuery('(max-width: 768px)');
  const [openedManually, setOpenedManually] = useAtom(whatsNewOpenAtom);
  const [seen, setSeen] = useAtom(whatsNewSeenAtom);

  const entry = useMemo(() => latestWhatsNew(i18n.language), [i18n.language]);
  const html = useMemo(
    () => (entry ? DOMPurify.sanitize(marked.parse(entry.markdown, { async: false })) : ''),
    [entry]
  );

  // Someone who has only just signed in here has no older version to compare with.
  const version = entry?.version;
  useEffect(() => {
    if (syncReady && seen === null && version) setSeen(version);
  }, [syncReady, seen, version, setSeen]);

  if (!entry) return null;
  // The panel on wide screens replaces this dialog: there the unread dot shows instead, and the
  // dialog only opens when asked. At 768px and below there is no panel column, so keep the
  // automatic dialog. Resizing across the breakpoint re-derives this without marking it seen.
  const open =
    openedManually ||
    (syncReady && isWhatsNewAutoOpen({ seen, version: entry.version, isNarrow }));
  const date = entry.date && formatDate(entry.date, i18n.language);

  const close = () => {
    setSeen(entry.version);
    setOpenedManually(false);
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const href = (e.target as Element).closest('a')?.getAttribute('href');
    if (!href) return;
    if (parseMatrixToUrl(href)) {
      close();
      return;
    }
    e.preventDefault();
    if (/^https?:\/\//.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
  };

  const socials = [
    { href: SOURCE_URL, label: 'GitHub', icon: <GithubLogoIcon size={18} /> },
    // The package homepage is the repository by default, so only add the website link when it
    // points somewhere else. Two links with the same href also gave React duplicate keys.
    ...(import.meta.env.APP_HOME_URL && import.meta.env.APP_HOME_URL !== SOURCE_URL
      ? [
          {
            href: import.meta.env.APP_HOME_URL,
            label: t('whatsNew.website'),
            icon: <GlobeSimpleIcon size={18} />,
          },
        ]
      : []),
  ];

  return (
    <Dialog
      open={open}
      onClose={close}
      size="lg"
      title={t('whatsNew.title')}
      subtitle={
        date
          ? t('whatsNew.dateVersion', { date, version: entry.version })
          : t('whatsNew.version', { version: entry.version })
      }
      bodyClassName={css.scroll}
      footerClassName={css.footer}
      footer={
        <>
          <div className={css.socials}>
            {socials.map((s) => (
              <Tooltip key={s.label} content={s.label}>
                <a
                  className={css.social}
                  href={s.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={s.label}
                >
                  {s.icon}
                </a>
              </Tooltip>
            ))}
          </div>
          <a
            className={css.changelogLink}
            href={CHANGELOG_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('whatsNew.fullChangelog')}
            <ArrowSquareOutIcon size={14} />
          </a>
        </>
      }
    >
      <div className={css.body} onClick={handleClick} dangerouslySetInnerHTML={{ __html: html }} />
    </Dialog>
  );
}
