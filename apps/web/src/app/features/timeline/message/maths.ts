import type { KatexOptions } from 'katex';

// Formulas come from strangers, and a long or hostile one could keep the page busy for seconds.
/** The longest formula to draw, and how much of them one message may have, in characters */
const MAX_FORMULA = 2000;
const MAX_PER_MESSAGE = 6000;
/** The most elements the formulas of one message may turn into */
const MAX_ELEMENTS = 20_000;
/** Drawing stops after this long, and goes on once the page had time for other things */
const SLICE_MS = 30;
const PAUSE_MS = 16;

/**
 * Commands that define others, with a few of which a short formula takes seconds, and the ones
 * `trust` turns off, which KaTeX would draw without what they are about
 */
const REFUSED_RE =
  /\\(?:[gex]?def|g?let|futurelet|global|long|(?:re)?newcommand|providecommand|href|url|includegraphics|html(?:Class|Id|Style|Data))(?![a-zA-Z])/;

export const KATEX_OPTIONS: KatexOptions = {
  output: 'htmlAndMathml',
  throwOnError: false,
  // An unknown command is shown as it was typed
  errorColor: 'inherit',
  trust: false,
  strict: false,
  maxExpand: 1000,
  maxSize: 10,
};

export function isDrawable(tex: string): boolean {
  return tex.trim() !== '' && tex.length <= MAX_FORMULA && !REFUSED_RE.test(tex);
}

interface Formula {
  element: HTMLElement;
  tex: string;
  /** Shared by the formulas of a message */
  left: { elements: number };
}

const SPOILER = '[data-mx-spoiler]';
const SKIP_INSIDE = `code, pre, ${SPOILER}:not([data-mx-spoiler-revealed])`;

let drawing: typeof import('./mathsDrawing') | undefined;
let loading: Promise<void> | undefined;
const queue: Formula[] = [];
let spent = 0;
let pause: ReturnType<typeof setTimeout> | undefined;

function load(): void {
  loading ??= import('./mathsDrawing').then(
    (module) => {
      drawing = module;
      drawQueued();
    },
    () => {
      // The messages keep their text; the next one with a formula tries again
      queue.length = 0;
      loading = undefined;
    }
  );
}

function drawQueued(): void {
  if (!drawing) return;
  const drawn: HTMLElement[] = [];
  while (spent < SLICE_MS) {
    const formula = queue.shift();
    if (!formula) break;
    const { element, tex, left } = formula;
    if (!element.isConnected) continue;
    const start = performance.now();
    const box = drawing.draw(element, tex, left.elements);
    spent += performance.now() - start;
    if (!box) continue;
    left.elements -= box.getElementsByTagName('*').length;
    drawn.push(box);
  }
  drawing.fit(drawn);
  if (spent > 0) {
    pause ??= setTimeout(() => {
      pause = undefined;
      spent = 0;
      drawQueued();
    }, PAUSE_MS);
  }
}

/**
 * Draws the formulas (`data-mx-maths`) in a message's HTML over the text sent with them. That text
 * stays for a formula that can't be drawn, and until the drawing code has loaded.
 */
export function drawMaths(root: HTMLElement): void {
  const left = { elements: MAX_ELEMENTS };
  let length = 0;
  for (const element of root.querySelectorAll<HTMLElement>('[data-mx-maths]')) {
    if ('mathsSeen' in element.dataset || element.closest(SKIP_INSIDE)) continue;
    element.dataset.mathsSeen = '';
    // A spoiler in the text covers what the formula says too
    if (element.querySelector(SPOILER)) continue;
    const tex = element.dataset.mxMaths ?? '';
    if (!element.textContent?.trim() && !element.querySelector('img')) element.textContent = tex;
    if (!isDrawable(tex)) continue;
    length += tex.length;
    if (length > MAX_PER_MESSAGE) continue;
    queue.push({ element, tex, left });
  }
  if (queue.length === 0) return;
  if (drawing) drawQueued();
  else load();
}
