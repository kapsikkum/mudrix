// Test-only loader hooks for `initMatrixSwitch.test.ts`, registered by that test alone
// (via `module.register` before its dynamic import) so no other test sees them.
//
// `client/initMatrix.ts` pulls the wasm core and browser services node tests cannot
// load. When (and only when) that module imports them, resolve to the in-memory stub
// below; it reads scripted state from `globalThis.__mudrixInitMatrixSwitchStub` on
// every call, so the test can drive account storage and record calls.

const INIT_MATRIX_STUBS = new Set([
  '@mudrix/core',
  '@/const/accountStorage',
  '@/core/client',
  '@/core/storage',
  '@/app/features/timeline/message/mediaCache',
  '@/core/media',
  '@/bridge/webMediaStream',
  '@/app/queryClient',
  '@/util/publicUrl',
  './accounts',
  './webPush',
  './webPushStore',
]);

const INIT_MATRIX_STUB_SOURCE = `
const state = () => globalThis.__mudrixInitMatrixSwitchStub;
const noop = () => {};
export class MudrixClient {
  static async restore(session, store) {
    const s = state();
    s.restored++;
    s.events.push('restore:' + store.location);
    return s.makeClient(session.userId, store.location);
  }
  static async register() { throw new Error('register is not stubbed'); }
}
export const DEVICE_NAME = 'test';
export const ACCOUNTS_KEY = 'mudrix.accounts';
export const queryClient = { clear: () => state().events.push('query:clear') };
export const appInfo = () => ({});
export const forgetAccount = async () => null;
export const loadCore = async () => {};
export const rememberSignIn = noop;
export const signInWithPassword = async () => {};
export const signInWithPopup = async () => {};
export function activeAccount() {
  const s = state();
  return s.accounts[s.activeId] ?? null;
}
export function storedAccount(userId) {
  return state().accounts[userId] ?? null;
}
export function setActive(userId) {
  const s = state();
  s.events.push('active:' + userId);
  s.activeId = userId;
}
export const setStoredUserId = (userId) => {
  const s = state();
  s.storedUserId = userId;
  s.events.push('stored:' + userId);
};
export const newStoreConfig = () => ({ location: 'store-new', passphrase: 'p' });
export const updateSession = noop;
export const deleteStore = async () => {};
export const clearMediaCache = async () => {};
export const mediaCacheDbName = (userId) => 'media-' + userId;
export const clearCoreMediaCache = noop;
export const clearWebMediaStreams = noop;
export const disableWebPush = async () => {};
export const forgetWebPush = async () => {};
export const publicUrl = (value) => value;
export const toCredentials = (account) => ({
  userId: account.session.userId,
  session: account.session,
  store: account.store,
});
`;

const INIT_MATRIX_STUB_URL =
  'data:text/javascript;base64,' + Buffer.from(INIT_MATRIX_STUB_SOURCE, 'utf8').toString('base64');

export function resolve(specifier, context, nextResolve) {
  if (INIT_MATRIX_STUBS.has(specifier) && context.parentURL?.includes('/client/initMatrix.ts')) {
    return { url: INIT_MATRIX_STUB_URL, format: 'module', shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

/** Vite injects `import.meta.env`; node leaves it undefined, so point that one module at a test global. */
export async function load(url, context, nextLoad) {
  const loaded = await nextLoad(url, context);
  if (!url.endsWith('/client/initMatrix.ts')) return loaded;
  const source =
    typeof loaded.source === 'string' ? loaded.source : new TextDecoder().decode(loaded.source);
  return {
    ...loaded,
    source: source.replaceAll('import.meta.env', 'globalThis.__mudrixInitMatrixEnv'),
  };
}
