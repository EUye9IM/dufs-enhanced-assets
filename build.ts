import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const outDir = "dist";
rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(outDir, "assets"), { recursive: true });

const result = await Bun.build({
  entrypoints: ["./src/main.ts", "./src/style.css"],
  outdir: join(outDir, "assets"),
  target: "browser",
  minify: true,
  naming: "[name]-[hash].[ext]",
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

const outputs = result.outputs.map((output) => output.path);
const js = outputs.find((path) => path.endsWith(".js"));
const css = outputs.find((path) => path.endsWith(".css"));
if (!js || !css) {
  console.error("build failed: expected a JS and a CSS output", outputs);
  process.exit(1);
}

const html = readFileSync("index.html", "utf8")
  .replaceAll("__JS__", basename(js))
  .replaceAll("__CSS__", basename(css));

const libavVersion = "6.11.9.0.2";
const libavSrc = `node_modules/@libav.js/variant-webcodecs/dist`;
const libavOut = join(outDir, "libav", libavVersion);
mkdirSync(libavOut, { recursive: true });
const libavFiles = [
  "libav-webcodecs.mjs",
  `libav-${libavVersion}-webcodecs.wasm.mjs`,
  `libav-${libavVersion}-webcodecs.wasm.wasm`,
];
for (const file of libavFiles) {
  const source = join(libavSrc, file);
  if (!existsSync(source)) {
    console.error(`build failed: missing ${source} (run bun install)`);
    process.exit(1);
  }
  copyFileSync(source, join(libavOut, file));
}

writeFileSync(join(outDir, "index.html"), html);
cpSync("static", outDir, { recursive: true });

console.log(`built ${outDir}/`);
console.log(`  index.html`);
console.log(`  assets/${basename(js)}`);
console.log(`  assets/${basename(css)}`);
console.log(`  libav/${libavVersion}/ (${libavFiles.length} files)`);
