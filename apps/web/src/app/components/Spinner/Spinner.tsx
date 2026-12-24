import type { HTMLAttributes } from 'react';
import * as css from './Spinner.css';

export type SpinnerSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export type SpinnerTone = 'accent' | 'warning' | 'muted' | 'inverse';

interface SpinnerProps extends HTMLAttributes<HTMLSpanElement> {
  size?: SpinnerSize;
  /** The colour of the moving arc; `inverse` is for spinners on an accent or dark fill */
  tone?: SpinnerTone;
  centered?: boolean;
}

export function Spinner({
  size = 'md',
  tone = 'accent',
  centered = false,
  className,
  ...rest
}: SpinnerProps) {
  const spinner = (
    <span
      className={[css.sizes[size], css.tones[tone], className].filter(Boolean).join(' ')}
      {...rest}
    />
  );
  if (centered) return <div className={css.wrap}>{spinner}</div>;
  return spinner;
}

export function SpinnerOverlay({ size = 'lg' }: { size?: SpinnerSize }) {
  return (
    <div className={css.overlay}>
      <Spinner size={size} />
    </div>
  );
}
