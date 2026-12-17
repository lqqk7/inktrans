import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const RELEASE = path.join(ROOT, 'release');

// 打包前先构建，避免把过期的 dist 打进发布包
execFileSync(process.execPath, [path.join(__dirname, 'build.mjs')], { cwd: ROOT, stdio: 'inherit' });

const manifest = JSON.parse(fs.readFileSync(path.join(DIST, 'manifest.json'), 'utf8'));
const version = manifest.version;
fs.mkdirSync(RELEASE, { recursive: true });

const zipName = `inktrans-${version}.zip`;
const zipPath = path.join(RELEASE, zipName);
fs.rmSync(zipPath, { force: true });

execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: DIST });

const buf = fs.readFileSync(zipPath);
const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
const sizeMB = (buf.length / 1024 / 1024).toFixed(2);

console.log(`Packed ${zipPath}`);
console.log(`Size:   ${sizeMB} MB (${buf.length} bytes)`);
console.log(`SHA256: ${sha256}`);
