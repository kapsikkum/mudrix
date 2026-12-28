import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { LinkSimpleIcon } from '@phosphor-icons/react';
import { ArrowSquareOutIcon } from '@/app/components/icons/directional';
import { isDesktop } from '@/bridge/desktop';
import { parseMatrixToUrl } from '@/util/matrixTo';
import { contextMenuLink, externalLinkHref } from '@/util/linkContextMenu';
import { anchorFromMouseEvent, useContextMenu } from './useContextMenu';

/**
 * On the desktop app a right-click on a link offers Open and Copy link address only, instead of
 * the message menu around it: the webview has no browser menu of its own to fall back on.
 * The listener runs in the capture phase, so the click never reaches the message's handler.
 * On the web this stays out of the way and the browser's menu keeps the right-click.
 */
export function useLinkContextMenu(): void {
  const { t } = useTranslation();
  const { openContextMenuAt } = useContextMenu();

  useEffect(() => {
    if (!isDesktop) return;
    const onContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented || !(e.target instanceof Element)) return;
      const link = contextMenuLink<HTMLAnchorElement>(
        e.target,
        (href) => externalLinkHref(href) !== null
      );
      if (!link) return;
      e.preventDefault();
      e.stopPropagation();
      openContextMenuAt(
        [
          {
            label: parseMatrixToUrl(link.href) ? t('common.open') : t('room.widgets.openInBrowser'),
            icon: <ArrowSquareOutIcon size={14} />,
            onClick: () => link.click(),
          },
          {
            label: t('timeline.copyLinkAddress'),
            icon: <LinkSimpleIcon size={14} />,
            onClick: () => void navigator.clipboard.writeText(link.href).catch(() => {}),
          },
        ],
        anchorFromMouseEvent(e, link),
        link
      );
    };
    document.addEventListener('contextmenu', onContextMenu, true);
    return () => document.removeEventListener('contextmenu', onContextMenu, true);
  }, [t, openContextMenuAt]);
}
