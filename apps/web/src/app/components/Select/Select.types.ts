import type { ReactNode } from 'react';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
  /** Options with the same group next to each other are listed under one heading. */
  group?: string;
  /** Shown before the label in the list */
  icon?: ReactNode;
  /** Muted text after the label */
  hint?: string;
  /** Colour of the label in the list */
  color?: string;
}
