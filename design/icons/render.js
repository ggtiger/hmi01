const sharp = require('sharp');
const fs = require('fs');
const path = require('path');
(async () => {
  const dir = __dirname;
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.svg'));
  for (const f of files) {
    const svg = fs.readFileSync(path.join(dir, f));
    const base = f.replace('.svg', '');
    await sharp(svg, { density: 144 }).resize(1024, 1024).png().toFile(path.join(dir, base + '.png'));
    await sharp(svg, { density: 144 }).resize(256, 256).png().toFile(path.join(dir, base + '-256.png'));
    await sharp(svg, { density: 144 }).resize(48, 48).png().toFile(path.join(dir, base + '-48.png'));
  }
  console.log('done');
})().catch(e => { console.error(e); process.exit(1); });
