#!/usr/bin/env node
/**
 * Regenerate src/styles/noto-sans-sc.css from the pinned
 * @fontsource-variable/noto-sans-sc package (exact version in
 * package.json). Keeps only the chinese-simplified unicode-range
 * slices; latin/cyrillic/vietnamese/extra are dropped (the extra
 * rare-glyph slice alone is ~4.7 MB, rare glyphs fall back to the
 * system CJK font). URLs use the bare package path so Vite resolves
 * them through module resolution instead of a hard-coded relative
 * node_modules path. Run after bumping the package:
 *   npm run gen:noto-sans-sc
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = join(webRoot, "node_modules/@fontsource-variable/noto-sans-sc");
const { version } = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
const source = readFileSync(join(pkgDir, "index.css"), "utf8");

const blocks = source
  .split(/\n\s*\n/)
  .map((block) => block.trim())
  .filter((block) => block.includes("noto-sans-sc-chinese-simplified-"));

if (blocks.length === 0) {
  throw new Error("no chinese-simplified @font-face blocks found; package layout changed?");
}

const header = `/*
 * Noto Sans SC Variable (思源黑体, OFL-1.1) — chinese-simplified
 * unicode-range slices only, generated from
 * @fontsource-variable/noto-sans-sc@${version} index.css by
 * scripts/generate-noto-sans-sc-css.mjs (npm run gen:noto-sans-sc).
 * latin/cyrillic/vietnamese/extra slices are dropped (the extra
 * rare-glyph slice alone is ~4.7 MB; rare glyphs fall back to the
 * system CJK font). URLs use the bare package path for Vite module
 * resolution. font-display: swap and weight 100-900 come from the
 * package; browsers download only slices whose unicode-range
 * matches rendered text. Do not edit by hand.
 */
`;

const body = blocks
  .map((block) =>
    block.replaceAll(
      "url(./files/",
      "url(@fontsource-variable/noto-sans-sc/files/",
    ),
  )
  .join("\n\n");

const outPath = join(webRoot, "src/styles/noto-sans-sc.css");
writeFileSync(outPath, `${header}\n${body}\n`);
console.log(`wrote ${outPath} (${blocks.length} slices, package ${version})`);
