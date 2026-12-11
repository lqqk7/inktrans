import * as esbuild from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, '.test-build');

const testFiles = fs
  .readdirSync(path.join(ROOT, 'tests'))
  .filter((f) => f.endsWith('.test.ts'))
  .map((f) => path.join(ROOT, 'tests', f));

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

try {
  await esbuild.build({
    entryPoints: testFiles,
    outdir: OUT_DIR,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outExtension: { '.js': '.mjs' },
  });

  const builtFiles = fs
    .readdirSync(OUT_DIR)
    .filter((f) => f.endsWith('.mjs'))
    .map((f) => path.join(OUT_DIR, f));

  execFileSync(process.execPath, ['--test', ...builtFiles], { stdio: 'inherit' });
} finally {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
}
