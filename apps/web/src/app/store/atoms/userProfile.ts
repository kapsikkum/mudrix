import { atom } from 'jotai';
import type { Placement } from '@floating-ui/dom';

export interface AnchorRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface UserProfileState {
  userId: string;
  roomId?: string | null;
  anchorRect: AnchorRect;
  placement?: Placement;
  source?: 'userpanel' | 'profile';
  /**
   * The element whose click opened the popover, when the caller has one. Used to ignore
   * outside-press dismissal for presses on the trigger itself (so a re-click can toggle
   * closed instead of closing on mousedown and reopening on click) and to return focus
   * when the small popover closes. May disconnect while open (virtualized lists); callers
   * must guard `isConnected` before use.
   */
  triggerElement?: HTMLElement | null;
}

export const userProfileAtom = atom<UserProfileState | null>(null);

/**
 * Re-clicking the same user's trigger closes the popover; anything else replaces it.
 * `roomId` undefined and null are the same profile context (some callers have no room).
 */
export function nextUserProfileState(
  current: UserProfileState | null,
  next: UserProfileState
): UserProfileState | null {
  if (
    current &&
    current.userId === next.userId &&
    (current.roomId ?? null) === (next.roomId ?? null)
  ) {
    return null;
  }
  return next;
}

export const toggleUserProfileAtom = atom(null, (get, set, next: UserProfileState) => {
  set(userProfileAtom, nextUserProfileState(get(userProfileAtom), next));
});
