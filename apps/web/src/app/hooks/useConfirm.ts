import { useCallback } from 'react';
import { useSetAtom } from 'jotai';
import { confirmModalAtom } from '@/app/store/atoms';

interface ConfirmOptions {
  title: string;
  message: string;
  danger?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
  cancelPrimary?: boolean;
  alert?: boolean;
}

export function useConfirm() {
  const setConfirm = useSetAtom(confirmModalAtom);

  return useCallback(
    ({ title, message, danger, confirmLabel, cancelLabel, cancelPrimary, alert }: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        setConfirm((previous) => {
          // Only one fits on screen; whoever waits for the one it replaces gets a "no"
          previous.resolve?.(false);
          return {
            open: true,
            title,
            message,
            danger,
            confirmLabel,
            cancelLabel,
            cancelPrimary,
            alert,
            resolve,
          };
        });
      }),
    [setConfirm]
  );
}
