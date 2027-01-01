import { useCallback } from 'react';
import { useSetAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import { errorDialogAtom } from '@/app/store/atoms';
import { friendlyError, type ErrorContext } from '@/util/error';

export interface ErrorDialogOptions {
  title?: string;
  message: string;
  details?: string;
  buttonLabel?: string;
}

export interface ShowErrorFromOptions {
  title?: string;
  context?: ErrorContext;
  buttonLabel?: string;
  /** Called immediately when the error is a permission/fatal failure (e.g. close the modal behind it) */
  onPermissionOrFatal?: () => void;
}

export function useErrorDialog() {
  const { t } = useTranslation();
  const setErrorDialog = useSetAtom(errorDialogAtom);

  const showError = useCallback(
    ({ title, message, details, buttonLabel }: ErrorDialogOptions) =>
      new Promise<void>((resolve) => {
        setErrorDialog((previous) => {
          previous.resolve?.();
          return {
            open: true,
            title: title ?? t('errors.title'),
            message,
            details,
            buttonLabel,
            resolve,
          };
        });
      }),
    [setErrorDialog, t]
  );

  const showErrorFrom = useCallback(
    (error: unknown, options: ShowErrorFromOptions = {}) => {
      const parsed = friendlyError(error, options.context ?? 'generic');
      if (parsed.isPermissionOrFatal) {
        options.onPermissionOrFatal?.();
      }
      return showError({
        title: options.title,
        message: parsed.message,
        details: parsed.raw && parsed.raw !== parsed.message ? parsed.raw : undefined,
        buttonLabel: options.buttonLabel,
      });
    },
    [showError]
  );

  return { showError, showErrorFrom };
}
