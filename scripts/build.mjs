import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const isWatch = process.argv.includes('--watch');

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function findFileRecursive(dir, filename) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findFileRecursive(full, filename);
      if (hit) return hit;
    } else if (entry.name === filename) {
      return full;
    }
  }
  return null;
}

function copyStaticAssets() {
  fs.mkdirSync(DIST, { recursive: true });
  copyDir(path.join(ROOT, 'public'), DIST);

  const staticFiles = [
    ['src/offscreen/offscreen.html', 'offscreen.html'],
    ['src/workbench/workbench.html', 'workbench.html'],
    ['src/workbench/workbench.css', 'workbench.css'],
    ['src/options/options.html', 'options.html'],
    ['src/options/options.css', 'options.css'],
    ['src/pdf/pdf.html', 'pdf.html'],
    ['src/pdf/pdf.css', 'pdf.css'],
  ];
  for (const [fromRel, toRel] of staticFiles) {
    const src = path.join(ROOT, fromRel);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(DIST, toRel));
    }
  }

  // Copy ONNX Runtime Web asyncify WASM + MJS locally (MV3 forbids remote code)
  const wasmDestDir = path.join(DIST, 'assets', 'wasm');
  fs.mkdirSync(wasmDestDir, { recursive: true });

  const ortMjsSrc =
    findFileRecursive(path.join(ROOT, 'node_modules', '.pnpm'), 'ort-wasm-simd-threaded.asyncify.mjs') ||
    findFileRecursive(path.join(ROOT, 'node_modules', 'onnxruntime-web'), 'ort-wasm-simd-threaded.asyncify.mjs');
  const ortWasmSrc =
    findFileRecursive(path.join(ROOT, 'node_modules', '.pnpm'), 'ort-wasm-simd-threaded.asyncify.wasm') ||
    findFileRecursive(path.join(ROOT, 'node_modules', 'onnxruntime-web'), 'ort-wasm-simd-threaded.asyncify.wasm');

  if (!ortMjsSrc || !ortWasmSrc) {
    throw new Error(`Missing ONNX Runtime Web assets: mjs=${ortMjsSrc}, wasm=${ortWasmSrc}`);
  }

  fs.copyFileSync(ortMjsSrc, path.join(wasmDestDir, 'ort-wasm-simd-threaded.asyncify.mjs'));
  fs.copyFileSync(ortWasmSrc, path.join(wasmDestDir, 'ort-wasm-simd-threaded.asyncify.wasm'));

  // Copy pdf.js worker locally for 100% offline MV3 PDF reader
  const pdfWorkerSrc = path.join(ROOT, 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.min.mjs');
  if (!fs.existsSync(pdfWorkerSrc)) {
    throw new Error(`Missing pdf.js worker at ${pdfWorkerSrc}`);
  }
  const pdfDestDir = path.join(DIST, 'assets', 'pdf');
  fs.mkdirSync(pdfDestDir, { recursive: true });
  fs.copyFileSync(pdfWorkerSrc, path.join(pdfDestDir, 'pdf.worker.min.mjs'));
}

const browserOnlyPlugin = {
  name: 'transformers-browser-entry',
  setup(build) {
    build.onResolve({ filter: /^@huggingface\/transformers$/ }, () => ({
      path: fs.realpathSync(
        path.join(ROOT, 'node_modules', '@huggingface', 'transformers', 'dist', 'transformers.web.js'),
      ),
    }));
  },
};

const commonOptions = {
  bundle: true,
  sourcemap: false,
  target: ['chrome130'],
  logLevel: 'info',
  define: {
    'process.env.NODE_ENV': '"production"',
  },
};

const builds = [
  {
    ...commonOptions,
    entryPoints: [path.join(ROOT, 'src/background/index.ts')],
    outfile: path.join(DIST, 'background.js'),
    format: 'esm',
  },
  {
    ...commonOptions,
    entryPoints: [path.join(ROOT, 'src/content/index.ts')],
    outfile: path.join(DIST, 'content.js'),
    format: 'iife',
  },
  {
    ...commonOptions,
    entryPoints: [path.join(ROOT, 'src/content/youtube-hook.ts')],
    outfile: path.join(DIST, 'youtube-hook.js'),
    format: 'iife',
  },
  {
    ...commonOptions,
    entryPoints: [path.join(ROOT, 'src/workbench/index.ts')],
    outfile: path.join(DIST, 'workbench.js'),
    format: 'esm',
  },
  {
    ...commonOptions,
    entryPoints: [path.join(ROOT, 'src/options/index.ts')],
    outfile: path.join(DIST, 'options.js'),
    format: 'esm',
  },
  {
    ...commonOptions,
    entryPoints: [path.join(ROOT, 'src/pdf/index.ts')],
    outfile: path.join(DIST, 'pdf.js'),
    format: 'esm',
  },
  {
    ...commonOptions,
    entryPoints: [path.join(ROOT, 'src/offscreen/index.ts')],
    outfile: path.join(DIST, 'offscreen.js'),
    format: 'esm',
  },
  {
    ...commonOptions,
    entryPoints: [path.join(ROOT, 'src/offscreen/worker.ts')],
    outfile: path.join(DIST, 'offscreen-worker.js'),
    format: 'esm',
    plugins: [browserOnlyPlugin],
    external: ['sharp', 'onnxruntime-node'],
  },
  {
    ...commonOptions,
    entryPoints: [path.join(ROOT, 'src/offscreen/kokoro-worker.ts')],
    outfile: path.join(DIST, 'kokoro-worker.js'),
    format: 'esm',
    plugins: [browserOnlyPlugin],
    external: ['sharp', 'onnxruntime-node', 'fs', 'fs/promises', 'path'],
  },
];

async function run() {
  fs.rmSync(DIST, { recursive: true, force: true });
  copyStaticAssets();

  if (isWatch) {
    const contexts = await Promise.all(builds.map((cfg) => esbuild.context(cfg)));
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log('[InkTrans] Watching for changes...');
  } else {
    await Promise.all(builds.map((cfg) => esbuild.build(cfg)));
    console.log('[InkTrans] Build complete -> dist/');
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
