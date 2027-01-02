import { publicUrl } from '@/util/publicUrl';

/**
 * Square Mudrix app icon hosted from the public repository, used when the app's client URI is
 * the GitHub homepage (desktop builds, local HTTP builds and the native apps). Keeping it on the
 * same host as the client URI avoids servers rejecting a logo from another site.
 */
export const HOMEPAGE_LOGO_URI =
  'https://github.com/kapsikkum/mudrix/raw/main/apps/desktop/src-tauri/icons/icon.png';

export interface AppInfoEnvironment {
  isDesktop: boolean;
  protocol: string;
  origin: string;
  homeUrl: string;
}

/**
 * How the app registers with an OAuth server. Servers only accept a public https client URI, so
 * desktop and non-https builds use the homepage. HTTPS web builds use their own origin and the
 * square logo bundled with that build, on the same origin.
 */
export function appInfoFor({ isDesktop, protocol, origin, homeUrl }: AppInfoEnvironment) {
  const useHomepage = isDesktop || protocol !== 'https:';
  const clientUri = useHomepage ? homeUrl : origin;
  return {
    name: 'Mudrix',
    clientUri,
    logoUri: useHomepage
      ? HOMEPAGE_LOGO_URI
      : new URL(publicUrl('assets/images/logo.svg'), origin).href,
  };
}
