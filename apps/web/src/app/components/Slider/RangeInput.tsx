import type { CSSProperties, InputHTMLAttributes } from 'react';
import * as css from './RangeInput.css';

interface RangeInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'value' | 'onChange' | 'min' | 'max' | 'step'
> {
  value: number;
  onChange: (value: number) => void;
  max: number;
  min?: number;
  step?: number;
}

/** A range input that reports its value as a number; other props go to the `<input>`. */
export function RangeInput({
  value,
  onChange,
  max,
  min = 0,
  step,
  className,
  style,
  ...rest
}: RangeInputProps) {
  const filled = Math.min(Math.max((value - min) / (max - min), 0), 1);
  return (
    <input
      {...rest}
      type="range"
      className={[css.range, className].filter(Boolean).join(' ')}
      style={{ ...style, '--fill': `${filled * 100}%` } as CSSProperties}
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  );
}
