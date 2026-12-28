// Test-only loader for `cefBootstrap.test.ts`, registered by that test alone (via
// `module.register` before its dynamic import), like `initMatrix-loader.mjs`.
// `cefBootstrap.ts`'s Tauri/desktop imports cannot load in node; serve those (and the
// account-storage pointer) from one stub reading `globalThis.__mudrixCefBootstrapStub`
// per call. `core/cefImport` and `core/rpc/runtime` load for real.

const STUB_SOURCE = `
const state = () => globalThis.__mudrixCefBootstrapStub;
export const isLinuxDesktop = true;
export const invoke = (cmd) => state().invoke(cmd);
export const setStoredUserId = (id) => state().events.push('active:' + id);
`;
const STUB_URL =
  'data:text/javascript;base64,' + Buffer.from(STUB_SOURCE, 'utf8').toString('base64');
const STUBBED = new Set(['@tauri-apps/api/core', './desktop', '@/const/accountStorage']);

export function resolve(specifier, context, nextResolve) {
  if (STUBBED.has(specifier) && context.parentURL?.endsWith('/bridge/cefBootstrap.ts')) {
    return { url: STUB_URL, format: 'module', shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
