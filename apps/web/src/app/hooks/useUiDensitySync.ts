import { useEffect, useMemo } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { sidebarZoomAtom, touchUiAtom } from '@/app/store/atoms';
import {
  DEFAULT_SIDEBAR_ZOOM,
  DESKTOP_SIZES,
  SIDEBAR_ZOOM_VAR,
  TOUCH_FIRST_QUERY,
  TOUCH_SIZES,
  isSidebarZoom,
  uiSizeVarName,
  type UiSizes,
} from '@/theme/uiDensity';
import { useMediaQuery } from './useMediaQuery';

export function useTouchUi(): boolean {
  return useAtomValue(touchUiAtom);
}

function useSidebarScale(): number {
  const zoom = useAtomValue(sidebarZoomAtom);
  return (isSidebarZoom(zoom) ? zoom : DEFAULT_SIDEBAR_ZOOM) / 100;
}

/** Row sizes for the virtualised sidebar lists, scaled by the sidebar zoom. */
export function useUiDensitySizes(): UiSizes {
  const base = useTouchUi() ? TOUCH_SIZES : DESKTOP_SIZES;
  const scale = useSidebarScale();
  return useMemo(() => {
    const scaled = { ...base };
    for (const key of Object.keys(scaled) as (keyof UiSizes)[]) {
      if (key !== 'spaceGap') scaled[key] = Math.round(base[key] * scale);
    }
    return scaled;
  }, [base, scale]);
}

export function useUiDensitySync(): void {
  const isMobile = useMediaQuery('(max-width: 768px)');
  // A narrow desktop window is not a phone: only pick the touch sizes when the primary pointer is a
  // finger, or resizing the window would cram a 48px avatar into a short row.
  const coarsePointer = useMediaQuery(TOUCH_FIRST_QUERY);
  const touch = isMobile && coarsePointer;
  const setTouch = useSetAtom(touchUiAtom);
  const scale = useSidebarScale();

  useEffect(() => {
    setTouch(touch);
    const root = document.documentElement;
    root.dataset.uiScale = touch ? 'touch' : 'desktop';
    // The CSS sizes stay unscaled: the rows carry `zoom`, which scales them to match.
    for (const [key, value] of Object.entries(touch ? TOUCH_SIZES : DESKTOP_SIZES)) {
      root.style.setProperty(uiSizeVarName(key as keyof UiSizes), `${value}px`);
    }
  }, [touch, setTouch]);

  useEffect(() => {
    document.documentElement.style.setProperty(SIDEBAR_ZOOM_VAR, String(scale));
  }, [scale]);
}
