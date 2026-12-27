// Makes a macOS .icns from an SVG or PNG without a Mac. Needs @resvg/resvg-wasm (pure WASM).
//   node make-icns.mjs <in.svg|in.png> <out.icns> [preview.png]
// Use a square source, for PNG at least 1024x1024. SVG text must be converted to paths:
// no fonts are loaded.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const [src, out, preview] = process.argv.slice(2);
if (!src || !out) throw new Error('usage: node make-icns.mjs <in.svg|in.png> <out.icns> [preview.png]');

const req = createRequire(path.join(process.env.TOOLING ?? process.cwd(), 'package.json'));
const { initWasm, Resvg } = req('@resvg/resvg-wasm');
await initWasm(fs.readFileSync(req.resolve('@resvg/resvg-wasm/index_bg.wasm')));

let svg = fs.readFileSync(src);
if (svg.subarray(1, 4).toString('latin1') === 'PNG') {
  const [w, h] = [svg.readUInt32BE(16), svg.readUInt32BE(20)];
  if (w !== h || w < 1024) throw new Error(`the PNG must be square and at least 1024x1024, not ${w}x${h}`);
  svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><image width="1024" height="1024" href="data:image/png;base64,${svg.toString('base64')}"/></svg>`;
} else {
  svg = svg.toString('utf8');
}

function render(size) {
  const image = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render();
  if (image.width !== size || image.height !== size) throw new Error('the image must be square');
  return { png: Buffer.from(image.asPng()), rgba: Buffer.from(image.pixels) };
}

/** Run-length coding of the old 16 and 32 pixel formats: 0x80+n-3 = run of n, n-1 = n literal bytes. */
function rle(channel) {
  const bytes = [];
  const runAt = (i) => {
    let n = 1;
    while (n < 130 && channel[i + n] === channel[i]) n++;
    return n;
  };
  for (let i = 0; i < channel.length; ) {
    const run = runAt(i);
    if (run >= 3) {
      bytes.push(0x80 + run - 3, channel[i]);
      i += run;
      continue;
    }
    const start = i;
    while (i < channel.length && i - start < 128 && runAt(i) < 3) i++;
    bytes.push(i - start - 1, ...channel.subarray(start, i));
  }
  return Buffer.from(bytes);
}

// resvg returns colours premultiplied by alpha; the old formats need them straight.
const channel = (rgba, c) =>
  Uint8Array.from({ length: rgba.length / 4 }, (_, i) => {
    const alpha = rgba[i * 4 + 3];
    return c === 3 ? alpha : alpha ? Math.min(255, Math.round((rgba[i * 4 + c] * 255) / alpha)) : 0;
  });
const chunk = (type, data) => {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'latin1');
  head.writeUInt32BE(data.length + 8, 4);
  return Buffer.concat([head, data]);
};

const chunks = [];
for (const [size, color, mask] of [[16, 'is32', 's8mk'], [32, 'il32', 'l8mk']]) {
  const { rgba } = render(size);
  chunks.push(chunk(color, Buffer.concat([0, 1, 2].map((c) => rle(channel(rgba, c))))));
  chunks.push(chunk(mask, Buffer.from(channel(rgba, 3))));
}
// type = pixel size: 128, 256, 512, 512@2x, 16@2x, 32@2x, 128@2x, 256@2x
for (const [type, size] of Object.entries({ ic07: 128, ic08: 256, ic09: 512, ic10: 1024, ic11: 32, ic12: 64, ic13: 256, ic14: 512 })) {
  chunks.push(chunk(type, render(size).png));
}
fs.writeFileSync(out, chunk('icns', Buffer.concat(chunks)));
if (preview) fs.writeFileSync(preview, render(1024).png);
console.log(`${out}: ${fs.statSync(out).size} bytes`);
