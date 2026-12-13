// One esbuild script: library bundles (ESM, IIFE, core-only) + the demo site. No config zoo.
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const r = (...p) => path.join(root, ...p);
const watch = process.argv.includes('--watch') || process.argv.includes('--serve');

fs.mkdirSync(r('dist'), { recursive: true });
fs.mkdirSync(r('site/lib'), { recursive: true });

const common = { bundle: true, target: 'es2020', legalComments: 'none', logLevel: 'warning', sourcemap: true };
const builds = [
  { ...common, entryPoints: [r('src/index.ts')], outfile: r('dist/tickframe.esm.js'), format: 'esm', minify: true },
  { ...common, entryPoints: [r('src/index.ts')], outfile: r('dist/tickframe.iife.js'), format: 'iife', globalName: 'Tickframe', minify: true },
  { ...common, entryPoints: [r('src/core/index.ts')], outfile: r('dist/tickframe-core.esm.js'), format: 'esm', minify: true },
  { ...common, entryPoints: [r('demo/main.ts')], outfile: r('site/app.js'), format: 'esm', minify: true },
  { ...common, entryPoints: [r('demo/harness.ts')], outfile: r('site/harness.js'), format: 'esm', minify: true },
];

function copyStatic() {
  for (const f of fs.readdirSync(r('demo'))) {
    if (/\.(html|css|svg|png|ico|txt)$/.test(f)) fs.copyFileSync(r('demo', f), r('site', f));
  }
  for (const f of ['tickframe.iife.js', 'tickframe.esm.js']) if (fs.existsSync(r('dist', f))) fs.copyFileSync(r('dist', f), r('site/lib', f));
}

// Type declarations for TypeScript consumers of dist/: tsc emits them, then '.ts' specifiers become the usual '.js'.
function emitTypes() {
  fs.rmSync(r('dist/types'), { recursive: true, force: true });
  execFileSync(process.execPath, [r('node_modules/typescript/bin/tsc'), '-p', r('tsconfig.types.json')], { stdio: 'inherit' });
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (f.endsWith('.d.ts')) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/(from\s+'\.{1,2}\/[^']+)\.ts'/g, "$1.js'"));
    }
  };
  walk(r('dist/types'));
}

function report() {
  for (const f of ['tickframe.esm.js', 'tickframe.iife.js', 'tickframe-core.esm.js']) {
    const buf = fs.readFileSync(r('dist', f));
    console.log(`  ${f.padEnd(24)} ${(buf.length / 1024).toFixed(1).padStart(6)} KB min   ${(zlib.gzipSync(buf).length / 1024).toFixed(1).padStart(5)} KB gzip`);
  }
}

if (watch) {
  for (const b of builds) {
    const ctx = await esbuild.context({ ...b, plugins: [{ name: 'static', setup(bld) { bld.onEnd(() => copyStatic()); } }] });
    await ctx.watch();
  }
  console.log('watching… (run `node server/server.ts` to serve site/)');
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
  copyStatic();
  emitTypes();
  report();
}
