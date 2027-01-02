import { useLayoutEffect, useMemo } from 'react';
import { useStore, type WritableAtom } from 'jotai';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  closedNavCategoriesAtom,
  currentSpaceIdAtom,
  lastRoomByContextAtom,
  legacySpaceOrderAtom,
  openLobbyCategoriesAtom,
  pinnedSubSpacesAtom,
  spaceSettingsRoomIdAtom,
} from '@/app/store/atoms';
import { useAllJoinedSpaces } from '@/app/data';
import { followReplaced, type Replaced } from './followReplaced';

/** Once a space's replacement is joined, takes the user and what this device keeps per space there */
export function useFollowSpaceUpgrades() {
  const store = useStore();
  const navigate = useNavigate();
  const location = useLocation();
  const spaces = useAllJoinedSpaces();
  const replaced = useMemo<Replaced[]>(
    () => spaces.flatMap((space) => space.replaces.map((old) => [old, space.id] as const)),
    [spaces]
  );

  useLayoutEffect(() => {
    if (replaced.length === 0) return;
    const update = <T>(target: WritableAtom<T, [T], void>) => {
      const value = store.get(target);
      const next = followReplaced(value, replaced);
      if (next !== value) store.set(target, next);
    };
    update(currentSpaceIdAtom);
    update(spaceSettingsRoomIdAtom);
    update(lastRoomByContextAtom);
    update(pinnedSubSpacesAtom);
    update(closedNavCategoriesAtom);
    update(openLobbyCategoriesAtom);
    update(legacySpaceOrderAtom);

    const match = location.pathname.match(/^\/space\/(.+)/);
    const opened = match && decodeURIComponent(match[1]);
    const current = followReplaced(opened, replaced);
    const state: unknown = followReplaced(location.state, replaced);
    if (current === opened && state === location.state) return;
    const path = current ? `/space/${encodeURIComponent(current)}` : location.pathname;
    navigate(path + location.search, { replace: true, state });
  }, [replaced, location, navigate, store]);
}
