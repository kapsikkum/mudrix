// Draws the site's mud: ridges made of flat facets, shaded with the tones of the Mudrix logo

/** The logo's tones, lightest first, then the ground the page continues with */
const TONES = [
  '#CFA170',
  '#B58459',
  '#A87B50',
  '#8A6038',
  '#75502F',
  '#644427',
  '#573A21',
  '#4A301B',
];
export const GROUND = '#241a13';
export const DEEP = '#19120d';

/** The same sequence on every build, so a deploy doesn't redraw the hills */
function random(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/**
 * A strip of facets below a ridge.
 * `ridge(x)` is the ridge's height (0 to 1 of the strip) for `x` from 0 to 1, `tones` the range of
 * TONES used from the ridge down, and the last row melts into `ground`.
 */
export function terrain({ width, height, columns, rows, seed, ridge, tones, ground = GROUND }) {
  const next = random(seed);
  const points = [];
  for (let row = 0; row <= rows; row += 1) {
    points.push([]);
    for (let column = -1; column <= columns + 1; column += 1) {
      const inner = row > 0 && row < rows;
      const x = ((column + (row === rows ? 0 : (next() - 0.5) * 0.7)) / columns) * width;
      const top = height * (1 - ridge(Math.min(1, Math.max(0, x / width)))) + (next() - 0.5) * 14;
      const depth = (row + (inner ? (next() - 0.5) * 0.5 : 0)) / rows;
      points[row].push([
        Math.round(x),
        Math.round(row === rows ? height : top + (height - top) * depth),
      ]);
    }
  }

  const facets = [];
  const facet = (a, b, c, row) => {
    // Lit from the upper left, like the logo: slopes that face right fall into shade
    const slope = (Math.max(a[1], b[1], c[1]) - Math.min(a[1], b[1], c[1])) / height;
    const facing =
      ((b[1] - a[1]) * (c[0] - a[0]) - (c[1] - a[1]) * (b[0] - a[0])) / (width * height);
    const [from, to] = tones;
    const shade =
      from +
      (to - from) * (row / Math.max(1, rows - 1)) +
      facing * 260 +
      slope +
      (next() - 0.5) * 1.8;
    const colour =
      row === rows - 1 ? ground : TONES[Math.min(TONES.length - 1, Math.max(0, Math.round(shade)))];
    facets.push(
      `<path d="M${a.join(' ')}L${b.join(' ')}L${c.join(' ')}z" fill="${colour}" stroke="${colour}"/>`
    );
  };
  for (let row = 0; row < rows; row += 1) {
    for (let i = 0; i < points[row].length - 1; i += 1) {
      const [a, b, c, d] = [
        points[row][i],
        points[row][i + 1],
        points[row + 1][i],
        points[row + 1][i + 1],
      ];
      if (next() < 0.5) {
        facet(a, b, c, row);
        facet(b, d, c, row);
      } else {
        facet(a, b, d, row);
        facet(a, d, c, row);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" stroke-width="1" stroke-linejoin="round">${facets.join('')}</svg>\n`;
}

const bump = (x, centre, spread) => Math.exp(-(((x - centre) / spread) ** 2));

/** The hill behind the devices, the mud they stand in, and the edges between the layers below */
export const SCENES = {
  'hill.svg': {
    width: 2400,
    height: 520,
    columns: 22,
    rows: 5,
    seed: 11,
    ridge: (x) =>
      0.2 + 0.72 * bump(x, 0.6, 0.13) + 0.34 * bump(x, 0.3, 0.12) + 0.3 * bump(x, 0.92, 0.12),
    tones: [0, 4],
  },
  'mud.svg': {
    width: 2400,
    height: 320,
    columns: 34,
    rows: 5,
    seed: 5,
    ridge: (x) =>
      0.56 +
      0.34 * bump(x, 0.33, 0.05) +
      0.3 * bump(x, 0.68, 0.05) +
      0.2 * bump(x, 0.5, 0.06) +
      0.24 * bump(x, 0.04, 0.12) +
      0.3 * bump(x, 0.97, 0.12),
    tones: [3, 7.5],
  },
  'seam.svg': {
    width: 1600,
    height: 48,
    columns: 26,
    rows: 2,
    seed: 23,
    ridge: (x) => 0.5 + 0.22 * Math.sin(x * Math.PI * 6),
    tones: [6, 7],
    ground: DEEP,
  },
};
