/**
 * Custom build for pi-worker on Cloudflare Workers.
 * 
 * Uses esbuild to bundle, then patches the output to remove
 * new Function() calls that Workers reject at parse time.
 */
import * as esbuild from "esbuild";
import { readFileSync, writeFileSync } from "fs";

// Node built-in modules that Workers' nodejs_compat provides
const nodeBuiltins = [
  "assert", "buffer", "child_process", "constants", "crypto", "events",
  "fs", "fs/promises", "http", "https", "module", "net", "os", "path",
  "process", "querystring", "readline", "stream", "stream/promises",
  "string_decoder", "tls", "tty", "url", "util", "v8",
  "vm", "zlib", "perf_hooks", "worker_threads", "diagnostics_channel",
  "async_hooks", "dns", "http2", "inspector",
];

// Plugin to patch config.js
const patchConfigPlugin = {
  name: "patch-config",
  setup(build) {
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

    // Resolve bare node builtins to node: prefixed (for proper ESM resolution in Workers)
    build.onResolve({ filter: new RegExp(`^(${nodeBuiltins.join("|")})$`) }, (args) => {
      // Skip if already has node: prefix or is being resolved from node_modules internals
      return {
        path: `node:${args.path}`,
        external: true,
      };
    });

    // Also handle node: prefixed imports
    build.onResolve({ filter: /^node:/ }, (args) => ({
      path: args.path,
      external: true,
    }));

    // Cloudflare-specific modules
    build.onResolve({ filter: /^cloudflare:/ }, (args) => ({
      path: args.path,
      external: true,
    }));
  },
};

console.log("Building with esbuild...");

await esbuild.build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  outfile: "dist/index.js",
  format: "esm",
  target: "es2022",
  platform: "neutral",
  plugins: [patchConfigPlugin],
  define: {
    "process.env.NODE_ENV": '"production"',
  },
  logLevel: "warning",
  minify: false,
  conditions: ["workerd", "worker", "import", "module", "node"],
  mainFields: ["module", "main"],
  // Inject a require shim for CJS modules that need Node builtins
  banner: {
    js: `
import { createRequire as __workerCreateRequire__ } from "node:module";
import { fileURLToPath as __workerFileURLToPath__ } from "node:url";
const require = __workerCreateRequire__(__workerFileURLToPath__(import.meta.url || "file:///worker/index.js"));
`,
  },
});

console.log("✓ esbuild bundle complete");

// Post-process: remove new Function() calls
let code = readFileSync("dist/index.js", "utf-8");
let patches = 0;

// Patch ajv's makeValidate
if (code.includes("const makeValidate = new Function(")) {
  code = code.replaceAll(
    /const makeValidate = new Function\([^)]+\)/g,
    'const makeValidate = (() => { throw new Error("Runtime codegen disabled in Workers"); })'
  );
  patches++;
  console.log("✓ Patched ajv new Function");
}

// Patch typebox canUseRuntimeCodegen
if (code.includes('new Function("return true;")')) {
  code = code.replaceAll(
    'new Function("return true;")',
    '(() => { throw new Error("no eval"); })()'
  );
  patches++;
  console.log("✓ Patched typebox canUseRuntimeCodegen");
}

// Patch photon WASM new Function
if (code.includes("const ret = new Function(getStringFromWasm0(")) {
  code = code.replaceAll(
    /const ret = new Function\(getStringFromWasm0\([^)]+\)\)/g,
    'const ret = (() => { throw new Error("no eval"); })'
  );
  patches++;
  console.log("✓ Patched photon new Function");
}

// Check for remaining new Function() calls
const remaining = (code.match(/new Function\(/g) || []).length;
if (remaining > 0) {
  console.log(`⚠ ${remaining} remaining new Function() calls`);
}

if (patches > 0) {
  writeFileSync("dist/index.js", code);
}

console.log("Build complete!");
