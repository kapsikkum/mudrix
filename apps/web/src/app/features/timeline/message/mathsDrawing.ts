import katex from 'katex';
import 'katex/dist/katex.min.css';
import { KATEX_OPTIONS } from './maths';
import * as css from './maths.css';

/**
 * Invisible characters around a drawing. It can't be selected, but the browser still puts its line
 * breaks in the copied text, which are found again between these.
 */
const EDGE = '\u2063';
const DRAWING_RE = new RegExp(`${EDGE}\\s*${EDGE}|${EDGE}`, 'g');

/** Text that isn't seen but copied */
function copied(text: string): HTMLElement {
  const element = document.createElement('span');
  element.className = css.copied;
  element.setAttribute('aria-hidden', 'true');
  element.textContent = text;
  return element;
}

/** Draws a formula in place of its text; null, with the text left alone, when that fails */
export function draw(element: HTMLElement, tex: string, maxElements: number): HTMLElement | null {
  const display = element.tagName === 'DIV';
  const box = document.createElement('span');
  box.className = display ? css.display : css.inline;
  box.dir = 'ltr';
  try {
    katex.render(tex, box, { ...KATEX_OPTIONS, displayMode: display });
  } catch {
    // Nested too deep, for one
    return null;
  }
  if (box.querySelector('.katex-error')) return null;
  // The desktop app's content security policy drops styles set as an attribute, but not these
  for (const svg of box.querySelectorAll<SVGElement>('svg[style]')) {
    svg.style.cssText = svg.getAttribute('style') ?? '';
  }
  if (box.getElementsByTagName('*').length > maxElements) return null;

  // Copying the message gives the source: the drawing would come out as a jumble of symbols
  const source = display ? `$$${tex.trim()}$$` : `$${tex.trim()}$`;
  element.replaceChildren(copied(source + EDGE), box, copied(EDGE));
  return box;
}

document.addEventListener('copy', (event) => {
  const selection = document.getSelection();
  const text = selection?.toString();
  if (!selection || !text?.includes(EDGE) || !event.clipboardData) return;
  const fragment = document.createElement('div');
  fragment.append(selection.getRangeAt(0).cloneContents());
  for (const box of fragment.querySelectorAll(`.${css.base}`)) box.remove();
  event.clipboardData.setData('text/plain', text.replace(DRAWING_RE, ''));
  event.clipboardData.setData('text/html', fragment.innerHTML.replaceAll(EDGE, ''));
  event.preventDefault();
});

/** How far the parts of a letter may stick out below a formula without making it scroll */
const STICKS_OUT_PX = 16;

/** Gives formulas too wide or too tall for the message a line of their own, to scroll in */
function measure(boxes: HTMLElement[]): void {
  for (const box of boxes) box.classList.remove(css.scrolling, css.tall);
  const tall = boxes.filter((box) => box.scrollHeight > box.clientHeight + STICKS_OUT_PX);
  const wide = boxes.filter((box) => box.scrollWidth > box.clientWidth + 1);
  for (const box of [...tall, ...wide]) box.classList.add(css.scrolling);
  for (const box of tall) box.classList.add(css.tall);
}

const resized = new ResizeObserver((entries) => {
  const boxes: HTMLElement[] = [];
  for (const { target } of entries) {
    if (target.isConnected) boxes.push(target as HTMLElement);
    else resized.unobserve(target);
  }
  measure(boxes);
});

/** Fits newly drawn formulas to the message, and again whenever its width changes */
export function fit(boxes: HTMLElement[]): void {
  measure(boxes);
  for (const box of boxes) resized.observe(box);
}
