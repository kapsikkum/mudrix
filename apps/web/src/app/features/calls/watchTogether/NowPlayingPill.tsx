import { useLayoutEffect, useRef, useState } from 'react';
import * as css from './NowPlaying.css';

const MARQUEE_SPEED_PX_S = 30;
const MARQUEE_PAUSE_S = 2;

/** One line of text that slowly scrolls back and forth when it is too long to fit. */
export function Marquee({ text }: { text: string }) {
  const outerRef = useRef<HTMLSpanElement>(null);
  const innerRef = useRef<HTMLSpanElement>(null);
  const [distance, setDistance] = useState(0);

  useLayoutEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    const measure = () => setDistance(Math.max(0, inner.scrollWidth - outer.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(outer);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [text]);

  const scrolling = distance > 0;
  const style = scrolling
    ? ({
        '--marquee-distance': `-${distance}px`,
        '--marquee-duration': `${distance / MARQUEE_SPEED_PX_S + MARQUEE_PAUSE_S * 2}s`,
      } as React.CSSProperties)
    : undefined;

  return (
    <span ref={outerRef} className={scrolling ? css.marqueeScrolling : css.marquee} title={text}>
      <span key={text} ref={innerRef} className={css.marqueeText} style={style}>
        {text}
      </span>
    </span>
  );
}
