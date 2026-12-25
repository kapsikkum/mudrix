import type { ReactNode } from 'react';
import * as css from '../Timeline.css';

let observer: IntersectionObserver | null = null;

/** Media far from the view waits to load, and would pulse all that time without being seen */
function pulseInView(el: HTMLElement | null) {
  if (!el || typeof IntersectionObserver === 'undefined') return undefined;
  observer ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      (target as HTMLElement).style.animationName = isIntersecting ? '' : 'none';
    }
  });
  observer.observe(el);
  return () => observer?.unobserve(el);
}

/** Fills a media box while its picture or video loads */
export function LoadingPulse({ children }: { children?: ReactNode }) {
  return (
    <div ref={pulseInView} className={css.mediaBoxPulse}>
      {children}
    </div>
  );
}
