import { build } from "esbuild";

await build({
  entryPoints: ["src/iife.ts"],
  outfile: "dist/widget.iife.js",
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2019",
});
