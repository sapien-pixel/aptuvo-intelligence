import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const LIMIT = 5120;
const size = gzipSync(readFileSync("dist/widget.iife.js"), { level: 9 }).length;
console.log(`widget.iife.js: ${size} bytes gzipped (limit ${LIMIT})`);
if (size > LIMIT) {
  console.error("size check failed");
  process.exit(1);
}
