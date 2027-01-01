import type { HistoryReaders } from '@mudrix/core';

export type HistoryReadersIcon = 'eye' | 'clock-counter-clockwise' | 'eye-slash';

/** Label key for a room's history access; unknown values stay on the most private option */
export function historyReadersLabelKey(readers: HistoryReaders): string {
  switch (readers) {
    case 'anyone':
      return 'room.header.historyAnyone';
    case 'newMembers':
      return 'room.header.historyNewMembers';
    case 'members':
    default:
      return 'room.header.historyMembers';
  }
}

export function historyReadersIcon(readers: HistoryReaders): HistoryReadersIcon {
  switch (readers) {
    case 'anyone':
      return 'eye';
    case 'newMembers':
      return 'clock-counter-clockwise';
    case 'members':
    default:
      return 'eye-slash';
  }
}
