import { createSpeller, type Speller } from './spellcheckCore';
import { assertDictionaryPayload } from './dictionaryPayload';

export type WorkerRequest =
  | { id: number; op: 'load'; lang: string; affUrl: string; dicUrl: string }
  | { id: number; op: 'check'; lang: string; words: string[] }
  | { id: number; op: 'suggest'; lang: string; word: string };

export type WorkerResponse =
  | { id: number; ok: boolean }
  | { id: number; misspelled: string[] }
  | { id: number; suggestions: string[] };

const spellers = new Map<string, Promise<Speller | null>>();

async function fetchBytes(url: string): Promise<{ bytes: Uint8Array; contentType: string | null }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return {
    bytes: new Uint8Array(await res.arrayBuffer()),
    contentType: res.headers.get('content-type'),
  };
}

function load(lang: string, affUrl: string, dicUrl: string): Promise<Speller | null> {
  let p = spellers.get(lang);
  if (!p) {
    p = Promise.all([fetchBytes(affUrl), fetchBytes(dicUrl)])
      .then(([aff, dic]) => {
        // A response that is not the raw Hunspell text (e.g. wrapped in HTML by the CEF
        // runtime) would load as an empty dictionary and mark every word incorrect;
        // reject it so the language simply stays unchecked.
        assertDictionaryPayload({
          aff: aff.bytes,
          dic: dic.bytes,
          affContentType: aff.contentType,
          dicContentType: dic.contentType,
        });
        return createSpeller(aff.bytes, dic.bytes);
      })
      .catch(() => null);
    spellers.set(lang, p);
  }
  return p;
}

const reply = (msg: WorkerResponse) => self.postMessage(msg);

self.addEventListener('message', async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    if (req.op === 'load') {
      reply({ id: req.id, ok: !!(await load(req.lang, req.affUrl, req.dicUrl)) });
      return;
    }
    const speller = await spellers.get(req.lang);
    if (req.op === 'check') {
      reply({
        id: req.id,
        misspelled: speller ? req.words.filter((w) => !speller.isCorrect(w)) : [],
      });
    } else {
      reply({
        id: req.id,
        suggestions: speller && !speller.isCorrect(req.word) ? speller.suggest(req.word) : [],
      });
    }
  } catch {
    if (req.op === 'load') reply({ id: req.id, ok: false });
    else if (req.op === 'check') reply({ id: req.id, misspelled: [] });
    else reply({ id: req.id, suggestions: [] });
  }
});
