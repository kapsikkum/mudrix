export interface EscapeLayer {
  /** Layers opened later have a higher order. */
  order: number;
  win: Window;
  close: () => void;
}

type KeyEvent = Pick<KeyboardEvent, 'key' | 'isComposing' | 'defaultPrevented' | 'preventDefault'>;

const layers = new Set<EscapeLayer>();
let nextOrder = 0;

export const newLayerOrder = (): number => (nextOrder += 1);

function topLayer(win: Window): EscapeLayer | undefined {
  let top: EscapeLayer | undefined;
  for (const layer of layers) {
    if (layer.win === win && (!top || layer.order > top.order)) top = layer;
  }
  return top;
}

/** Whether Escape will close something first */
export const hasEscapeLayer = (win: Window): boolean => !!topLayer(win);

/** Closes the topmost layer of a window. A field that used the key itself has prevented it. */
export function handleEscape(win: Window, e: KeyEvent): void {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
  const top = topLayer(win);
  if (!top) return;
  e.preventDefault();
  top.close();
}

function onKeyDown(this: Window, e: KeyboardEvent): void {
  handleEscape(this, e);
}

export function addEscapeLayer(layer: EscapeLayer): () => void {
  const { win } = layer;
  if (!topLayer(win)) win.addEventListener('keydown', onKeyDown);
  layers.add(layer);
  return () => {
    layers.delete(layer);
    if (!topLayer(win)) win.removeEventListener('keydown', onKeyDown);
  };
}
