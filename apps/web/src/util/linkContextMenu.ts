/** The absolute URL a link may be handed to the system or the clipboard from, or null. */
export function externalLinkHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'mailto:'
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

/**
 * The link a right-click landed on, when a link menu may take it over: an external link outside
 * the composer. Null leaves the click to whatever menu (message, native) would take it instead.
 */
export function contextMenuLink<T extends { href: string; isContentEditable?: boolean }>(
  target: { closest?: (selector: string) => T | null } | null | undefined,
  isExternal: (href: string) => boolean
): T | null {
  const link = target?.closest?.('a[href]') ?? null;
  if (!link || link.isContentEditable || !isExternal(link.href)) return null;
  return link;
}
