// Generate a small, versioned offline shell from Vite's production entry.
// Do not prefetch models, audio or inference code for the app library.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const html = await readFile('dist/index.html', 'utf8');
const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:css|js))"/g)].map(match => match[1]);
if (!assets.some(name => name.endsWith('.js')) || !assets.some(name => name.endsWith('.css'))) {
  throw new Error('Missing app entry assets');
}
const shell = ['/', ...assets, '/mark.svg', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'];
const template = await readFile('src/sw.js', 'utf8');
const hash = createHash('sha256').update(template);
for (const path of shell) hash.update(path === '/' ? html : await readFile('dist' + path));
await writeFile('dist/sw.js', template.replace('__VERSION__', hash.digest('hex').slice(0, 16))
  .replace('/*SHELL*/[]', JSON.stringify(shell)));
