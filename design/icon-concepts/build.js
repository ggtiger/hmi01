const sharp = require('sharp');
const fs = require('fs');
const path = require('path');

const OUT = __dirname;

const PALETTES = {
  light: { BG: '#F4F7FC', PRI: '#1C4B85', ACC: '#78A9DE', PAPER: '#F4F7FC' },
  dark:  { BG: '#0B2338', PRI: '#EAF4FF', ACC: '#4FA3E0', PAPER: '#0B2338' },
};

const clip = '<defs><clipPath id="inner"><circle cx="512" cy="512" r="336"/></clipPath></defs>';

// 正脸车（带后视镜）——各方案复用
function carFront(c) {
  return `
    <rect x="300" y="548" width="52" height="40" rx="18" fill="${c.PRI}"/>
    <rect x="672" y="548" width="52" height="40" rx="18" fill="${c.PRI}"/>
    <path d="M284 756 L284 632 Q284 596 326 586 L372 500 Q386 468 422 462
             L602 462 Q638 468 652 500 L698 586 Q740 596 740 632 L740 756
             Q740 788 706 788 L318 788 Q284 788 284 756 Z" fill="${c.PRI}"/>
    <path d="M438 562 Q438 526 476 522 L548 522 Q586 526 586 562 L594 650 L430 650 Z"
          fill="${c.PAPER}"/>
    <rect x="316" y="662" width="88" height="44" rx="22" fill="${c.PAPER}"/>
    <rect x="620" y="662" width="88" height="44" rx="22" fill="${c.PAPER}"/>
    <rect x="452" y="702" width="120" height="58" rx="18" fill="${c.PAPER}"/>
  `;
}

const concepts = {
  // A. 正脸车 + 大对勾：汽车检测合格徽章
  'a-car-check': (c) => `
    ${clip}
    <path d="M350 300 L446 396 L616 196" fill="none" stroke="${c.PRI}" stroke-width="78"
          stroke-linecap="round" stroke-linejoin="round"/>
    <g clip-path="url(#inner)">${carFront(c)}</g>`,

  // B. 正脸车 + 两侧雷达弧：智能检测/扫描
  'b-car-radar': (c) => `
    ${clip}
    <g clip-path="url(#inner)">
      <g fill="none" stroke="${c.ACC}" stroke-width="18" stroke-linecap="round">
        <path d="M284 578 a 70 70 0 0 0 0 130"/>
        <path d="M284 528 a 120 120 0 0 0 0 230"/>
        <path d="M740 578 a 70 70 0 0 1 0 130"/>
        <path d="M740 528 a 120 120 0 0 1 0 230"/>
      </g>
      ${carFront(c)}
    </g>`,

  // C. 方向盘 + 检测波形：踏板-方向盘性能检测
  'c-wheel-wave': (c) => `
    ${clip}
    <g clip-path="url(#inner)">
      <polyline points="250,300 350,300 392,252 438,352 480,276 516,300 774,300"
        fill="none" stroke="${c.ACC}" stroke-width="26"
        stroke-linecap="round" stroke-linejoin="round"/>
      <g fill="none" stroke="${c.PRI}" stroke-width="50" stroke-linecap="round">
        <circle cx="512" cy="606" r="196"/>
        <circle cx="512" cy="606" r="74"/>
        <line x1="512" y1="532" x2="512" y2="414"/>
        <line x1="448" y1="648" x2="352" y2="714"/>
        <line x1="576" y1="648" x2="672" y2="714"/>
      </g>
    </g>`,

  // D. 正脸车 + 检测波形：车辆 + 测试信号
  'd-car-wave': (c) => `
    ${clip}
    <g clip-path="url(#inner)">
      <polyline points="250,292 344,292 384,246 428,342 470,268 506,292 774,292"
        fill="none" stroke="${c.ACC}" stroke-width="24"
        stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="304" y="566" width="50" height="40" rx="18" fill="${c.PRI}"/>
      <rect x="670" y="566" width="50" height="40" rx="18" fill="${c.PRI}"/>
      <path d="M290 772 L290 652 Q290 618 330 608 L374 528 Q388 496 422 490
               L602 490 Q636 496 650 528 L694 608 Q734 618 734 652 L734 772
               Q734 802 700 802 L324 802 Q290 802 290 772 Z" fill="${c.PRI}"/>
      <path d="M440 588 Q440 554 476 550 L548 550 Q584 554 584 588 L592 670 L432 670 Z"
            fill="${c.PAPER}"/>
      <rect x="320" y="680" width="84" height="42" rx="21" fill="${c.PAPER}"/>
      <rect x="620" y="680" width="84" height="42" rx="21" fill="${c.PAPER}"/>
      <rect x="452" y="718" width="120" height="56" rx="18" fill="${c.PAPER}"/>
    </g>`,
};

function svg(c, name) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <rect x="0" y="0" width="1024" height="1024" rx="224" fill="${c.BG}"/>
  <circle cx="512" cy="512" r="372" fill="none" stroke="${c.PRI}" stroke-width="54"/>
  ${concepts[name](c)}
</svg>`;
}

(async () => {
  for (const [pname, c] of Object.entries(PALETTES)) {
    for (const name of Object.keys(concepts)) {
      const base = `${name}${pname === 'dark' ? '-dark' : ''}`;
      const s = svg(c, name);
      fs.writeFileSync(path.join(OUT, base + '.svg'), s);
      const buf = Buffer.from(s);
      for (const size of [1024, 256, 128, 48, 32]) {
        const suffix = size === 1024 ? '' : `-${size}`;
        await sharp(buf, { density: 144 }).resize(size, size)
          .png().toFile(path.join(OUT, `${base}${suffix}.png`));
      }
    }
  }
  console.log('done');
})().catch(e => { console.error(e); process.exit(1); });
