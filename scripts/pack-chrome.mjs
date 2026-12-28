import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extDir = path.join(root, 'extension');
const distDir = path.join(root, 'dist');
const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));

fs.mkdirSync(distDir, { recursive: true });
const outFile = path.join(distDir, `media-remote-chrome-v${manifest.version}.zip`);
if (fs.existsSync(outFile)) fs.unlinkSync(outFile);

execFileSync(
  'zip',
  ['-r', outFile, '.', '-x', 'manifest.firefox.json', 'icons/icon.svg', '*.DS_Store'],
  { cwd: extDir, stdio: 'inherit' }
);

const stat = fs.statSync(outFile);
console.log(`\nPacked Chrome Web Store zip: ${outFile} (${stat.size} bytes)`);
