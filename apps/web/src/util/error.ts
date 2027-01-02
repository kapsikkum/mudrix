import i18next from 'i18next';

export type ErrorContext =
  'invite' | 'kick' | 'ban' | 'post' | 'settings' | 'redact' | 'dm' | 'room' | 'generic';

export interface FriendlyError {
  message: string;
  /** True when the error means the user lacks permission or the current action cannot succeed by retrying input */
  isPermissionOrFatal: boolean;
  /** Original raw message for developer mode diagnostics */
  raw: string;
}

const FALLBACK_STRINGS = {
  'errors.generic': 'Something went wrong. Please try again.',
  'errors.network': "Couldn't reach the server. Check your internet connection and try again.",
  'errors.serverUnavailable':
    "The server isn't responding right now. Please try again in a moment.",
  'errors.forbidden': "You don't have permission to do that.",
  'errors.forbiddenInvite': "You don't have permission to invite people to this room.",
  'errors.forbiddenKick': "You don't have permission to kick members from this room.",
  'errors.forbiddenBan': "You don't have permission to ban members from this room.",
  'errors.forbiddenPost': "You don't have permission to send messages in this room.",
  'errors.forbiddenSettings': "You don't have permission to change settings for this room.",
  'errors.forbiddenRedact': "You don't have permission to delete this message.",
  'errors.inviteBlocked': "This person isn't accepting invites right now.",
  'errors.alreadyInRoom': 'That person is already in this room.',
  'errors.notInRoom': 'You need to join this room before doing that.',
  'errors.userNotFound': "We couldn't find that user. Check the user ID and try again.",
  'errors.notFound': "We couldn't find what you were looking for.",
  'errors.rateLimited': "You're doing that too fast. Wait a moment and try again.",
  'errors.tooLarge': 'That file or request is too large for this server.',
  'errors.invalidId': "That doesn't look like a valid Matrix ID (for example, @user:server.org).",
  'errors.invalidCredentials': 'Incorrect username or password.',
  'errors.userDeactivated': 'This account has been deactivated.',
  'errors.roomInUse': 'That room address is already taken. Try a different name.',
  'errors.unsupportedByServer': "Your homeserver doesn't support this feature.",
} as const;

type ErrorKey = keyof typeof FALLBACK_STRINGS;

function tr(key: ErrorKey): string {
  if (i18next.isInitialized) {
    const translated = i18next.t(key);
    if (translated && translated !== key) return translated;
  }
  return FALLBACK_STRINGS[key];
}

function forbiddenKey(context: ErrorContext): ErrorKey {
  switch (context) {
    case 'invite':
      return 'errors.forbiddenInvite';
    case 'kick':
      return 'errors.forbiddenKick';
    case 'ban':
      return 'errors.forbiddenBan';
    case 'post':
      return 'errors.forbiddenPost';
    case 'settings':
      return 'errors.forbiddenSettings';
    case 'redact':
      return 'errors.forbiddenRedact';
    default:
      return 'errors.forbidden';
  }
}

function readStringProp(error: unknown, prop: string): string | undefined {
  if (typeof error !== 'object' || error === null || !(prop in error)) return undefined;
  const value = (error as Record<string, unknown>)[prop];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function getRawErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null) {
    const e = error as Record<string, unknown>;
    if (typeof e.message === 'string') return e.message;
    if (typeof e.error === 'string') return e.error;
    if (typeof e.errcode === 'string') return e.errcode;
  }
  return '';
}

function isTechnicalNoise(raw: string): boolean {
  const lower = raw.toLowerCase();
  return (
    lower.includes('reqwest::') ||
    lower.includes('matrix_sdk') ||
    lower.includes('serde') ||
    lower.includes('auth check failed') ||
    lower.includes('http error') ||
    lower.includes('status code') ||
    lower.includes('m_unknown') ||
    lower.includes('m_forbidden') ||
    lower.includes('panicked') ||
    lower.includes('invalid json') ||
    lower.includes('expected value at line')
  );
}

function matchRawPhases(raw: string, context: ErrorContext): FriendlyError | null {
  const lower = raw.toLowerCase();

  if (
    lower.includes('502 bad gateway') ||
    lower.includes('503 service unavailable') ||
    lower.includes('504 gateway timeout') ||
    lower.includes('bad gateway') ||
    lower.includes('service unavailable') ||
    lower.includes('gateway timeout')
  ) {
    return { message: tr('errors.serverUnavailable'), isPermissionOrFatal: false, raw };
  }

  if (
    lower.includes('error sending request') ||
    lower.includes('timed out') ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network error') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('dns error') ||
    lower.includes('connection refused') ||
    lower.includes('connection reset') ||
    lower.includes('load failed')
  ) {
    return { message: tr('errors.network'), isPermissionOrFatal: false, raw };
  }

  if (
    lower.includes('already in the room') ||
    lower.includes('is already joined') ||
    lower.includes('already a member') ||
    lower.includes('already in room')
  ) {
    return { message: tr('errors.alreadyInRoom'), isPermissionOrFatal: false, raw };
  }

  if (
    lower.includes('not in room') ||
    lower.includes('not in the room') ||
    lower.includes("isn't in the joined state") ||
    lower.includes('not joined to room')
  ) {
    return { message: tr('errors.notInRoom'), isPermissionOrFatal: true, raw };
  }

  if (
    lower.includes('blocking invites') ||
    lower.includes('invites are blocked') ||
    lower.includes('not accepting invites')
  ) {
    return { message: tr('errors.inviteBlocked'), isPermissionOrFatal: false, raw };
  }

  if (
    lower.includes('auth check failed') ||
    lower.includes('does not have enough power') ||
    lower.includes('insufficient power level') ||
    lower.includes('not enough power') ||
    lower.includes('not allowed to invite') ||
    lower.includes('not permitted') ||
    lower.includes('permission denied')
  ) {
    return { message: tr(forbiddenKey(context)), isPermissionOrFatal: true, raw };
  }

  if (
    lower.includes('invalid user id') ||
    lower.includes('not a valid user id') ||
    lower.includes('missing leading sigil') ||
    lower.includes('invalid identifier') ||
    lower.includes('invalid matrix id')
  ) {
    return { message: tr('errors.invalidId'), isPermissionOrFatal: false, raw };
  }

  if (
    lower.includes('user does not exist') ||
    lower.includes('no such user') ||
    lower.includes('user not found') ||
    lower.includes('unknown user')
  ) {
    return { message: tr('errors.userNotFound'), isPermissionOrFatal: false, raw };
  }

  return null;
}

export function friendlyError(error: unknown, context: ErrorContext = 'generic'): FriendlyError {
  const raw = getRawErrorMessage(error).trim();
  const code = readStringProp(error, 'code');
  const errcode = readStringProp(error, 'errcode')?.toUpperCase();

  if (code) {
    switch (code) {
      case 'network':
      case 'homeserver':
      case 'wellKnownInvalid':
      case 'notMatrix':
        return { message: tr('errors.network'), isPermissionOrFatal: false, raw };
      case 'invalidId':
        return { message: tr('errors.invalidId'), isPermissionOrFatal: false, raw };
      case 'invalidCredentials':
        return { message: tr('errors.invalidCredentials'), isPermissionOrFatal: false, raw };
      case 'unknownRoom':
        return { message: tr('errors.notFound'), isPermissionOrFatal: true, raw };
      case 'unsupportedByServer':
        return { message: tr('errors.unsupportedByServer'), isPermissionOrFatal: true, raw };
      case 'notSignedIn':
      case 'storeMissing':
      case 'unsupported':
        return {
          message: raw && !isTechnicalNoise(raw) ? raw : tr('errors.generic'),
          isPermissionOrFatal: true,
          raw,
        };
      case 'noKeyBackup':
      case 'wrongRecoveryKey':
      case 'dmPersonNeeded':
      case 'invalidWidgetLink':
      case 'invalidSound':
      case 'passwordRequired':
        return {
          message: raw && !isTechnicalNoise(raw) ? raw : tr('errors.generic'),
          isPermissionOrFatal: false,
          raw,
        };
      default:
        break;
    }
  }

  if (errcode) {
    switch (errcode) {
      case 'M_INVITE_BLOCKED':
      case 'ORG.MATRIX.MSC4155.INVITE_BLOCKED':
        return { message: tr('errors.inviteBlocked'), isPermissionOrFatal: false, raw };
      case 'M_FORBIDDEN': {
        const matched = matchRawPhases(raw, context);
        if (matched) return matched;
        return { message: tr(forbiddenKey(context)), isPermissionOrFatal: true, raw };
      }
      case 'M_NOT_FOUND': {
        const isUserLookup =
          context === 'invite' || context === 'dm' || /\b(user|profile|account)\b/i.test(raw);
        return {
          message: tr(isUserLookup ? 'errors.userNotFound' : 'errors.notFound'),
          isPermissionOrFatal: false,
          raw,
        };
      }
      case 'M_LIMIT_EXCEEDED':
        return { message: tr('errors.rateLimited'), isPermissionOrFatal: false, raw };
      case 'M_TOO_LARGE':
        return { message: tr('errors.tooLarge'), isPermissionOrFatal: false, raw };
      case 'M_USER_DEACTIVATED':
        return { message: tr('errors.userDeactivated'), isPermissionOrFatal: false, raw };
      case 'M_ROOM_IN_USE':
        return { message: tr('errors.roomInUse'), isPermissionOrFatal: false, raw };
      case 'M_UNRECOGNIZED':
        return { message: tr('errors.unsupportedByServer'), isPermissionOrFatal: true, raw };
      case 'M_RESOURCE_LIMIT_EXCEEDED':
        return { message: tr('errors.serverUnavailable'), isPermissionOrFatal: true, raw };
      case 'M_BAD_STATE':
      case 'M_UNKNOWN': {
        const matched = matchRawPhases(raw, context);
        if (matched) return matched;
        break;
      }
      default:
        break;
    }
  }

  if (raw) {
    const matched = matchRawPhases(raw, context);
    if (matched) return matched;
    if (!isTechnicalNoise(raw)) {
      return { message: raw, isPermissionOrFatal: false, raw };
    }
  }

  return { message: tr('errors.generic'), isPermissionOrFatal: false, raw };
}

export function getErrorMessage(error: unknown, context: ErrorContext = 'generic'): string {
  return friendlyError(error, context).message;
}

export const MatrixErrorCode = {
  FORBIDDEN: 'M_FORBIDDEN',
  USER_IN_USE: 'M_USER_IN_USE',
  INVALID_USERNAME: 'M_INVALID_USERNAME',
  ROOM_IN_USE: 'M_ROOM_IN_USE',
  INVALID_PARAM: 'M_INVALID_PARAM',
  UNKNOWN: 'M_UNKNOWN',
  NOT_FOUND: 'M_NOT_FOUND',
  LIMIT_EXCEEDED: 'M_LIMIT_EXCEEDED',
  TOO_LARGE: 'M_TOO_LARGE',
  USER_DEACTIVATED: 'M_USER_DEACTIVATED',
  INVITE_BLOCKED: 'M_INVITE_BLOCKED',
  WRONG_ROOM_KEYS_VERSION: 'M_WRONG_ROOM_KEYS_VERSION',
  EXCLUSIVE: 'M_EXCLUSIVE',
  WEAK_PASSWORD: 'M_WEAK_PASSWORD',
} as const;
