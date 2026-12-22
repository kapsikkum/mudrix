import { useEffect, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtom, type PrimitiveAtom } from 'jotai';
import { useToast } from '@/app/hooks/useToast';

/**
 * A big dialog whose code is fetched when it is first opened. `openAtom` is what the dialog itself
 * opens on; `closed` is put back when the code can't be fetched, so the next click tries again.
 */
export function lazyModal<T>(
  openAtom: PrimitiveAtom<T>,
  closed: T,
  load: () => Promise<ComponentType>
): ComponentType {
  return function LazyModal() {
    const { t } = useTranslation();
    const toast = useToast();
    const [value, setValue] = useAtom(openAtom);
    const [Modal, setModal] = useState<ComponentType | null>(null);
    const wanted = Boolean(value) && !Modal;

    useEffect(() => {
      if (!wanted) return undefined;
      let cancelled = false;
      load().then(
        (component) => {
          if (!cancelled) setModal(() => component);
        },
        () => {
          if (cancelled) return;
          setValue(closed);
          toast.error(t('common.loadPartFailed'));
        }
      );
      return () => {
        cancelled = true;
      };
    }, [wanted, setValue, toast, t]);

    return Modal && <Modal />;
  };
}
