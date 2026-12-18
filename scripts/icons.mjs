// Run with node scripts/icons.mjs after npx playwright install chromium.
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const assets = new URL('../public/', import.meta.url);
const mark = await readFile(new URL('mark.svg', assets), 'utf8');
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  // Extend the gradient to the corners. Keep the speech bubble inside the
  // maskable safe area, a circle with a radius of 40% of the icon width.
  for (const size of [192, 512, 180]) {
    const encoded = await page.evaluate(async ({ size, mark }) => {
      const svg = new DOMParser().parseFromString(mark, 'image/svg+xml').documentElement;
      svg.setAttribute('width', size);
      svg.setAttribute('height', size);
      svg.querySelector('rect').removeAttribute('rx');
      svg.querySelector('g').setAttribute('transform', 'translate(24 24) scale(.94) translate(-24 -24)');
      const image = new Image();
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.outerHTML);
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.drawImage(image, 0, 0);
      return canvas.toDataURL('image/png').split(',')[1];
    }, { size, mark });
    const file = size === 180 ? 'apple-touch-icon.png' : `icon-${size}.png`;
    await writeFile(new URL(file, assets), Buffer.from(encoded, 'base64'));
  }
} finally {
  await browser.close();
}
