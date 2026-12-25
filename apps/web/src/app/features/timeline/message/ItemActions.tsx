import { SpinnerGapIcon, type Icon } from '@phosphor-icons/react';
import { IconButton } from '@/app/components/Button';
import type { ContextMenuItem } from '@/app/features/contextMenu/contextMenuAtom';

export interface ItemAction {
  label: string;
  Icon: Icon;
  busy?: boolean;
  onClick: () => void;
}

export function actionMenuItems(actions: ItemAction[]): ContextMenuItem[] {
  return actions.map(({ label, Icon, onClick }) => ({
    label,
    icon: <Icon size={14} />,
    onClick: () => onClick(),
  }));
}

export function ItemActionButtons({ actions }: { actions: ItemAction[] }) {
  return actions.map(({ label, Icon, busy, onClick }) => (
    <IconButton
      key={label}
      tooltip={label}
      aria-label={label}
      aria-busy={busy}
      disabled={busy}
      onClick={onClick}
    >
      {busy ? <SpinnerGapIcon size={16} className="icon-spin" /> : <Icon size={16} />}
    </IconButton>
  ));
}
