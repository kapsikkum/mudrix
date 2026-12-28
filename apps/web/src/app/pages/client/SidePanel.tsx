import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtom } from 'jotai';
import { XIcon } from '@phosphor-icons/react';
import { Tooltip } from '@/app/components/Tooltip';
import { PanelResizer } from '@/app/components/PanelResizer/PanelResizer';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { useSwipeDownDismiss } from '@/app/hooks/useSwipeDownDismiss';
import { SIDE_PANEL_OVERLAY_QUERY } from '@/const/breakpoints';
import {
  threadPanelWidthAtom,
  THREAD_PANEL_WIDTH_MIN,
  THREAD_PANEL_WIDTH_MAX,
  THREAD_PANEL_WIDTH_DEFAULT,
} from '@/app/store/atoms';
import * as css from './SidePanel.css';

interface SidePanelProps {
  title: string;
  label?: string;
  icon?: ReactNode;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}

export function SidePanel({ title, label, icon, className, onClose, children }: SidePanelProps) {
  const { t } = useTranslation();
  // Phones and touch tablets: a bottom sheet that a drag down closes.
  const overlay = useMediaQuery(SIDE_PANEL_OVERLAY_QUERY);
  const isDesktop = useMediaQuery('(min-width: 769px)') && !overlay;
  const sheetRef = useRef<HTMLElement>(null);
  useSwipeDownDismiss({ enabled: overlay, sheetRef, onClose });
  const [width, setWidth] = useAtom(threadPanelWidthAtom);

  return (
    <aside
      ref={sheetRef}
      data-side-panel=""
      data-swipe-back="panel"
      data-swipe-drawer={overlay ? undefined : 'right'}
      data-no-swipe={overlay ? true : undefined}
      className={`${css.sidePanel}${className ? ` ${className}` : ''}`}
      aria-label={label ?? title}
      style={isDesktop ? { width: `${width}px` } : undefined}
    >
      {isDesktop && (
        <PanelResizer
          width={width}
          onWidthChange={setWidth}
          defaultWidth={THREAD_PANEL_WIDTH_DEFAULT}
          min={THREAD_PANEL_WIDTH_MIN}
          max={THREAD_PANEL_WIDTH_MAX}
        />
      )}
      <div className={css.sidePanelHeader}>
        {icon}
        <h2 className={css.sidePanelTitle}>{title}</h2>
        <Tooltip content={t('common.close')}>
          <button
            type="button"
            className={css.sidePanelClose}
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <XIcon size={16} />
          </button>
        </Tooltip>
      </div>
      {children}
    </aside>
  );
}
