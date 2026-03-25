/**
 * Custom build for pi-worker on Cloudflare Workers.
 * 
 * Uses esbuild to bundle everything into a single ESM file with
 * NO dependency on nodejs_compat. Node builtins that aren't actually
 * needed at runtime are stubbed out.
 */
import * as esbuild from "esbuild";
import { readFileSync, writeFileSync } from "fs";

const patchPlugin = {
  name: "worker-patches",
  setup(build) {
    // 1. Stub config.js (uses import.meta.url + fs at module scope)
    build.onLoad({ filter: /pi-coding-agent\/dist\/config\.js$/ }, async () => ({
      contents: `
import { dirname, join, resolve } from "node:path";
export const isBunBinary = false;
export const isBunRuntime = false;
export function detectInstallMethod() { return "npm"; }
export function getUpdateInstruction(packageName) { return "Run: npm install " + packageName; }
export function getPackageDir() { return "/worker"; }
export function getThemesDir() { return "/worker/themes"; }
export function getExportTemplateDir() { return "/worker/export-html"; }
export function getPackageJsonPath() { return "/worker/package.json"; }
export function getReadmePath() { return "/worker/README.md"; }
export function getDocsPath() { return "/worker/docs"; }
export function getExamplesPath() { return "/worker/examples"; }
export function getChangelogPath() { return "/worker/CHANGELOG.md"; }
export const APP_NAME = "pi";
export const CONFIG_DIR_NAME = ".pi";
export const VERSION = "0.62.0";
export const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
export function getShareViewerUrl(gistId) { return "https://pi.dev/session/#" + gistId; }
export function getAgentDir() { return "/worker/.pi/agent"; }
export function getCustomThemesDir() { return "/worker/.pi/agent/themes"; }
export function getModelsPath() { return "/worker/.pi/agent/models.json"; }
export function getAuthPath() { return "/worker/.pi/agent/auth.json"; }
export function getSettingsPath() { return "/worker/.pi/agent/settings.json"; }
export function getToolsDir() { return "/worker/.pi/agent/tools"; }
export function getBinDir() { return "/worker/.pi/agent/bin"; }
export function getPromptsDir() { return "/worker/.pi/agent/prompts"; }
export function getSessionsDir() { return "/worker/.pi/agent/sessions"; }
export function getDebugLogPath() { return "/worker/.pi/agent/pi-debug.log"; }
`,
      loader: "js",
    }));

    // 2. Stub node-fetch (Workers have native fetch)
    build.onResolve({ filter: /^node-fetch$/ }, () => ({
      path: "node-fetch",
      namespace: "stub",
    }));
    build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
      if (args.path === "node-fetch") {
        return {
          contents: `export default globalThis.fetch; export const Headers = globalThis.Headers; export const Request = globalThis.Request; export const Response = globalThis.Response;`,
          loader: "js",
        };
      }
    });

    // 3. Stub fetch-blob (not needed with native fetch)
    build.onResolve({ filter: /^fetch-blob/ }, () => ({
      path: "fetch-blob", namespace: "stub-empty",
    }));
    build.onLoad({ filter: /.*/, namespace: "stub-empty" }, () => ({
      contents: "export default class Blob {}; export class blobFrom {}; export class blobFromSync {}; export class File {};",
      loader: "js",
    }));

    // 4. Stub https-proxy-agent / proxy-agent (no proxies in Workers)
    for (const pkg of ["https-proxy-agent", "proxy-agent", "pac-proxy-agent", "socks-proxy-agent"]) {
      build.onResolve({ filter: new RegExp(`^${pkg}`) }, () => ({
        path: pkg, namespace: "stub-proxy",
      }));
    }
    build.onLoad({ filter: /.*/, namespace: "stub-proxy" }, () => ({
      contents: "export class HttpsProxyAgent {}; export default HttpsProxyAgent;",
      loader: "js",
    }));

    // 5. Stub supports-color (no terminal in Workers)
    build.onResolve({ filter: /^supports-color$/ }, () => ({
      path: "supports-color", namespace: "stub-color",
    }));
    build.onLoad({ filter: /.*/, namespace: "stub-color" }, () => ({
      contents: "const c = { stdout: false, stderr: false }; export default c; export const stdout = false; export const stderr = false;",
      loader: "js",
    }));

    // 6. Stub debug (logging lib, uses supports-color + tty)
    build.onResolve({ filter: /^debug$/ }, () => ({
      path: "debug", namespace: "stub-debug",
    }));
    build.onLoad({ filter: /.*/, namespace: "stub-debug" }, () => ({
      contents: "function debug() { return function() {}; } debug.enable = () => {}; debug.disable = () => {}; debug.enabled = false; export default debug;",
      loader: "js",
    }));

    // 7. Stub node:diagnostics_channel (observability, not needed)
    build.onResolve({ filter: /^node:diagnostics_channel$/ }, () => ({
      path: "diagnostics_channel", namespace: "stub-diag",
    }));
    build.onLoad({ filter: /.*/, namespace: "stub-diag" }, () => ({
      contents: "export function channel() { return { subscribe(){}, unsubscribe(){}, publish(){} }; }",
      loader: "js",
    }));

    // 8. Shim node:crypto → Web Crypto API
    build.onResolve({ filter: /^node:crypto$/ }, () => ({
      path: "node-crypto", namespace: "stub-crypto",
    }));
    build.onLoad({ filter: /.*/, namespace: "stub-crypto" }, () => ({
      contents: `
export function createHash(algorithm) {
  // Use Web Crypto API (available in Workers)
  const data = [];
  return {
    update(input) {
      data.push(typeof input === 'string' ? new TextEncoder().encode(input) : input);
      return this;
    },
    async digest(encoding) {
      const totalLen = data.reduce((n, d) => n + d.byteLength, 0);
      const buf = new Uint8Array(totalLen);
      let offset = 0;
      for (const d of data) { buf.set(d, offset); offset += d.byteLength; }
      const algo = algorithm === 'sha1' ? 'SHA-1' : algorithm === 'sha256' ? 'SHA-256' : 'SHA-256';
      const hash = await crypto.subtle.digest(algo, buf);
      const hex = [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
      if (encoding === 'hex') return hex;
      return hex;
    },
    // Sync version (approximation — @cloudflare/shell only uses hex digest)
    digestSync(encoding) {
      throw new Error('Sync digest not available in Workers — use async');
    }
  };
}
export function randomBytes(size) {
  const buf = new Uint8Array(size);
  crypto.getRandomValues(buf);
  return buf;
}
`,
      loader: "js",
    }));

    // Externalize cloudflare: imports
    build.onResolve({ filter: /^cloudflare:/ }, (args) => ({
      path: args.path,
      external: true,
    }));
  },
};

console.log("Building with esbuild...");

const result = await esbuild.build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  outfile: "dist/index.js",
  format: "esm",
  target: "es2022",
  platform: "neutral",
  plugins: [patchPlugin],
  define: {
    "process.env.NODE_ENV": '"production"',
    "process.env.DEBUG": '""',
  },
  // Inject Buffer polyfill globally (isomorphic-git uses it)
  inject: ["./src/buffer-shim.js"],
  logLevel: "warning",
  minify: false,
  conditions: ["workerd", "worker", "browser", "import", "module"],
  mainFields: ["browser", "module", "main"],
  metafile: true,
});

// Report what node: imports remain
const code = readFileSync("dist/index.js", "utf-8");
const nodeImports = [...new Set([...code.matchAll(/from "node:([^"]+)"/g)].map(m => m[1]))].sort();
if (nodeImports.length > 0) {
  console.log(`⚠ Remaining node: imports: ${nodeImports.join(", ")}`);
}

console.log("✓ esbuild bundle complete");

// Post-process: remove new Function() calls
let patched = code;
let patches = 0;

// Patch ajv's makeValidate
if (patched.includes("const makeValidate = new Function(")) {
  patched = patched.replaceAll(
    /const makeValidate = new Function\([^)]+\)/g,
    'const makeValidate = (() => { throw new Error("Runtime codegen disabled in Workers"); })'
  );
  patches++;
  console.log("✓ Patched ajv new Function");
}

// Patch typebox canUseRuntimeCodegen
if (patched.includes('new Function("return true;")')) {
  patched = patched.replaceAll(
    'new Function("return true;")',
    '(() => { throw new Error("no eval"); })()'
  );
  patches++;
  console.log("✓ Patched typebox canUseRuntimeCodegen");
}

// Patch any other new Function
const remaining = (patched.match(/new Function\(/g) || []).length;
if (remaining > 0) {
  console.log(`⚠ ${remaining} remaining new Function() calls`);
}

if (patches > 0) {
  writeFileSync("dist/index.js", patched);
}

const size = Buffer.byteLength(patched);
console.log(`Build complete! (${(size / 1024 / 1024).toFixed(1)} MB)`);
