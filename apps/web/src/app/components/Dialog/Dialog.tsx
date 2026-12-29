import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { XIcon, CaretDownIcon } from '@phosphor-icons/react';
import { vars } from '@/theme/vars.css';
import { hasMoreBelow } from './scrollAffordance';
import { FocusTrap } from 'focus-trap-react';
import { IconButton } from '@/app/components/Button';
import { useBackToClose } from '@/app/hooks/useBackToClose';
import { useEscape } from '@/app/hooks/useEscape';
import { usePortalContainer } from '@/app/components/PortalContainer';
import * as css from './Dialog.css';

export type DialogSize = 'sm' | 'md' | 'lg' | 'xl';

function isEditableField(el: Element | null): el is HTMLElement {
  if (!el) return false;
  if (el instanceof HTMLInputElement) return el.type !== 'hidden' && !el.disabled && !el.readOnly;
  if (el instanceof HTMLTextAreaElement) return !el.disabled && !el.readOnly;
  if (el instanceof HTMLSelectElement) return !el.disabled;
  return false;
}

interface DialogProps {
  open: boolean;
  onClose?: () => void;
  title?: string;
  subtitle?: React.ReactNode;
  titleIcon?: React.ReactNode;
  size?: DialogSize;
  zIndex?: number;
  surface?: 'secondary' | 'primary';
  fullscreenOnMobile?: boolean;
  swipeBack?: boolean;
  maxWidth?: string;
  height?: string;
  ariaLabel?: string;
  className?: string;
  overlayClassName?: string;
  bodyClassName?: string;
  footerClassName?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** Floats beside the panel, for something to look at while using it; takes no room while empty */
  aside?: React.ReactNode;
}

export function Dialog({
  open,
  onClose,
  title,
  subtitle,
  titleIcon,
  size = 'md',
  zIndex,
  surface = 'secondary',
  fullscreenOnMobile,
  swipeBack = false,
  maxWidth,
  height,
  className,
  overlayClassName,
  bodyClassName,
  footerClassName,
  ariaLabel,
  children,
  footer,
  aside,
}: DialogProps) {
  const { t } = useTranslation();
  const generatedTitleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pressedOnOverlay = useRef(false);
  // Whether the body hides more below the fold, for the fade affordance under it.
  const [moreBelow, setMoreBelow] = useState(false);
  // The back button or an edge swipe closes the dialog instead of leaving the page behind it.
  useBackToClose(open && !!onClose, () => onCloseRef.current?.());

  const rendered = open;
  const portalContainer = usePortalContainer();
  const doc = portalContainer.ownerDocument;

  useEscape(open, onClose, doc);

  useEffect(() => {
    if (!rendered) return;
    const prev = doc.body.style.overflow;
    doc.body.style.overflow = 'hidden';
    return () => {
      doc.body.style.overflow = prev;
    };
  }, [rendered, doc]);

  useEffect(() => {
    if (!rendered) return;
    let disposed = false;
    let disarmed = false;
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const root = panelRef.current;

    const disarm = () => {
      disarmed = true;
    };

    const focusAutofocus = () => {
      if (disposed || disarmed || !root || !root.isConnected) return;
      const el = root.querySelector<HTMLElement>('[data-dialog-autofocus]');
      if (!isEditableField(el)) return;
      const active = doc.activeElement;
      if (active === el) return;
      if (active instanceof HTMLElement && root.contains(active)) return;
      el.focus();
    };

    focusAutofocus();
    raf = requestAnimationFrame(focusAutofocus);
    timer = setTimeout(focusAutofocus, 50);

    const observer = new MutationObserver(focusAutofocus);
    if (root) {
      observer.observe(root, { childList: true, subtree: true });
      root.addEventListener('pointerdown', disarm, true);
      root.addEventListener('keydown', disarm, true);
    }
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      observer.disconnect();
      if (root) {
        root.removeEventListener('pointerdown', disarm, true);
        root.removeEventListener('keydown', disarm, true);
      }
    };
  }, [rendered, doc]);

  useEffect(() => {
    if (!rendered) return undefined;
    const body = bodyRef.current;
    if (!body) return undefined;
    const update = () => setMoreBelow(hasMoreBelow(body));
    update();
    const frame = requestAnimationFrame(update);
    const timer = setTimeout(update, 100);
    body.addEventListener('scroll', update, { passive: true });
    body.addEventListener('load', update, true);
    window.addEventListener('resize', update);
    const observer = new MutationObserver(update);
    observer.observe(body, { childList: true, subtree: true, attributes: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(body);
    if (panelRef.current && ro) ro.observe(panelRef.current);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      body.removeEventListener('scroll', update);
      body.removeEventListener('load', update, true);
      window.removeEventListener('resize', update);
      observer.disconnect();
      ro?.disconnect();
    };
  }, [rendered]);

  if (!rendered) return null;

  const titleId = title ? `dialog-title-${generatedTitleId}` : undefined;

  const titleEl = (
    <span className={css.title} id={titleId}>
      {titleIcon && <span className={css.titleIcon}>{titleIcon}</span>}
      {title}
    </span>
  );

  const sizeClass = css.sizes[size];
  const surfaceClass = surface === 'primary' ? css.panelPrimary : undefined;
  const fullscreenClass = fullscreenOnMobile ? css.panelFullscreenMobile : undefined;
  const panelStyle: React.CSSProperties = {};
  if (maxWidth) panelStyle.maxWidth = maxWidth;
  if (height) panelStyle.height = height;

  const panel = (
    <div
      ref={panelRef}
      className={[css.panel, sizeClass, surfaceClass, fullscreenClass, className]
        .filter(Boolean)
        .join(' ')}
      style={panelStyle}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-label={title ? undefined : ariaLabel}
      tabIndex={-1}
      onClick={(e) => e.stopPropagation()}
    >
      {title && (
        <div className={css.header}>
          {subtitle ? (
            <div className={css.titleGroup}>
              {titleEl}
              <span className={css.subtitle}>{subtitle}</span>
            </div>
          ) : (
            titleEl
          )}
          {onClose && (
            <IconButton size="sm" onClick={onClose} aria-label={t('common.close')}>
              <XIcon size={16} />
            </IconButton>
          )}
        </div>
      )}

      <div className={css.bodyWrap}>
        <div ref={bodyRef} className={`${css.body}${bodyClassName ? ` ${bodyClassName}` : ''}`}>
          {children}
        </div>
        {moreBelow && (
          <>
            <div
              className={css.scrollFade}
              style={{
                background: `linear-gradient(to bottom, transparent, ${
                  surface === 'primary' ? vars.color.bgPrimary : vars.color.bgSecondary
                })`,
              }}
              aria-hidden="true"
            >
              <CaretDownIcon size={16} />
            </div>
            <span className={css.visuallyHidden} role="status">
              {t('common.scrollForMore')}
            </span>
          </>
        )}
      </div>

      {footer && (
        <div className={`${css.footer}${footerClassName ? ` ${footerClassName}` : ''}`}>
          {footer}
        </div>
      )}
    </div>
  );

  const overlay = (
    <div
      className={`${css.overlay}${overlayClassName ? ` ${overlayClassName}` : ''}`}
      style={zIndex !== undefined ? { zIndex } : undefined}
      role="presentation"
      data-swipe-back={swipeBack ? 'panel' : undefined}
      onPointerDown={(e) => {
        pressedOnOverlay.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        // Dragging a text selection out of the dialog ends on the overlay, which counts as a click
        // there; only a press that also began on the overlay closes it.
        const pressed = pressedOnOverlay.current;
        pressedOnOverlay.current = false;
        if (pressed && e.target === e.currentTarget) onCloseRef.current?.();
      }}
    >
      <FocusTrap
        active={rendered}
        focusTrapOptions={{
          initialFocus: () => {
            const root = panelRef.current;
            const el = root?.querySelector<HTMLElement>('[data-dialog-autofocus]') ?? null;
            return isEditableField(el) ? el : false;
          },
          fallbackFocus: () => panelRef.current ?? doc.body,
          document: doc,
          escapeDeactivates: false,
          allowOutsideClick: true,
        }}
      >
        {aside === undefined ? (
          panel
        ) : (
          <div className={css.withAside}>
            {panel}
            {aside}
          </div>
        )}
      </FocusTrap>
    </div>
  );

  return createPortal(overlay, portalContainer);
}
