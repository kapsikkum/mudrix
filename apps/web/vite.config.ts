import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';

const readJson = (path: string) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf-8'));
const packageJson = readJson('./package.json');
// One version for the whole repo, in the root package.json
const appVersion: string = readJson('../../package.json').version;

// Emits version.txt so the running app can notice a new deployment
function versionFilePlugin(): Plugin {
  return {
    name: 'version-file',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.txt', source: appVersion });
    },
  };
}

// What the web app may load and run. The desktop app has its own in tauri.conf.json; this one also
// allows plain http, for homeservers on a local network. Builds only: the dev server injects scripts.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "media-src 'self' data: blob: https: http:",
  "font-src 'self' data:",
  "connect-src 'self' https: http: wss: ws: blob: data:",
  "frame-src 'self' https: http: blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

function contentSecurityPolicyPlugin(): Plugin {
  return {
    name: 'content-security-policy',
    apply: 'build',
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY },
        injectTo: 'head-prepend',
      },
    ],
  };
}

// The words of public/start-guard.js, which has to do without the app's translations
function startGuardTextsPlugin(): Plugin {
  return {
    name: 'start-guard-texts',
    transformIndexHtml: () => {
      const locales = new URL('../../packages/i18n/locales/', import.meta.url);
      const texts = Object.fromEntries(
        readdirSync(locales)
          .filter((file) => file.endsWith('.json'))
          .map((file) => {
            const { common } = JSON.parse(readFileSync(new URL(file, locales), 'utf-8'));
            return [
              basename(file, '.json'),
              {
                failed: common.somethingWentWrong,
                slow: common.startingSlowly,
                reload: common.refresh,
              },
            ];
          })
      );
      return [
        {
          tag: 'script',
          attrs: { type: 'application/json', id: 'start-guard-texts' },
          children: JSON.stringify(texts),
          injectTo: 'body-prepend',
        },
      ];
    },
  };
}

// The running app keeps its texts in memory, so an edited or new one shows only after a reload
function reloadOnTextsPlugin(): Plugin {
  return {
    name: 'reload-on-texts',
    handleHotUpdate({ file, server }) {
      if (!file.includes('/packages/i18n/locales/')) return undefined;
      server.ws.send({ type: 'full-reload' });
      return [];
    },
  };
}

// The shared sounds (packages/sounds/raw) at /assets/sounds/<name>.<wav|mp3|ogg>: served in dev, copied into builds
const soundsDir = fileURLToPath(new URL('../../packages/sounds/raw/', import.meta.url));
const SOUND_TYPES: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};
function soundsPlugin(): Plugin {
  return {
    name: 'shared-sounds',
    configureServer(server) {
      server.middlewares.use('/assets/sounds', (req, res, next) => {
        const file = join(soundsDir, basename(decodeURIComponent((req.url ?? '').split('?')[0])));
        const type = SOUND_TYPES[extname(file)];
        if (!type || !existsSync(file)) return next();
        res.setHeader('Content-Type', type);
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const file of readdirSync(soundsDir).filter((name) => extname(name) in SOUND_TYPES)) {
        this.emitFile({
          type: 'asset',
          fileName: `assets/sounds/${file}`,
          source: readFileSync(join(soundsDir, file)),
        });
      }
    },
  };
}

// The enhanced noise filter (crates/denoise built to wasm, and its AudioWorklet) at
// <base>assets/denoise/: built with cargo and served in dev, copied into builds
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const denoiseFiles: Record<string, string> = {
  'denoise.wasm': join(
    process.env.CARGO_TARGET_DIR ?? join(repoRoot, 'target'),
    'wasm32-unknown-unknown/release/mudrix_denoise.wasm'
  ),
  'worklet.js': fileURLToPath(new URL('./src/call/denoise/worklet.js', import.meta.url)),
};
function denoisePlugin(): Plugin {
  let serve = false;
  let base = '/';
  return {
    name: 'denoise',
    configResolved(config) {
      serve = config.command === 'serve';
      base = config.base;
    },
    buildStart() {
      const args = ['build', '-q', '-p', 'mudrix-denoise', '--release'];
      const result = spawnSync('cargo', [...args, '--target', 'wasm32-unknown-unknown'], {
        cwd: repoRoot,
        stdio: 'inherit',
      });
      if (result.status === 0) return;
      if (serve) this.warn('crates/denoise did not build, so the enhanced noise filter is off');
      else this.error('crates/denoise did not build (rustup target add wasm32-unknown-unknown?)');
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = decodeURIComponent((req.url ?? '').split('?')[0]);
        const prefix = `${base}assets/denoise/`;
        if (!path.startsWith(prefix)) return next();
        const name = path.slice(prefix.length);
        const file = Object.hasOwn(denoiseFiles, name) ? denoiseFiles[name] : undefined;
        if (!file || !existsSync(file)) return next();
        res.setHeader(
          'Content-Type',
          name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript'
        );
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const [name, file] of Object.entries(denoiseFiles)) {
        this.emitFile({
          type: 'asset',
          fileName: `assets/denoise/${name}`,
          source: readFileSync(file),
        });
      }
    },
  };
}

// Spellcheck dictionaries (Hunspell .aff/.dic from the dictionary-* devDependencies, one licence file
// each) are served raw at <base>dictionaries/<lang>/{index.aff.txt,index.dic.txt,license.txt} so they
// stay out of the JS bundles and out of git: the dev server answers from node_modules, the build
// copies them into dist/. Keep the language list in sync with src/util/spellcheck/languages.ts.
// The served names carry a `.txt` suffix the package files do not have: Tauri's asset protocol
// falls back to `text/html` for unknown extensions, and the CEF runtime injects its init scripts
// into `text/html` responses, corrupting the payload (see src/util/spellcheck/dictionaryPayload.ts,
// whose DICTIONARY_AFF_FILE/DICTIONARY_DIC_FILE must match the served names below).
const SPELLCHECK_DICTIONARIES = ['en', 'de', 'es', 'fr', 'it', 'nl', 'pl', 'pt', 'ru', 'tr'];
/** [file in the dictionary-<lang> package, name it is served/emitted under] */
const DICTIONARY_FILES: [string, string][] = [
  ['index.aff', 'index.aff.txt'],
  ['index.dic', 'index.dic.txt'],
  ['license', 'license.txt'],
];

/** A file of a hoisted dependency, which npm may keep here or in the workspace root. */
function packageFile(path: string): string {
  for (const dir of ['./node_modules', '../../node_modules']) {
    const file = fileURLToPath(new URL(`${dir}/${path}`, import.meta.url));
    if (existsSync(file)) return file;
  }
  return fileURLToPath(new URL(`./node_modules/${path}`, import.meta.url));
}

const dictionaryFile = (lang: string, file: string) => packageFile(`dictionary-${lang}/${file}`);

function spellcheckDictionariesPlugin(): Plugin {
  let base = '/';
  return {
    name: 'spellcheck-dictionaries',
    configResolved(config) {
      base = config.base;
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0];
        const prefix = `${base}dictionaries/`;
        if (!path.startsWith(prefix)) return next();
        const [lang, file] = path.slice(prefix.length).split('/');
        const source = DICTIONARY_FILES.find(([, served]) => served === file)?.[0];
        if (
          !SPELLCHECK_DICTIONARIES.includes(lang) ||
          !source ||
          !existsSync(dictionaryFile(lang, source))
        ) {
          return next();
        }
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(readFileSync(dictionaryFile(lang, source)));
      });
    },
    generateBundle() {
      for (const lang of SPELLCHECK_DICTIONARIES) {
        for (const [file, served] of DICTIONARY_FILES) {
          this.emitFile({
            type: 'asset',
            fileName: `dictionaries/${lang}/${served}`,
            source: readFileSync(dictionaryFile(lang, file)),
          });
        }
      }
    },
  };
}

const corePkg = fileURLToPath(new URL('../../crates/wasm/pkg/', import.meta.url));

// The spell checker calls `require('nanoid')` as a function. That is nanoid 2, which has security
// advisories; the root package.json overrides it with nanoid 3, where the function is a named export.
const NANOID_REQUIRE = 'require("nanoid")';
const NANOID_CALLERS = [
  'hunspell-asm/dist/cjs/hunspellLoader.js',
  'emscripten-wasm-loader/dist/cjs/path/mountBuffer.js',
];
function spellcheckNanoidPlugin(): Plugin {
  return {
    name: 'spellcheck-nanoid',
    transform(code, id) {
      const file = id.replace(/\\/g, '/').split('?')[0];
      if (!NANOID_CALLERS.some((caller) => file.endsWith(caller))) return;
      if (!code.includes(NANOID_REQUIRE))
        throw new Error(
          `The spell checker changed, check spellcheckNanoidPlugin in vite.config.ts (${id})`
        );
      return { code: code.replace(NANOID_REQUIRE, `${NANOID_REQUIRE}.nanoid`), map: null };
    },
  };
}

// livekit-client encrypts data packets without stamping their encryption type, so the other
// LiveKit SDKs (and itself) report them as unencrypted and our encrypted calls drop them
const LIVEKIT_ENCRYPTED_PACKET = /new EncryptedPacket\(\{(\s*)encryptedValue:/;
const LIVEKIT_ESM = 'livekit-client/dist/livekit-client.esm.mjs';
function livekitDataEncryptionPlugin(): Plugin {
  return {
    name: 'livekit-data-encryption-type',
    transform(code, id) {
      if (!id.replace(/\\/g, '/').endsWith(LIVEKIT_ESM)) return;
      if (!LIVEKIT_ENCRYPTED_PACKET.test(code) || !/const Encryption_Type =/.test(code))
        throw new Error(
          `livekit-client changed, check livekitDataEncryptionPlugin in vite.config.ts (${id})`
        );
      return code.replace(
        LIVEKIT_ENCRYPTED_PACKET,
        'new EncryptedPacket({$1encryptionType: Encryption_Type.GCM,$1encryptedValue:'
      );
    },
  };
}

// KaTeX also lists its fonts as woff and ttf, for browsers too old to run the app
const KATEX_OLD_FONTS = /,url\([^)]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g;
function katexFontsPlugin(): Plugin {
  return {
    name: 'katex-fonts',
    enforce: 'pre',
    transform(code, id) {
      if (!id.replace(/\\/g, '/').endsWith('katex/dist/katex.min.css')) return;
      const css = code.replace(KATEX_OLD_FONTS, '');
      if (css === code || /\.(?:woff|ttf)\b/.test(css))
        throw new Error(`KaTeX changed, check katexFontsPlugin in vite.config.ts (${id})`);
      return { code: css, map: null };
    },
  };
}

export default defineConfig(({ mode }) => {
  // The desktop app runs the core natively in Tauri and talks to it over IPC
  const desktop = mode === 'desktop';
  return {
    plugins: [
      react(),
      vanillaExtractPlugin(),
      versionFilePlugin(),
      startGuardTextsPlugin(),
      reloadOnTextsPlugin(),
      soundsPlugin(),
      spellcheckDictionariesPlugin(),
      denoisePlugin(),
      livekitDataEncryptionPlugin(),
      katexFontsPlugin(),
      ...(desktop ? [] : [contentSecurityPolicyPlugin()]),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
        // hunspell-asm's loader ships an ESM build that calls `import * as nanoid` as a function, which
        // rollup rejects at runtime; its CommonJS build is fine (see src/util/spellcheck/spellcheckCore.ts).
        'emscripten-wasm-loader': packageFile('emscripten-wasm-loader/dist/cjs/index.js'),
        // The generated core API, over Tauri IPC on desktop or the wasm build (`npm run core:web`)
        '@mudrix/core': fileURLToPath(
          new URL(desktop ? './src/core/rpc/desktop.ts' : './src/core/rpc/web.ts', import.meta.url)
        ),
        '@mudrix/core-wasm': `${corePkg}mudrix_core.js`,
        // Release notes for every app, at the repo root
        '@whatsnew': fileURLToPath(new URL('../../whatsnew', import.meta.url)),
      },
    },
    server: {
      port: desktop ? 5190 : 5180,
      // Firefox gathers no ICE candidates on pages served from ::1, so calls never connect
      host: desktop ? undefined : '127.0.0.1',
      strictPort: desktop,
      fs: { allow: ['../..'] },
    },
    define: {
      'import.meta.env.APP_VERSION': JSON.stringify(appVersion),
      'import.meta.env.DESKTOP': JSON.stringify(desktop),
      'import.meta.env.APP_HOME_URL': JSON.stringify(
        packageJson.homepage ?? 'https://github.com/kapsikkum/mudrix'
      ),
    },
    // Workers are bundled with their own plugins, and only the spell check worker loads Hunspell
    worker: { plugins: () => [spellcheckNanoidPlugin()] },
    optimizeDeps: {
      exclude: ['@mudrix/core-wasm'],
      rolldownOptions: { plugins: [livekitDataEncryptionPlugin(), spellcheckNanoidPlugin()] },
    },
    // BASE_PATH (e.g. /mudrix/ or /mudrix/next/) serves the web build under a subpath, as GitHub Pages does
    base: desktop ? '/' : (process.env.BASE_PATH ?? '/'),
    build: { target: 'es2022', outDir: desktop ? 'dist-desktop' : 'dist' },
  };
});
