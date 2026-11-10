import type { LandscapeParameters, LandscapePalette, LandscapeScene } from './landscape-template';

const SKETCH_CINNABAR = '#b8472f';
const SKETCH_CINNABAR_LINE = '#7f2f21';
const INK_STROKE = { hair: .8, fine: 1.2, main: 1.6, heavy: 2.4 };
const INK_ALPHA = { faint: .16, soft: .3, mid: .45, strong: .62 };

// The saved atmosphere and live gallery share a deterministic, low-horizon scroll.
const unit = (seed: number, salt: number) => {
  const n = Math.sin(seed * .0129898 + salt * 78.233) * 43758.5453;
  return n - Math.floor(n);
};
const f = (n: number) => n.toFixed(1);

function range(seed: number, base: number, height: number, count: number, focusOverride?: number) {
  // A golden-ratio bias gives one side a taller principal group and lets the
  // other dissolve into low foothills, instead of an evenly saw-toothed ridge.
  const focus = focusOverride ?? (unit(seed, 404) < .5 ? .24 : .76);
  const golden = .618;
  const weights = Array.from({ length: count }, (_, i) => {
    const center = (i + .5) / count;
    const proximity = 1 - Math.min(1, Math.abs(center - focus) * 2.25);
    return (1 + golden * Math.pow(proximity, 1.35)) * (.72 + unit(seed, i + 30) * .56);
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  let x = -80;
  let valley = base;
  let d = `M-80 ${base}`;
  for (let i = 0; i < count; i++) {
    const start = x;
    const width = 1760 * weights[i] / totalWeight;
    x += width;
    const center = (i + .5) / count;
    const proximity = 1 - Math.min(1, Math.abs(center - focus) * 2.25);
    const dominance = .34 + .48 * Math.pow(proximity, 1.35);
    const crest = base - height * dominance * (.58 + unit(seed, i + 40) * .42);
    const apex = start + width * (.36 + unit(seed, i + 30) * .26);
    const nextValley = i === count - 1 ? base : base - height * dominance * (.16 + unit(seed, i + 60) * .18);
    d += ` C${f(start + width * .18)} ${f(valley)} ${f(apex - width * .2)} ${f(crest)} ${f(apex)} ${f(crest)}`;
    d += ` S${f(start + width * .83)} ${f(nextValley)} ${f(start + width)} ${f(nextValley)}`;
    valley = nextValley;
  }
  return `${d}L1680 930H-80Z`;
}

function pine(x: number, y: number, scale = .6) {
  return `<g transform="translate(${f(x)} ${f(y)}) scale(${scale})" data-landscape-feature="ancient-pine">
    <path d="M0 0Q-14-54 20-108Q38-156 14-204M5-39Q-31-80-88-96M20-103Q58-125 110-122M20-149Q-17-172-54-166" fill="none" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.strong}" stroke-width="${INK_STROKE.heavy}"/>
    <g fill="var(--pine)" fill-opacity="${INK_ALPHA.strong}">
      <path d="M-124-98Q-116-128-83-121Q-70-140-47-121Q-18-127 5-101Q-50-82-124-98Z"/>
      <path d="M24-125Q44-154 66-145Q82-164 109-145Q137-146 153-127Q95-111 24-125Z"/>
      <path d="M-81-168Q-65-193-42-186Q-20-205 1-185Q23-189 43-169Q-12-151-81-168Z"/>
      <path d="M-20-209Q-8-232 13-224Q34-236 58-213Q26-196-20-209Z"/>
    </g><path d="M-96-102l18-15m-1 18 16-19m105-12 14-17m1 18 18-17m-102-40 12-14m7 16 13-15" fill="none" stroke="var(--ink)" stroke-width="${INK_STROKE.hair}" opacity="${INK_ALPHA.soft}"/>
  </g>`;
}

function house(x: number, y: number, scale = .6) {
  return `<g transform="translate(${f(x)} ${f(y)}) scale(${scale})" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.main}">
    <path d="M-66 0V-67L-53-67V-85L-39-85V-104L-24-104V-82H35V-99H49V-78H65V0Z" fill="var(--paper)"/>
    <path d="M-75-61L0-101 75-61 60-55 0-86-60-55Z" fill="var(--ink)" fill-opacity="${INK_ALPHA.strong}" stroke="none"/>
    <path d="M-11 0V-37H12V0M-45-45h18v19h-18ZM30-45h18v19H30Z" fill="var(--wash)" stroke="none"/>
    <path d="M-68 6H70" fill="none"/>
  </g>`;
}

function pavilion(x: number, y: number, scale = .62) {
  return `<g transform="translate(${f(x)} ${f(y)}) scale(${scale})" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.strong}" stroke-width="${INK_STROKE.main}">
    <path d="M-70 0H70M-42 0V-76M42 0V-76M-47-74H47" fill="none"/>
    <path d="M-80-70Q-45-75 0-118Q42-77 80-70Q36-57 0-65Q-40-59-80-70Z" fill="var(--accent)" fill-opacity="${INK_ALPHA.strong}"/>
    <path d="M-54 0V-23H54V0M-30-23V0M0-23V0M30-23V0M0-118V-133" fill="none"/>
  </g>`;
}

function willow(x: number, y: number, seed: number) {
  return `<g transform="translate(${f(x)} ${f(y)}) scale(.6)" data-landscape-feature="willow" fill="none" stroke="var(--pine)" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.main}">
    <path d="M0 0Q30-60 7-116M7-116Q-57-155-112-105M7-116Q67-156 119-109"/>
    ${Array.from({ length: 15 }, (_, i) => `<path d="M${-110 + i * 16} ${f(-109 - Math.sin(i / 14 * Math.PI) * 33)}q14 36-5 ${f(58 + unit(seed, i + 720) * 40)}" stroke-width="${INK_STROKE.hair}"/>`).join('')}
  </g>`;
}

function bamboo(x: number, y: number, scale: number, seed: number) {
  return `<g transform="translate(${f(x)} ${f(y)}) scale(${scale})" data-landscape-feature="bamboo-grove" fill="none" stroke="var(--pine)" stroke-linecap="round">
    <path d="M0 0C8-60-10-118 8-180" stroke-width="${INK_STROKE.heavy}" stroke-opacity="${INK_ALPHA.strong}"/>
    ${Array.from({ length: 6 }, (_, i) => `<path d="M${f(2 + unit(seed, i + 810) * 10)} ${f(-34 - i * 26)}q${f(22 + unit(seed, i + 811) * 18)} ${f(-8 - unit(seed, i + 812) * 8)} ${f(44 + unit(seed, i + 813) * 20)} ${f(-2 - unit(seed, i + 814) * 10)}" stroke-width="${INK_STROKE.main}" stroke-opacity="${INK_ALPHA.mid}"/>`).join('')}
    <path d="M8 0h-16M2-44h-14M10-88h-13" stroke-width="${INK_STROKE.fine}" stroke-opacity="${INK_ALPHA.mid}"/>
  </g>`;
}

function stoneBridge() {
  return `<g transform="translate(650 700)" data-landscape-feature="west-lake-bridge" fill="var(--paper)" stroke="var(--ink)" stroke-width="${INK_STROKE.main}" stroke-opacity="${INK_ALPHA.mid}">
    <path d="M-330 6C-258-74 258-74 330 6L330 30C258-46 -258-46 -330 30Z"/>
    ${[-212, 0, 212].map((x) => `<path d="M${x - 58} 30L${x - 58} 22A58 58 0 0 1 ${x + 58} 22L${x + 58} 30Z" fill="var(--water)" stroke-width="${INK_STROKE.fine}"/>`).join('')}
    <path d="M-322-2C-252-80 252-80 322-2" fill="none" stroke-width="${INK_STROKE.fine}"/>
    ${Array.from({ length: 9 }, (_, i) => `<path d="M${-302 + i * 76} ${f(-3 - Math.sin(i / 8 * Math.PI) * 12)}v${f(18 + Math.sin(i / 8 * Math.PI) * 9)}" fill="none" stroke-width="${INK_STROKE.hair}"/>`).join('')}
    ${Array.from({ length: 36 }, (_, i) => `<path d="M${-310 + i * 17} 20q3 9-2 15" fill="none" stroke-width="${INK_STROKE.hair}" stroke-opacity="${INK_ALPHA.faint}"/>`).join('')}
  </g>`;
}

function leifengPagoda(x: number, y: number) {
  return `<g transform="translate(${f(x)} ${f(y)}) scale(.38)" data-landscape-feature="leifeng-pagoda" fill="var(--paper)" stroke="var(--ink)" stroke-width="${INK_STROKE.main}" stroke-opacity="${INK_ALPHA.mid}">
    ${Array.from({ length: 4 }, (_, i) => {
      const width = 58 - i * 9;
      return `<path d="M${-width} ${-i * 40}h${width * 2}v-32h${-width * 2}Z"/><path d="M${-width - 17} ${-i * 40 - 32}Q0 ${-i * 40 - 42} ${width + 17} ${-i * 40 - 32}Z" fill="var(--accent)" stroke="none"/>`;
    }).join('')}<path d="M0-160v-26" fill="none"/>
  </g>`;
}

function redRoof(x: number, y: number, scale: number) {
  return `<g transform="translate(${f(x)} ${f(y)}) scale(${scale})" data-landscape-feature="qingdao-roof">
    <path d="M-29 0V-17h58V0Z" fill="var(--paper)" stroke="var(--ink)" stroke-width="${INK_STROKE.fine}" stroke-opacity="${INK_ALPHA.soft}"/>
    <path d="M-40-17L0-42 40-17Z" fill="${SKETCH_CINNABAR}" stroke="${SKETCH_CINNABAR_LINE}" stroke-width="${INK_STROKE.hair}"/>
  </g>`;
}

function coastPier(seed: number) {
  return `<g data-landscape-feature="qingdao-pier">
    <path d="M920 726L1180 712 1180 734 920 750Z" fill="var(--paper)" stroke="var(--ink)" stroke-width="${INK_STROKE.main}" stroke-opacity="${INK_ALPHA.mid}"/>
    ${Array.from({ length: 6 }, (_, i) => `<path d="M${946 + i * 44} ${f(732 + i * -2)}v${f(50 + unit(seed, i + 850) * 30)}" stroke="var(--ink)" stroke-width="4" stroke-opacity="${INK_ALPHA.soft}"/>`).join('')}
    <g transform="translate(1062 717)" data-landscape-feature="huilan-pavilion" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.main}">
      <path d="M-30 0h60M-20 0V-38M20 0V-38" fill="none"/>
      <path d="M-44-36Q0-58 44-36Q18-24 0-30Q-20-24-44-36Z" fill="${SKETCH_CINNABAR}" stroke="${SKETCH_CINNABAR_LINE}"/>
      <path d="M-24 0V-10H24V0M0-58V-68" fill="none"/>
    </g>
    <g transform="translate(1164 719)" data-landscape-feature="red-white-lighthouse" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.fine}">
      <path d="M-20 0-11-158H11L20 0Z" fill="var(--paper)"/>
      ${[-124, -79, -34].map((y) => `<path d="M${-13 - y / 42} ${y}H${13 - y / 42}" stroke="${SKETCH_CINNABAR}" stroke-width="11" stroke-opacity="${INK_ALPHA.strong}"/>`).join('')}
      <path d="M-17-158V-186H17V-158ZM-23-186L0-211 23-186Z" fill="${SKETCH_CINNABAR}" stroke="${SKETCH_CINNABAR_LINE}"/>
      <path d="M-11-168-100-188M11-168 100-188" opacity="${INK_ALPHA.faint}" fill="none"/>
    </g>
  </g>`;
}

function motif(kind: LandscapeParameters['motif'], seed: number, scene: LandscapeScene) {
  const x = 1060 + unit(seed, 601) * 220, y = 794;
  if (scene === 'jiangnan' && kind === 'bridge') return stoneBridge();
  if (scene === 'karst' && kind === 'pavilion') return `<g data-landscape-feature="karst-pavilion">${pavilion(765, 714, .76)}</g>`;
  if (scene === 'coast' && kind === 'lighthouse') return coastPier(seed);
  switch (kind) {
    case 'pine': return pine(1360 + unit(seed, 602) * 100, 850, .64);
    case 'boat': return `<g transform="translate(${f(870 + unit(seed, 603) * 230)} 798) scale(.65)" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.fine}"><path d="M-70-4Q0 14 70-4L48 16Q0 25-51 13Z" fill="var(--accent)"/><path d="M-31-2Q-27-43 8-37Q31-33 38 0Z" fill="var(--paper)"/><path d="M-15-31V-3M2-36V0M19-30V0M55-12L91 28M-85 30Q0 40 85 27" fill="none"/></g>`;
    case 'bridge': return `<g transform="translate(${f(x)} 750) scale(.62)" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.main}"><path d="M-205 44Q0-152 205 44V65Q0-105-205 65Z" fill="var(--paper)"/><path d="M-195 35Q0-133 195 35" fill="none"/>${Array.from({ length: 11 }, (_, i) => `<path d="M${-180 + i * 36} ${f(27 - Math.sin(i / 10 * Math.PI) * 83)}v-19" fill="none"/>`).join('')}</g>`;
    case 'pavilion': return pavilion(x, y);
    case 'pagoda': return `<g transform="translate(${f(x)} ${y}) scale(.6)" fill="var(--paper)" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.fine}">${Array.from({ length: 5 }, (_, i) => { const w = 48 - i * 6, h = -i * 38; return `<path d="M${-w} ${h}v-28h${w * 2}v28Z"/><path d="M${-w - 17} ${h - 28}Q-20 ${h - 36} 0 ${h - 51}Q20 ${h - 36} ${w + 17} ${h - 28}Z" fill="var(--ink)" fill-opacity="${INK_ALPHA.strong}" stroke="none"/><path d="M-12 ${h - 4}v-17h24v17" fill="var(--wash)"/>`; }).join('')}<path d="M0-205v-35" fill="none"/></g>`;
    case 'village': return [house(x - 110, y, .55), house(x, y - 10, .68), house(x + 105, y + 2, .6)].join('');
    case 'lighthouse': return `<g transform="translate(${f(x)} ${y}) scale(.62)" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.main}"><path d="M-30 0-17-174H17L30 0Z" fill="var(--paper)"/><path d="M-19-45H19M-22-87H22M-23-129H23" stroke="var(--accent)" stroke-width="${INK_STROKE.heavy}" stroke-opacity="${INK_ALPHA.strong}"/><path d="M-25-174V-204H25V-174ZM-33-204L0-230 33-204Z" fill="var(--accent)"/><path d="M-17-184L-130-208M17-184 138-208" opacity="${INK_ALPHA.faint}" fill="none"/></g>`;
    case 'snowpeak': return `<g transform="translate(${f(x - 230)} 762) scale(.6)"><path d="M-270 0Q-170-65-95-146Q-70-132-42-105Q0-159 44-214Q80-179 105-152Q178-68 235 0Z" fill="var(--wash)" opacity="${INK_ALPHA.mid}"/><path d="M-137-106-95-146-42-105 44-214 105-152 142-101 101-131 78-111 44-177 20-129-4-145-42-84-74-116-95-125Z" fill="var(--paper)" opacity="${INK_ALPHA.strong}"/></g>`;
  }
}

function mist(seed: number, y: number, count = 3) {
  return `<g fill="var(--mist)">${Array.from({ length: count }, (_, i) => { const x = -140 + unit(seed, i + 80) * 280, top = y + i * 43; return `<path d="M${f(x)} ${top}Q310 ${top - 28} 630 ${top - 5}T1140 ${top - 15}T1740 ${top + 10}L1720 ${top + 60}Q1140 ${top + 25} 780 ${top + 48}T-140 ${top + 60}Z" opacity="${.2 + i * .08}"/>`; }).join('')}</g>`;
}

function mountainLayers(seed: number, ridge: number, snow = false) {
  return Array.from({ length: 3 }, (_, i) => {
    // Even the highest saved ridge keeps its crest below the 500px sky reserve.
    const base = 580 + i * 55, height = 70 + ridge * .1 + i * 35;
    return `<g data-landscape-layer="ridge-${i}" data-landscape-base="${base}" data-landscape-height="${f(height)}" opacity="${.16 + i * .1}"><path d="${range(seed + i * 31, base, height, 5 + i)}" fill="var(--wash)" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.faint}" stroke-width="${INK_STROKE.hair}"/>${snow ? Array.from({ length: 4 }, (_, j) => { const x = 140 + j * 380 + unit(seed + i, j) * 70, y = base - height * (.55 + unit(seed + i, j + 4) * .4); return `<path d="M${f(x - 34)} ${f(y + 30)}Q${f(x)} ${f(y)} ${f(x + 47)} ${f(y + 38)}L${f(x + 14)} ${f(y + 24)}L${f(x)} ${f(y + 12)}L${f(x - 12)} ${f(y + 27)}Z" fill="var(--paper)" opacity="${INK_ALPHA.strong}"/>`; }).join('') : ''}</g>${mist(seed + i, base - 8, 1)}`;
  }).join('');
}

function water(id: string, y = 700) {
  return `<path d="M-10 ${y}Q340 ${y - 24} 790 ${y - 2}T1610 ${y - 16}V920H-10Z" fill="url(#${id}-water)" opacity="${INK_ALPHA.strong}"/>`;
}

function sceneBody(scene: LandscapeScene, p: LandscapeParameters, seed: number, id: string) {
  const height = 95 + p.ridge * .55;
  const hatch = Array.from({ length: 30 }, (_, i) => { const x = unit(seed, i + 301) * 1600, y = 650 + unit(seed, i + 302) * 160; return `<path d="M${f(x)} ${f(y)}q-8 19 5 38m-1-27q-5 14 5 23"/>`; }).join('');
  if (scene === 'gorge') {
    const shift = (unit(seed, 20) - .5) * 180;
    return mountainLayers(seed, p.ridge, true) + water(id, 780) +
      `<path d="M-40 890V720Q80 602 230 642Q370 592 490 686Q580 731 670 760L540 900Z" fill="var(--pine)" opacity="${INK_ALPHA.soft}"/><path d="M1660 890V710Q1530 595 1400 640Q1280 598 1160 699Q1050 738 968 784L1090 900Z" fill="var(--wash)" opacity="${INK_ALPHA.mid}"/>` +
      `<g data-landscape-feature="terraced-waterfall">${Array.from({ length: 3 }, (_, i) => { const x = 800 + shift - i * 25, y = 650 + i * 59; return `<path d="M${f(x - 54)} ${y}Q${f(x)} ${y - 8} ${f(x + 56)} ${y + 4}Q${f(x + 48)} ${y + 27} ${f(x + 30)} ${y + 54}Q${f(x - 12)} ${y + 66} ${f(x - 60)} ${y + 52}Z" fill="var(--paper)" opacity="${INK_ALPHA.strong}"/>${Array.from({ length: 8 }, (_, j) => `<path d="M${f(x - 40 + j * 10)} ${y + 7}q4 24-13 43" fill="none" stroke="var(--water)" stroke-width="${INK_STROKE.hair}" opacity="${INK_ALPHA.mid}"/>`).join('')}`; }).join('')}</g>` +
      `<g data-landscape-feature="calcite-pools">${Array.from({ length: 4 }, (_, i) => { const x = 755 + shift - i * 25 + (unit(seed, i + 120) - .5) * 40, y = 690 + i * 44, w = 155 + i * 93; return `<path d="M${f(x - w)} ${y}Q${f(x - w * .58)} ${y - 21} ${f(x - 30)} ${y - 14}Q${f(x + w * .42)} ${y - 28} ${f(x + w)} ${y - 5}Q${f(x + w + 22)} ${y + 17} ${f(x + 45)} ${y + 28}Q${f(x - w * .55)} ${y + 35} ${f(x - w)} ${y + 12}Z" fill="url(#${id}-water)" fill-opacity="${INK_ALPHA.strong}" stroke="var(--accent)" stroke-opacity="${INK_ALPHA.strong}" stroke-width="${INK_STROKE.main}"/><path d="M${f(x - w + 15)} ${y + 13}Q${f(x)} ${y + 35} ${f(x + w - 8)} ${y + 4}" fill="none" stroke="var(--paper)" stroke-width="${INK_STROKE.hair}" opacity="${INK_ALPHA.strong}"/>${Array.from({ length: 5 }, (_, j) => `<path d="M${f(x - w * .55 + j * w * .22)} ${y + 8 + (j % 3) * 4}q18-2 ${25 + j * 6} 0" fill="none" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.faint}" stroke-width="${INK_STROKE.hair}"/>`).join('')}`; }).join('')}</g>` +
      `<g opacity="${INK_ALPHA.strong}">${Array.from({ length: 12 }, (_, i) => pine(70 + i * 132, 708 + unit(seed, i + 50) * 54, .13 + unit(seed, i + 51) * .1)).join('')}</g><path d="M20 817Q180 770 382 802L478 834" fill="none" stroke="var(--accent)" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.main}"/>${pine(1360, 878, .58)}`;
  }
  if (scene === 'peaks' || scene === 'cliff') {
    return mountainLayers(seed, p.ridge) + `<path d="${range(seed + 73, 805, height, scene === 'cliff' ? 5 : 9)}" fill="var(--wash)" opacity="${INK_ALPHA.mid}"/><g fill="none" stroke="var(--ink)" opacity="${INK_ALPHA.faint}" stroke-width="${INK_STROKE.hair}">${hatch}</g>${mist(seed, 716, 2)}` +
      (scene === 'cliff' ? `<path d="M950 869Q978 832 996 809T1037 760Q1080 743 1119 ${f(720 - p.ridge * .3)}" fill="none" stroke="var(--accent)" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.main}"/>${pavilion(1119, 720 - p.ridge * .3, .55)}` : pine(1440, 876, .62));
  }
  if (scene === 'tianchi') return mountainLayers(seed, p.ridge, true) + `<path d="M-40 920V735Q140 ${f(695 - p.ridge * .3)} 320 732Q810 649 1260 727Q1410 651 1640 727V920Z" fill="var(--wash)" opacity="${INK_ALPHA.mid}"/><ellipse cx="810" cy="773" rx="${f(530 + unit(seed, 21) * 90)}" ry="81" fill="url(#${id}-water)" opacity="${INK_ALPHA.strong}"/><path d="M240 778Q740 660 1400 761M300 799Q870 873 1370 792" fill="none" stroke="var(--paper)" stroke-width="${INK_STROKE.main}" opacity="${INK_ALPHA.strong}"/>${mist(seed, 684, 1)}${pine(1400, 885, .58)}`;
  if (scene === 'jiangnan') {
    const distantMountains = [
      { base: 690, height: 78 + p.ridge * .28, count: 7, opacity: INK_ALPHA.faint },
      { base: 714, height: 54 + p.ridge * .22, count: 6, opacity: INK_ALPHA.faint },
    ].map((layer, index) => `<g opacity="${layer.opacity}"><path d="${range(seed + index * 23, layer.base, layer.height, layer.count)}" fill="var(--wash)" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.faint}" stroke-width="${INK_STROKE.hair}"/></g>`).join('');
    return distantMountains + water(id, 718) + `<path d="M0 727Q260 699 470 722T980 712T1600 719" fill="none" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.soft}" stroke-width="${INK_STROKE.main}"/>${willow(320, 716, seed)}${willow(510, 710, seed + 2)}${willow(955, 712, seed + 4)}${leifengPagoda(1185, 574)}<g transform="translate(1240 764) scale(.55)" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.fine}"><path d="M-42-4Q0 10 44-5L27 11Q-4 17-34 8Z" fill="var(--accent)"/><path d="M-19-2Q-14-32 7-27Q24-24 27-2Z" fill="var(--paper)"/><path d="M-8-26V-2M6-28V-2M36-8 62 21" fill="none"/></g>${mist(seed, 683, 1)}`;
  }
  if (scene === 'huizhou') return mountainLayers(seed, p.ridge) + water(id, 718) + `<path d="M0 727Q260 699 470 722T980 712T1600 719" fill="none" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.soft}" stroke-width="${INK_STROKE.main}"/>${Array.from({ length: 8 }, (_, i) => house(100 + i * 192 + unit(seed, i + 710) * 25, 717 + unit(seed, i + 711) * 14, .55 + unit(seed, i + 712) * .15)).join('')}${willow(185, 746, seed)}${willow(1450, 744, seed + 1)}${mist(seed, 683, 1)}`;
  if (scene === 'karst') {
    const peaks = [
      { base: 742, height: 70 + p.ridge * .42, count: 4, opacity: INK_ALPHA.faint, stroke: INK_ALPHA.faint, focus: .24 },
      { base: 774, height: 104 + p.ridge * .50, count: 5, opacity: INK_ALPHA.soft, stroke: INK_ALPHA.faint, focus: .58 },
      { base: 806, height: 132 + p.ridge * .48, count: 6, opacity: INK_ALPHA.mid, stroke: INK_ALPHA.faint, focus: .78 },
    ].map((layer, index) => `<g opacity="${layer.opacity}"><path d="${range(seed + index * 37, layer.base, layer.height, layer.count, layer.focus)}" fill="var(--wash)" stroke="var(--ink)" stroke-opacity="${layer.stroke}" stroke-width="${INK_STROKE.fine}"/></g>${index < 2 ? mist(seed + 300 + index * 100, 672 + index * 44, 1) : ''}`).join('');
    return peaks + water(id, 782) + `<path d="M0 900V826Q190 782 390 820Q540 792 720 828T1120 818L1180 900Z" fill="var(--pine)" opacity="${INK_ALPHA.faint}"/>${bamboo(430, 726, 1.02, seed)}${bamboo(505, 730, .84, seed + 3)}${bamboo(1015, 728, .82, seed + 5)}${bamboo(1088, 724, 1, seed + 7)}<path d="M500 758Q650 738 820 756T1120 748" fill="none" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.faint}" stroke-width="${INK_STROKE.fine}"/>${mist(seed, 706, 2)}`;
  }
  if (scene === 'desert') return Array.from({ length: 5 }, (_, i) => { const y = 580 + i * 65, h = 45 + p.ridge * .35, x = 360 + unit(seed, i + 96) * 300; return `<path d="M0 ${y + 35}Q${f(x)} ${f(y - h)} 800 ${y + 25}T1600 ${y}V930H0Z" fill="${i % 2 ? 'var(--accent)' : 'var(--wash)'}" opacity="${.16 + i * .08}"/><path d="M0 ${y + 35}Q${f(x)} ${f(y - h)} 800 ${y + 25}T1600 ${y}" fill="none" stroke="var(--paper)" stroke-width="${INK_STROKE.hair}" opacity="${INK_ALPHA.mid}"/>`; }).join('') + `<path d="M820 811Q1020 735 1160 807Q990 775 893 842Q851 836 820 811Z" fill="url(#${id}-water)"/>`;
  if (scene === 'coast') {
    const horizon = 706 - p.ridge * .18;
    const waveShift = (unit(seed, 870) - .5) * 96;
    return water(id, horizon) + `<g data-landscape-feature="qingdao-coast"><path d="M0 930V${f(652 - p.ridge * .12)}Q115 600 240 628T500 688Q575 705 580 760L580 930Z" fill="var(--wash)" opacity="${INK_ALPHA.strong}"/><path d="M0 664Q100 625 215 650T430 706Q515 736 560 792" fill="none" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.soft}" stroke-width="${INK_STROKE.main}"/><path d="M${f(40 + waveShift)} 780q48-26 105-6M${f(190 + waveShift)} 835q66-24 122 2M${f(350 + waveShift)} 867q52-24 96 4" fill="none" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.soft}" stroke-width="${INK_STROKE.fine}"/>${redRoof(78, 654, .78)}${redRoof(160, 678, .68)}${redRoof(252, 700, .82)}${redRoof(352, 722, .72)}${redRoof(445, 742, .62)}<path d="M${f(720 + waveShift)} 730q75-9 150 2T${f(1020 + waveShift)} 738M${f(820 + waveShift)} 776q85-10 168 1T${f(1165 + waveShift)} 784M${f(700 + waveShift)} 824q100-12 200 0T${f(1100 + waveShift)} 834" fill="none" stroke="var(--paper)" stroke-opacity="${INK_ALPHA.strong}" stroke-width="${INK_STROKE.main}"/><g data-landscape-feature="distant-sail" fill="var(--paper)" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.fine}"><path d="M1355 716h40l-12 34h-17Z"/><path d="M1358 716V676l34 40Z"/><path d="M1450 742h30l-10 25h-13Z"/><path d="M1452 742V714l25 28Z"/></g><g data-landscape-feature="seabirds" fill="none" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.main}"><path d="M${f(1270 + waveShift)} 528q13-12 25 0M${f(1315 + waveShift)} 552q11-10 21 0M${f(1238 + waveShift)} 574q10-9 19 0"/></g></g>${mist(seed, 676, 1)}`;
  }
  return mountainLayers(seed, p.ridge) + water(id, 717) + `<path d="M0 930V846Q130 ${f(793 - p.ridge * .3)} 280 821Q410 772 560 871L695 930Z" fill="var(--wash)" opacity="${INK_ALPHA.mid}"/><path d="M1200 745Q1380 714 1620 734V759Q1380 740 1200 766Z" fill="var(--pine)" opacity="${INK_ALPHA.soft}"/>${mist(seed, 689, 1)}`;
}

export function landscapeDrawing(p: LandscapeParameters, palette: LandscapePalette, scene: LandscapeScene, seed: number, id: string) {
  const textures = p.texture === 'cloud' ? mist(seed + 19, 720, 3) : p.texture === 'dunes'
    ? `<g data-landscape-texture="dunes" fill="var(--accent)" fill-opacity="${INK_ALPHA.faint}" stroke="var(--accent)" stroke-width="${INK_STROKE.hair}" stroke-opacity="${INK_ALPHA.soft}">${Array.from({ length: 10 }, (_, i) => { const x = -120 + unit(seed, i + 950) * 160, y = 700 + i * 18, h = 12 + unit(seed, i + 951) * 25; return `<path d="M${f(x)} ${y}Q350 ${f(y - h)} 780 ${y + 8}T1710 ${y - 5}V${y + 2}Q1245 ${y + 21} 780 ${y + 15}T${f(x)} ${y + 7}Z"/>`; }).join('')}</g>`
    : `<g data-landscape-texture="water" fill="none" stroke="var(--ink)" stroke-width="${INK_STROKE.hair}" opacity="${INK_ALPHA.faint}">${Array.from({ length: 42 }, (_, i) => { const x = unit(seed, i + 901) * 1580, y = 740 + unit(seed, i + 902) * 150, w = 35 + unit(seed, i + 903) * 100; return `<path d="M${f(x)} ${f(y)}q${f(w * .5)} -2 ${f(w)} 0"/>`; }).join('')}</g>`;
  const markup = `<g stroke-linecap="round" stroke-linejoin="round" data-landscape-engine="${scene}" data-landscape-seed="${seed}">
    <defs>
      <linearGradient id="${id}-sky" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${palette.paper}"/><stop offset="1" stop-color="${palette.mist}"/></linearGradient>
      <linearGradient id="${id}-water" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${palette.water}" stop-opacity=".7"/><stop offset=".6" stop-color="${palette.water}" stop-opacity=".5"/><stop offset="1" stop-color="${palette.paper}" stop-opacity=".65"/></linearGradient>
      <radialGradient id="${id}-glow"><stop stop-color="${palette.sun}" stop-opacity=".26"/><stop offset="1" stop-color="${palette.sun}" stop-opacity="0"/></radialGradient>
      <linearGradient id="${id}-high-cloud" x1="0" y1="0" x2="1" y2="0"><stop stop-color="var(--wash)" stop-opacity="0"/><stop offset=".38" stop-color="var(--wash)" stop-opacity=".34"/><stop offset=".7" stop-color="var(--mist)" stop-opacity=".7"/><stop offset="1" stop-color="var(--wash)" stop-opacity="0"/></linearGradient>
      <pattern id="${id}-grain" width="83" height="71" patternUnits="userSpaceOnUse"><path d="M3 17l15-1M37 40l7 1M62 58l12-2" opacity=".035" stroke="var(--ink)" stroke-width="${INK_STROKE.hair}"/><circle cx="12" cy="48" r=".5" fill="var(--ink)" opacity=".05"/></pattern>
    </defs>
    <rect width="1600" height="900" fill="url(#${id}-sky)"/>
    <g data-landscape-celestial="${p.celestial}">${p.celestial === 'cloud' ? mist(seed, 215, 3) : `<circle cx="${p.sunX}" cy="218" r="145" fill="url(#${id}-glow)"/>${p.celestial === 'moon' ? `<path d="M${p.sunX + 24} 179A45 45 0 1 0 ${p.sunX + 24} 257A38 38 0 0 1 ${p.sunX + 24} 179Z" fill="var(--paper)" stroke="${palette.sun}" stroke-opacity="${INK_ALPHA.mid}" stroke-width="${INK_STROKE.hair}"/>` : `<circle cx="${p.sunX}" cy="218" r="38" fill="${palette.sun}" opacity="${INK_ALPHA.mid}"/>`}`}</g>
    <g data-landscape-feature="high-clouds" opacity="${INK_ALPHA.soft}">
      <path d="M840 222Q995 148 1160 190T1590 166Q1450 220 1240 215T840 222Z" fill="url(#${id}-high-cloud)"/>
      <path d="M930 326Q1090 242 1270 286T1650 256Q1490 322 1300 310T930 326Z" fill="url(#${id}-high-cloud)"/>
      <path d="M1080 397Q1215 345 1360 361T1620 344Q1485 396 1320 380T1080 397Z" fill="url(#${id}-high-cloud)"/>
      <path d="M900 212Q1040 167 1170 198T1525 181M1015 307Q1130 273 1280 298T1580 278" fill="none" stroke="var(--ink)" stroke-opacity="${INK_ALPHA.faint}" stroke-width="${INK_STROKE.fine}"/>
    </g>
    ${sceneBody(scene, p, seed, id)}${textures}<g data-landscape-motif="${p.motif}">${motif(p.motif, seed, scene)}</g>
    <g data-landscape-feature="light-reflection" fill="none" opacity="${p.celestial === 'cloud' ? INK_ALPHA.faint : INK_ALPHA.soft}" stroke="var(--paper)" stroke-width="${INK_STROKE.hair}">${Array.from({ length: 12 }, (_, i) => `<path d="M${f(p.sunX - 15 - i * 3)} ${748 + i * 11}h${30 + i * 6}"/>`).join('')}</g>
    ${mist(seed + 9, 855, 1)}<rect width="1600" height="900" fill="url(#${id}-grain)"/>
  </g>`;
  const colors: Record<string, string> = { ink: palette.ink, wash: palette.wash, paper: palette.paper, pine: palette.pine, accent: palette.accent, water: palette.water, mist: palette.mist };
  return markup.replace(/var\(--([a-z]+)\)/g, (_, key: string) => colors[key]);
}
