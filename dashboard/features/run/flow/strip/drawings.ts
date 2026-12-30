import type { SceneName } from './lines';

/** The drawings of the robot strip, one SVG string per scene. The colours are the theme's `--robot-*` variables. */

type Eye = 'open' | 'shut' | 'joy' | 'dead';

/** One animated part: its keyframes, its duration, the point it turns about, its delay and its timing. */
const A = (n: string, d: number, o: string, inner: string, w = 0, e = ''): string =>
  `<g class="a" style="--n:${n};--d:${d}s;--w:${w}s;transform-origin:${o};${e ? `--e:${e}` : ''}">${inner}</g>`;

const arm = (p: string, c = 'var(--robot-shade)'): string =>
  `<path d="${p}" fill="none" stroke="${c}" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round"/>`;

const EYES: Record<Eye, string> = {
  open: '<g class="a" style="--n:look;--d:3s"><circle cx="-5.5" cy="-50" r="2.6" fill="var(--robot-cream)"/><circle cx="5.5" cy="-50" r="2.6" fill="var(--robot-cream)"/></g><path d="M-3 -44q3 2.6 6 0" fill="none" stroke="var(--robot-cream)" stroke-width="1.6" stroke-linecap="round"/>',
  shut: '<path d="M-8 -49.500h5M3 -49.500h5" stroke="var(--robot-cream)" stroke-width="1.800" stroke-linecap="round"/><circle cx="0" cy="-44" r="1.700" fill="var(--robot-coral)"/>',
  joy: '<path d="M-8 -48.500q2.500 -4 5 0M3 -48.500q2.500 -4 5 0" fill="none" stroke="var(--robot-cream)" stroke-width="1.800" stroke-linecap="round"/><path d="M-4 -45.500q4 5 8 0z" fill="var(--robot-coral)"/>',
  dead: '<path d="M-8 -52l4 4m0 -4l-4 4M4 -52l4 4m0 -4l-4 4M-3 -43h6" stroke="var(--robot-cream)" stroke-width="1.600" stroke-linecap="round"/>',
};

const HAT =
  '<path d="M-8 -62L0 -82L8 -62z" fill="var(--robot-gold)"/><path d="M-5.500 -68.500l9 3.500M-2.500 -75l5 2" stroke="var(--robot-coral)" stroke-width="2.500"/><circle cy="-82" r="3" fill="var(--robot-cream)"/>';

const head = (e: Eye, h = ''): string =>
  `<path d="M0 -62v-7" stroke="var(--robot-shade)" stroke-width="2.500"/><circle cy="-70" r="3" fill="var(--robot-gold)"/><rect x="-17" y="-63" width="34" height="28" rx="9" fill="var(--robot-body)"/><path d="M-17 -45v1a9 9 0 0 0 9 9h16a9 9 0 0 0 9 -9v-1q-17 7 -34 0z" fill="var(--robot-shade)" opacity=".55"/><path d="M-10 -60.500h14" stroke="var(--robot-shine)" stroke-width="2" stroke-linecap="round"/><rect x="-12.500" y="-57" width="25" height="17.500" rx="6" fill="var(--robot-screen)"/>${EYES[e]}${h}`;

const body =
  '<rect x="-9" y="-13" width="7" height="13" rx="3" fill="var(--robot-shade)"/><rect x="2" y="-13" width="7" height="13" rx="3" fill="var(--robot-shade)"/><rect x="-11.500" y="-36" width="23" height="26" rx="9" fill="var(--robot-body)"/><path d="M4 -36a9 9 0 0 1 7.500 9v8a9 9 0 0 1 -9 9h-4q9 -8 5.500 -26z" fill="var(--robot-shade)" opacity=".5"/>';

const bot = (x: number, y: number, e: Eye, back = '', front = '', s = 1, h = ''): string =>
  `<g transform="translate(${x} ${y}) scale(${s})">${back}${body}${head(e, h)}${front}</g>`;

const bug = (x: number, y: number, s = 1, o = '', f = 1): string =>
  `<g transform="translate(${x} ${y}) scale(${s * f} ${s})"><path d="M-6 0v-4M0 0v-4M6 0v-4" stroke="var(--robot-bug-dark)" stroke-width="2.200" stroke-linecap="round"/><path d="M-11 -3a11 11 0 0 1 22 0z" fill="var(--robot-coral)"/><circle cx="-4" cy="-8" r="2" fill="var(--robot-bug-dark)"/><circle cx="2" cy="-5.500" r="1.600" fill="var(--robot-bug-dark)"/><circle cx="11" cy="-5" r="4.800" fill="var(--robot-bug)"/><circle cx="12.500" cy="-6.500" r="1.700" fill="var(--robot-white)"/><circle cx="13" cy="-6.500" r=".8" fill="var(--robot-screen)"/><path d="M11 -9.500q1 -5 4 -5" stroke="var(--robot-bug)" stroke-width="1.500" fill="none"/>${o}</g>`;

const floor = '<path d="M8 106h304" stroke="var(--robot-floor)" stroke-width="2" stroke-linecap="round"/>';

/** Three letters z, one after another, that rise from a sleeper. */
const Z = (x: number, y: number): string =>
  [0, 0.9, 1.8]
    .map((w) =>
      A(
        'zed',
        2.7,
        `${x}px ${y}px`,
        `<text x="${x}" y="${y}" font-family="IBM Plex Mono,monospace" font-weight="600" font-size="14" fill="var(--mui-palette-warning-main)">z</text>`,
        w,
      ),
    )
    .join('');

const cup = (x: number, y: number, r = 0): string =>
  `<g transform="translate(${x} ${y}) rotate(${r})"><path d="M-8 -9h16l-2.500 17h-11z" fill="var(--robot-paper)" stroke="var(--robot-sand)" stroke-width="1.200"/><path d="M-7.500 -4h15" stroke="var(--robot-amber)" stroke-width="2.500"/></g>`;

const CONFETTI = [
  'var(--robot-gold)',
  'var(--robot-coral)',
  'var(--robot-sky)',
  'var(--robot-body)',
  'var(--robot-gold)',
  'var(--robot-coral)',
  'var(--robot-sky)',
  'var(--robot-body)',
  'var(--robot-gold)',
];

const read = (): string =>
  floor +
  '<path/><path d="M113 58h30v36q0 3 4 3h118v9h-132q-20 0 -20 -14z" fill="var(--robot-paper)"/><path class="a" style="--n:roll;--d:2.200s;--e:linear" d="M128 62v32q0 8 10 8h122" fill="none" stroke="var(--robot-sand)" stroke-width="13" stroke-dasharray="2.500 5"/>' +
  bot(
    94,
    106,
    'open',
    arm('M-9 -28q-9 8 -4 15'),
    arm('M9 -28L24 -36') + '<rect x="16" y="-50" width="38" height="7" rx="3.500" fill="var(--robot-wood)"/>',
  ) +
  A('bob', 0.5, '0 0', bug(280, 106, 1));

const sleep = (): string =>
  floor +
  A('bob', 3, '0 0', bot(150, 106, 'shut', arm('M-9 -28q-9 9 -3 17'), arm('M9 -28q9 9 3 17'))) +
  `<g>${A('bob', 3, '0 0', bug(150, 44, 0.75))}</g>` +
  Z(174, 50);

const hunt = (): string =>
  floor +
  `<g class="a" style="--n:hunt;--d:7s;--e:linear;transform-origin:100px 106px">${A(
    'bob',
    0.45,
    '0 0',
    bot(
      100,
      106,
      'open',
      arm('M-9 -28q-8 8 -5 15'),
      arm('M9 -28L23 -30') +
        '<path d="M24 -30l5 -6" stroke="var(--robot-wood)" stroke-width="4" stroke-linecap="round"/><circle cx="35" cy="-43" r="9.500" fill="var(--robot-sky)" fill-opacity=".3" stroke="var(--robot-wood)" stroke-width="3"/>',
    ),
  )}${A('bob', 0.3, '0 0', bug(62, 106, 1))}</g>`;

const pour = (): string =>
  floor +
  bot(
    160,
    106,
    'open',
    '',
    A('tilt', 2.8, '-9px -28px', arm('M-9 -28L-31 -34') + cup(-36, -42)) +
      A('tilt2', 2.8, '9px -28px', arm('M9 -28L31 -34') + cup(36, -42), 1.4),
  ) +
  '<path d="M126 40q34 -34 68 0" fill="none" stroke="var(--mui-palette-text-secondary)" stroke-width="1.800" stroke-dasharray="1 6" stroke-linecap="round" class="a" style="--n:roll;--d:3s;--e:linear" opacity=".7"/>' +
  bug(262, 106, 1, '', -1);

const type = (): string =>
  floor +
  bot(118, 106, 'open', '') +
  '<rect x="98" y="80" width="132" height="6" rx="3" fill="var(--robot-wood)"/><path d="M108 86v20M220 86v20" stroke="var(--robot-wood-dark)" stroke-width="5" stroke-linecap="round"/><path d="M150 80h44l8 -36h-44z" fill="var(--robot-iron)"/><path d="M158 75h32l6 -26h-32z" fill="var(--robot-screen)"/>' +
  A('tap', 0.16, '0 0', `<g transform="translate(118 106)">${arm('M9 -27q12 4 22 1')}</g>`) +
  A('tap', 0.16, '0 0', `<g transform="translate(118 106)">${arm('M-9 -27q10 10 34 3')}</g>`, 0.08) +
  A('crawl', 3, '0 0', bug(168, 68, 0.55));

const gate = (): string =>
  floor +
  `<g class="a" style="--n:cross;--d:4.500s;--e:linear">${A('bob', 0.3, '0 0', bug(0, 106, 1.1))}</g><path d="M134 106v-52a8 8 0 0 1 8 -8h36a8 8 0 0 1 8 8v52" fill="none" stroke="var(--robot-stone)" stroke-width="7"/><circle cx="160" cy="34" r="9" fill="var(--robot-iron)"/><g class="a" style="--n:lamp;--d:4.500s"><circle cx="160" cy="34" r="9" fill="var(--robot-lamp)"/><path d="M155.500 34l3.500 3.500l6 -7" fill="none" stroke="var(--robot-white)" stroke-width="2.500" stroke-linecap="round"/></g>` +
  bot(246, 106, 'joy', arm('M-9 -28L-20 -42'), arm('M9 -28q9 8 4 15'));

const review = (): string =>
  floor +
  '<path d="M236 106l12 -70M284 106l-12 -70" stroke="var(--robot-wood-dark)" stroke-width="4" stroke-linecap="round"/><rect x="228" y="24" width="64" height="58" rx="3" fill="var(--robot-paper)" stroke="var(--robot-wood)" stroke-width="3"/><g class="a" style="--n:stamp;--d:3s;transform-origin:260px 53px"><rect x="239" y="42" width="42" height="22" rx="4" fill="none" stroke="var(--robot-lamp)" stroke-width="2.500" transform="rotate(-9 260 53)"/><text x="260" y="58" text-anchor="middle" transform="rotate(-9 260 53)" font-family="IBM Plex Mono,monospace" font-weight="600" font-size="14" fill="var(--robot-stamp)">LGTM</text></g>' +
  [50, 112, 174]
    .map((x, i) =>
      A(
        'nod',
        1.5,
        `${x}px 98px`,
        bot(x, 106, 'joy', arm('M-9 -28q-8 8 -4 15'), arm('M9 -28q8 8 4 15'), 0.88),
        i * 0.12,
      ),
    )
    .join('');

const ci = (): string =>
  floor +
  '<path d="M70 20q-14 2 -13 20q1 18 -10 22q11 4 10 22q-1 18 13 20M250 20q14 2 13 20q-1 18 10 22q-11 4 -10 22q1 18 -13 20" fill="none" stroke="var(--mui-palette-text-secondary)" stroke-width="6" stroke-linecap="round"/>' +
  A(
    'swing',
    3.6,
    '160px 20px',
    `<path d="M50 62L97 74M270 62L223 74" stroke="var(--robot-wood)" stroke-width="2.500"/><g transform="translate(190 85) rotate(-86)"><g transform="scale(1)">${body}</g></g><g transform="translate(185.8 104.1) rotate(-56)">${head('shut')}</g><path d="M96 74q64 40 128 0q-14 27 -64 27t-64 -27z" fill="var(--robot-gold)"/><path d="M118 85l5 10M148 93l2 8M180 92l-2 8M203 85l-5 9" stroke="var(--robot-coral)" stroke-width="6"/>${arm('M172 74L177 50')}${cup(178, 41)}<path d="M179 34l5 -13" stroke="var(--robot-coral)" stroke-width="2.500" stroke-linecap="round"/>${bug(205, 79, 0.7, '', -1)}`,
  ) +
  Z(140, 38);

const hill = (): string =>
  '<path d="M8 106h72L232 58h80" fill="none" stroke="var(--robot-floor)" stroke-width="2.500" stroke-linejoin="round" stroke-linecap="round"/><g class="a" style="--n:hill;--d:5.500s"><g class="a" style="--n:ball;--d:5.500s;transform-origin:92px 84px"><circle cx="92" cy="84" r="17" fill="var(--robot-paper)" stroke="var(--robot-sand)" stroke-width="1.500"/><path d="M80 78l9 5l-3 8M92 72l6 8l9 -1M90 97l6 -8l9 5" fill="none" stroke="var(--robot-sand)" stroke-width="1.800"/></g><g transform="rotate(8 58 106)">' +
  bot(58, 106, 'dead', arm('M9 -28L22 -30'), arm('M-6 -27q12 8 26 3')) +
  '</g></g>' +
  A('bob', 0.8, '0 0', bug(280, 58, 1, '', -1));

const done = (): string =>
  floor +
  CONFETTI.map((color, i) =>
    A(
      'fall',
      2.6 + (i % 3) * 0.5,
      `${30 + i * 33}px 0px`,
      `<rect x="${27 + i * 33}" y="0" width="6" height="9" rx="1" fill="${color}"/>`,
      -i * 0.61,
      'linear',
    ),
  ).join('') +
  A('bob', 0.6, '0 0', bot(138, 106, 'joy', arm('M-9 -28L-22 -46'), arm('M9 -28L22 -46'), 1, HAT)) +
  A('bob', 0.6, '0 0', bug(204, 106, 1.2, '<path d="M6.500 -9.500l4 -11l5 10z" fill="var(--robot-gold)"/>'), 0.3);

/** The clip of every scene keeps its drawing inside the box, and the scene is a constant so a redraw does not restart it. */
const scene = (markup: string): { __html: string } => ({
  __html: `<clipPath id="robot-clip"><rect width="320" height="116"/></clipPath><g clip-path="url(#robot-clip)">${markup}</g>`,
});

export const SCENES: Record<SceneName, { __html: string }> = {
  read: scene(read()),
  sleep: scene(sleep()),
  hunt: scene(hunt()),
  pour: scene(pour()),
  type: scene(type()),
  gate: scene(gate()),
  review: scene(review()),
  ci: scene(ci()),
  done: scene(done()),
  hill: scene(hill()),
};
