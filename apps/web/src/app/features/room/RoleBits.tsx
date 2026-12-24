import { useState } from 'react';
import type { RoleIcon as RoleIconData } from '@mudrix/core';
import { AuthMediaImg } from '@/app/components/AuthMediaImg';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import * as css from './RoleBits.css';

/** A role tag's icon: an emoji, or an image that is left out if it can't be loaded. */
export function RoleIcon({
  icon,
  label,
  className,
}: {
  icon: RoleIconData | null | undefined;
  label?: string;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!icon || failed === icon.key) return null;
  const classes = [css.icon, className].filter(Boolean).join(' ');
  if (!icon.isImage) {
    return (
      <span className={classes} role="img" aria-label={label} title={label}>
        {icon.key}
      </span>
    );
  }
  return (
    <span className={classes} title={label}>
      <AuthMediaImg
        client={getMatrixClientOrNull()}
        mxcUrl={icon.key}
        alt={label ?? ''}
        width={32}
        height={32}
        placeholder="none"
        className={css.iconImg}
        onError={() => setFailed(icon.key)}
      />
    </span>
  );
}
