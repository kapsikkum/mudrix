/**
 * Desktop: the app asks for the microphone, camera and location itself, in its own style, before the
 * webview does. Everything that uses them goes through here, LiveKit included, because the
 * browser's own functions are wrapped. The shell grants what gets past this (`permissions.rs`).
 */
import i18n from '@/i18n';
import { createPermissionGate, mediaPermissions, type AppPermission } from '@/util/permissionGate';
import { desktopApi } from './desktopApi';

type Confirm = (question: {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
}) => Promise<boolean>;

let confirm: Confirm | null = null;
let refuse: (() => void) | null = null;

/** The app on screen puts the questions. Returns how to stop, which refuses an open one. */
export function handlePermissionQuestions(handler: Confirm): () => void {
  confirm = handler;
  return () => {
    confirm = null;
    refuse?.();
  };
}

function ask(permissions: AppPermission[]): Promise<boolean> {
  const what = permissions.length > 1 ? 'both' : permissions[0];
  return new Promise((resolve) => {
    if (!confirm) {
      resolve(false);
      return;
    }
    refuse = () => resolve(false);
    void confirm({
      title: i18n.t(`devicePermissions.ask.${what}`),
      message: i18n.t(`devicePermissions.askNote.${what}`),
      confirmLabel: i18n.t('devicePermissions.allow'),
      cancelLabel: i18n.t('devicePermissions.notNow'),
    }).then(resolve);
  });
}

const mayUse = createPermissionGate({
  read: async () => (await desktopApi.getSettings!()).permissions,
  save: (permissions) => desktopApi.setSettings!({ permissions }),
  ask,
});

export function installPermissionGate(): void {
  const media = navigator.mediaDevices;
  if (media?.getUserMedia) {
    const getUserMedia = media.getUserMedia.bind(media);
    media.getUserMedia = async (constraints) => {
      const permissions = mediaPermissions(constraints);
      if (!(await mayUse(permissions))) {
        throw new DOMException(i18n.t('devicePermissions.denied'), 'NotAllowedError');
      }
      return getUserMedia(constraints);
    };
  }

  const location = navigator.geolocation;
  if (location) {
    const getCurrentPosition = location.getCurrentPosition.bind(location);
    location.getCurrentPosition = (onPosition, onError, options) => {
      void mayUse(['location'])
        .catch(() => false)
        .then((allowed) => {
          if (allowed) {
            getCurrentPosition(onPosition, onError, options);
            return;
          }
          onError?.({
            code: 1,
            message: i18n.t('devicePermissions.denied'),
            PERMISSION_DENIED: 1,
            POSITION_UNAVAILABLE: 2,
            TIMEOUT: 3,
          });
        });
    };
  }
}
