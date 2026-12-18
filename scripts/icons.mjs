// Run with node scripts/icons.mjs after npx playwright install chromium.
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const assets = new URL('../public/', import.meta.url);
const source = await readFile(new URL('../artwork/rizuno.png', import.meta.url), 'base64');
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.evaluate(async data => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    document.body.append(image);
  }, source);

  const outputs = [
    ['rizuno-32.png', 32, 'rounded'],
    ['rizuno-192.png', 192, 'rounded'],
    ['rizuno-512.png', 512, 'rounded'],
    ['apple-touch-icon.png', 180, 'square'],
    ['rizuno-maskable-512.png', 512, 'maskable'],
  ];
  for (const [file, size, shape] of outputs) {
    const encoded = await page.evaluate(({ size, shape }) => {
      const image = document.images[0];
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      if (shape === 'rounded') {
        ctx.roundRect(0, 0, size, size, size * 0.225);
        ctx.clip();
      }
      // The master is optically centered, including the two small orange marks.
      // On adaptive launchers, keep both marks inside the 40% safe radius.
      const inset = shape === 'maskable' ? Math.ceil(size * 0.12) : 0;
      // Extend only the paper at each edge so the padding has no visible seam.
      // Each slice is [source start, source length, target start, target length].
      const side = image.naturalWidth;
      const edge = Math.round(side * 0.02);
      const slices = [[0, side, inset, size - 2 * inset]];
      if (inset) slices.push([0, edge, 0, inset], [side - edge, edge, size - inset, inset]);
      for (const [sx, sw, x, w] of slices) {
        for (const [sy, sh, y, h] of slices) {
          ctx.drawImage(image, sx, sy, sw, sh, x, y, w, h);
        }
      }
      return canvas.toDataURL('image/png').split(',')[1];
    }, { size, shape });
    await writeFile(new URL(file, assets), Buffer.from(encoded, 'base64'));
  }
} finally {
  await browser.close();
}
