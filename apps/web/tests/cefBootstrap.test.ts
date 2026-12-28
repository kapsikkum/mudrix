import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';
import { CEF_SETTLED_KEY } from '../src/core/cefImport.ts';
import { ACCOUNTS_KEY } from '../src/core/accountsState.ts';
import { STORAGE_KEY_ACTIVE_ACCOUNT } from '../src/const/storageKeys.ts';

// Stub only cefBootstrap's Tauri/desktop/account-storage imports (see
// `cefBootstrap-loader.mjs`); cefImport and rpc/runtime load for real. Must precede
// the dynamic import below. Manual clock (timers + performance.now) like
// `initMatrixSwitch.test.ts`, so the suite runs under plain `npm test`.
register('./cefBootstrap-loader.mjs', { parentURL: import.meta.url });

interface BootModule {
  bootstrapCefAccounts(): Promise<void>;
  CEF_MIGRATION_TOTAL_TIMEOUT_MS: number;
}
let bootModule: Promise<BootModule> | undefined;
const loadBoot = (): Promise<BootModule> => {
  bootModule ??= import('../src/bridge/cefBootstrap.ts') as unknown as Promise<BootModule>;
  return bootModule;
};

const USER = '@a:x.invalid';
const healthyEntries = [
  {
    key: ACCOUNTS_KEY,
    value: JSON.stringify({
      active: USER,
      accounts: {
        [USER]: {
          session: {
            userId: USER,
            accessToken: 'token',
            deviceId: 'device',
            homeserverUrl: 'https://example.invalid',
          },
          store: { location: 'mudrix-123e4567-e89b-42d3-a456-426614174000', passphrase: 'p' },
        },
      },
    }),
  },
  { key: STORAGE_KEY_ACTIVE_ACCOUNT, value: USER },
];
const EMPTY_REGISTRY = '{"active":null,"accounts":{}}';

interface Rig {
  events: string[];
  storage: Map<string, string>;
  resolvedAt: () => number | null;
  advanceTo: (target: number) => Promise<void>;
  invokes: (cmd: string) => number;
}

interface Scenario {
  delays: Record<string, number | 'never'>;
  entries?: { key: string; value: string }[];
  statusDone?: boolean;
  initial?: Record<string, string>;
}

async function scenario(opts: Scenario, check: (rig: Rig) => Promise<void>): Promise<void> {
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    navigator: globalThis.navigator,
    performance: globalThis.performance,
    warn: console.warn,
  };
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, [number, () => void]>();
  const fakeSetTimeout = (fn: () => void, ms = 0) => {
    const id = nextId++;
    timers.set(id, [now + ms, fn]);
    return id;
  };
  const flush = async () => {
    for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r));
  };
  const advanceTo = async (target: number) => {
    for (;;) {
      let earliest: [number, [number, () => void]] | undefined;
      for (const job of timers) if (!earliest || job[1][0] < earliest[1][0]) earliest = job;
      if (!earliest || earliest[1][0] > target) break;
      const [id, [due, fn]] = earliest;
      now = due;
      timers.delete(id);
      fn();
      await flush();
    }
    now = target;
    await flush();
  };
  const events: string[] = [];
  const storage = new Map(Object.entries(opts.initial ?? {}));
  const invoke = (cmd: string): Promise<unknown> => {
    events.push(`invoke:${cmd}`);
    const delay = opts.delays[cmd] ?? 0;
    return new Promise<unknown>((resolve) => {
      if (delay === 'never') return;
      fakeSetTimeout(() => {
        if (cmd === 'cef_migration_status') resolve({ done: opts.statusDone ?? false });
        else if (cmd === 'cef_migration_import')
          resolve({ entries: opts.entries ?? healthyEntries });
        else resolve(undefined);
      }, delay);
    });
  };
  try {
    globals.__mudrixCefBootstrapStub = { events, invoke };
    globals.localStorage = {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    };
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: 'Mozilla/5.0 Linux Chrome/152' },
      configurable: true,
    });
    Object.defineProperty(globalThis, 'performance', {
      value: { now: () => now },
      configurable: true,
    });
    globals.setTimeout = fakeSetTimeout;
    globals.clearTimeout = (id: number) => timers.delete(id);
    console.warn = (...args: unknown[]) => events.push(`warn:${String(args[0])}`);
    const boot = await loadBoot();
    let resolvedAt: number | null = null;
    void boot.bootstrapCefAccounts().then(() => {
      resolvedAt = now;
    });
    await check({
      events,
      storage,
      advanceTo,
      resolvedAt: () => resolvedAt,
      invokes: (cmd) => events.filter((e) => e === `invoke:${cmd}`).length,
    });
  } finally {
    globals.setTimeout = saved.setTimeout;
    globals.clearTimeout = saved.clearTimeout;
    Object.defineProperty(globalThis, 'navigator', { value: saved.navigator, configurable: true });
    Object.defineProperty(globalThis, 'performance', {
      value: saved.performance,
      configurable: true,
    });
    console.warn = saved.warn;
    delete globals.localStorage;
    delete globals.__mudrixCefBootstrapStub;
  }
}

test('status+import each under 3s but past the 3.5s total: resolves at 3500, nothing applied', async () => {
  assert.equal((await loadBoot()).CEF_MIGRATION_TOTAL_TIMEOUT_MS, 3500);
  await scenario(
    {
      delays: {
        cef_migration_status: 2400,
        cef_migration_import: 1600,
        cef_migration_mark_done: 0,
      },
    },
    async (rig) => {
      await rig.advanceTo(3499);
      assert.equal(rig.resolvedAt(), null);
      assert.equal(rig.invokes('cef_migration_import'), 1);
      await rig.advanceTo(3500);
      assert.equal(rig.resolvedAt(), 3500);
      await rig.advanceTo(10_000);
      assert.equal(rig.storage.has(ACCOUNTS_KEY), false);
      assert.equal(
        rig.events.some((e) => e.startsWith('active:')),
        false
      );
      assert.equal(rig.invokes('cef_migration_mark_done'), 0);
      assert.equal(rig.storage.has(CEF_SETTLED_KEY), false);
    }
  );
});

test('healthy import commits before resolve; marker lands in background, wedged marker never delays', async () => {
  const delays = { cef_migration_status: 100, cef_migration_import: 100 };
  await scenario({ delays: { ...delays, cef_migration_mark_done: 100 } }, async (rig) => {
    await rig.advanceTo(200);
    assert.equal(rig.resolvedAt(), 200);
    assert.ok(rig.storage.get(ACCOUNTS_KEY)?.includes(USER));
    assert.deepEqual(
      rig.events.filter((e) => e.startsWith('active:')),
      [`active:${USER}`]
    );
    assert.equal(rig.storage.has(CEF_SETTLED_KEY), false);
    await rig.advanceTo(300);
    assert.equal(rig.storage.get(CEF_SETTLED_KEY), '1');
  });
  await scenario({ delays: { ...delays, cef_migration_mark_done: 'never' } }, async (rig) => {
    await rig.advanceTo(200);
    assert.equal(rig.resolvedAt(), 200);
    assert.ok(rig.storage.get(ACCOUNTS_KEY)?.includes(USER));
    await rig.advanceTo(10_000);
    assert.equal(rig.storage.has(CEF_SETTLED_KEY), false);
  });
});

test('failed apply sets no marker and no active pointer', async () => {
  await scenario(
    {
      entries: [{ key: ACCOUNTS_KEY, value: '{not json' }],
      delays: { cef_migration_status: 10, cef_migration_import: 10, cef_migration_mark_done: 0 },
    },
    async (rig) => {
      await rig.advanceTo(1000);
      assert.equal(rig.storage.has(ACCOUNTS_KEY), false);
      assert.equal(
        rig.events.some((e) => e.startsWith('active:')),
        false
      );
      assert.equal(rig.invokes('cef_migration_mark_done'), 0);
      assert.equal(rig.storage.has(CEF_SETTLED_KEY), false);
    }
  );
});

test('wedged IPC resolves at the per-call timeout, inside the total budget', async () => {
  await scenario(
    {
      delays: {
        cef_migration_status: 'never',
        cef_migration_import: 0,
        cef_migration_mark_done: 0,
      },
    },
    async (rig) => {
      await rig.advanceTo(2999);
      assert.equal(rig.resolvedAt(), null);
      await rig.advanceTo(3000);
      assert.equal(rig.resolvedAt(), 3000);
      assert.equal(rig.storage.has(ACCOUNTS_KEY), false);
      assert.equal(rig.invokes('cef_migration_mark_done'), 0);
    }
  );
  await scenario(
    {
      delays: {
        cef_migration_status: 100,
        cef_migration_import: 'never',
        cef_migration_mark_done: 0,
      },
    },
    async (rig) => {
      await rig.advanceTo(3100);
      assert.equal(rig.resolvedAt(), 3100);
      await rig.advanceTo(10_000);
      assert.equal(rig.storage.has(ACCOUNTS_KEY), false);
      assert.equal(
        rig.events.some((e) => e.startsWith('active:')),
        false
      );
    }
  );
});

test('populated profile returns immediately; only the background marker runs', async () => {
  await scenario(
    {
      initial: { [ACCOUNTS_KEY]: EMPTY_REGISTRY },
      delays: { cef_migration_status: 0, cef_migration_import: 0, cef_migration_mark_done: 500 },
    },
    async (rig) => {
      await rig.advanceTo(0);
      assert.equal(rig.resolvedAt(), 0);
      assert.deepEqual(rig.events, ['invoke:cef_migration_mark_done']);
      assert.equal(rig.storage.has(CEF_SETTLED_KEY), false);
      await rig.advanceTo(500);
      assert.equal(rig.storage.get(CEF_SETTLED_KEY), '1');
      await rig.advanceTo(5000);
      assert.equal(rig.storage.get(ACCOUNTS_KEY), EMPTY_REGISTRY);
      assert.equal(rig.invokes('cef_migration_status'), 0);
      assert.equal(rig.invokes('cef_migration_import'), 0);
    }
  );
});

test('already-settled native marker only records the local flag', async () => {
  await scenario({ statusDone: true, delays: { cef_migration_status: 10 } }, async (rig) => {
    await rig.advanceTo(1000);
    assert.equal(rig.resolvedAt(), 10);
    assert.equal(rig.storage.get(CEF_SETTLED_KEY), '1');
    assert.deepEqual(rig.events, ['invoke:cef_migration_status']);
    assert.equal(rig.storage.has(ACCOUNTS_KEY), false);
  });
});
