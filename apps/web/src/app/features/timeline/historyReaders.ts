import type { HistoryReaders } from '@mudrix/core';

export type HistoryReadersIcon = 'eye' | 'clock-counter-clockwise' | 'eye-slash';

/** Label key for a room's history policy; unknown values use the shared Matrix default */
export function historyReadersLabelKey(readers: HistoryReaders): string {
  switch (readers) {
    case 'anyone':
      return 'room.header.historyAnyone';
    case 'newMembers':
    default:
      return 'room.header.historyNewMembers';
    case 'members':
      return 'room.header.historyMembers';
  }
}

export function historyReadersIcon(readers: HistoryReaders): HistoryReadersIcon {
  switch (readers) {
    case 'anyone':
      return 'eye';
    case 'newMembers':
    default:
      return 'clock-counter-clockwise';
    case 'members':
      return 'eye-slash';
  }
}
