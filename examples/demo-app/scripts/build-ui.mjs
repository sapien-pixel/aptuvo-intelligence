// Bundles ui/app.ts (+ the ext-apps App bridge) and the @tributary/widget IIFE into ONE
// self-contained HTML file (inline JS and CSS, no external requests except the ingest endpoint).
//
//   node scripts/build-ui.mjs [--out <file>]     (default: dist/ui.html)
//
// Env (read at build time and embedded in the HTML):
//   DEMO_PUBLISHABLE_KEY  publishable widget key (trib_pub_...). Required when NODE_ENV=production.
//   TRIBUTARY_ENDPOINT    ingest base URL (default http://localhost:3000). Required, https://, when NODE_ENV=production.
// The secret project key (TRIBUTARY_KEY) is never read here.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { BRAND } from "@tributary/schema";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

const outArg = process.argv.indexOf("--out");
const out = outArg > 0 ? resolve(process.argv[outArg + 1]) : join(root, "dist", "ui.html");

const fail = (msg) => {
  console.error(`build-ui: ${msg}`);
  process.exit(1);
};

const isProd = process.env.NODE_ENV === "production";
let key = process.env.DEMO_PUBLISHABLE_KEY;
if (!key) {
  if (isProd) fail("DEMO_PUBLISHABLE_KEY is required when NODE_ENV=production (create one in the project settings).");
  key = `${BRAND.publishableKeyPrefix}dev`;
}
if (key.startsWith(BRAND.keyPrefix)) fail(`DEMO_PUBLISHABLE_KEY looks like a secret project key (${BRAND.keyPrefix}...); use a publishable key.`);
if (!key.startsWith(BRAND.publishableKeyPrefix)) fail(`DEMO_PUBLISHABLE_KEY must start with ${BRAND.publishableKeyPrefix}`);

const rawEndpoint = process.env.TRIBUTARY_ENDPOINT;
if (isProd && !rawEndpoint?.startsWith("https://")) {
  fail(
    `TRIBUTARY_ENDPOINT must be set to an https:// URL when NODE_ENV=production (got ${rawEndpoint ? JSON.stringify(rawEndpoint) : "nothing"}).`,
  );
}
const endpoint = (rawEndpoint ?? "http://localhost:3000").replace(/\/+$/, "");
try {
  new URL(endpoint);
} catch {
  fail(`TRIBUTARY_ENDPOINT is not a valid URL: ${endpoint}`);
}

// zod (pulled in by the MCP client the App bridge extends) ships ~260 KB of error-message
// locales that the bundle never uses; keep only English.
const stubZodLocales = {
  name: "stub-zod-locales",
  setup(b) {
    b.onResolve({ filter: /locales\/index\.js$/ }, (a) =>
      a.importer.includes(`${"/"}zod${"/"}`) ? { path: "zod-locales", namespace: "stub" } : undefined,
    );
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
      contents: 'export { default as en } from "zod/v4/locales/en.js";',
      resolveDir: root,
      loader: "js",
    }));
  },
};

const result = await esbuild.build({
  entryPoints: [join(root, "ui", "app.ts")],
  bundle: true,
  minify: true,
  format: "iife",
  platform: "browser",
  target: "es2020",
  write: false,
  legalComments: "none",
  define: {
    __TRIB_PUBLISHABLE_KEY__: JSON.stringify(key),
    __TRIB_ENDPOINT__: JSON.stringify(endpoint),
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  plugins: [stubZodLocales],
  logLevel: "warning",
});
const appJs = result.outputFiles[0].text;

const widgetPath = join(dirname(require.resolve("@tributary/widget")), "widget.iife.js");
let widgetJs;
try {
  widgetJs = readFileSync(widgetPath, "utf8");
} catch {
  fail(`widget bundle not found at ${widgetPath}; build @tributary/widget first`);
}

// Inline <script> bodies must not contain "</script" or "<!--".
const inlineSafe = (js) => js.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
const escAttr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const template = readFileSync(join(root, "ui", "index.html"), "utf8");
const css = readFileSync(join(root, "ui", "styles.css"), "utf8");
const html = template
  .replace("%%TRIBUTARY_ENDPOINT%%", () => escAttr(endpoint))
  .replace("%%STYLE%%", () => css)
  .replace("%%WIDGET%%", () => inlineSafe(widgetJs))
  .replace("%%APP%%", () => inlineSafe(appJs));

if (html.includes(BRAND.keyPrefix)) fail(`refusing to write UI HTML containing a secret key prefix (${BRAND.keyPrefix})`);
const secret = process.env.TRIBUTARY_KEY;
if (secret && html.includes(secret)) fail("refusing to write UI HTML containing TRIBUTARY_KEY");

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`build-ui: wrote ${out} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB, endpoint ${endpoint})`);
