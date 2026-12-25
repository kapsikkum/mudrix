// Matches one or more whitespace-separated emoji (including variation selectors, keycaps,
// flags, skin tone modifiers, ZWJ sequences and tag sequences). Plain digits, '#' and '*'
// without the keycap enclosing mark are not emoji, and neither are text-default symbols
// such as '❤' or '©' without a trailing emoji variation selector.
function buildFallbackEmojiOnlyRegex(): RegExp {
  const modifier = '[\\u{1F3FB}-\\u{1F3FF}]';
  const base =
    '(?![\\u{1F3FB}-\\u{1F3FF}\\u{1F1E6}-\\u{1F1FF}])(?:(?![\\x00-\\x7F])\\p{Emoji_Presentation}\\uFE0F?|(?![\\x00-\\x7F])(?:\\p{Extended_Pictographic}|\\p{Emoji})\\uFE0F)';
  const keycap = '[0-9#*]\\uFE0F?\\u20E3';
  const flag = '\\p{Regional_Indicator}{2}';
  const tag = `${base}[\\u{E0020}-\\u{E007E}]+\\u{E007F}`;
  const item = `(?:${base}${modifier}?|\\p{Emoji_Modifier_Base}${modifier}|${modifier})`;
  const sequence = `${item}(?:\\u200D${item})*`;
  return new RegExp(`(?:\\s|${keycap}|${flag}|${tag}|${sequence})`, 'uy');
}

function buildEmojiOnlyRegex(): RegExp {
  try {
    return new RegExp('(?:\\p{RGI_Emoji}|[0-9#*]\\u20E3|\\s)', 'vy');
  } catch {
    // Fallback for engines without Unicode string properties (v flag).
    return buildFallbackEmojiOnlyRegex();
  }
}

const EMOJI_ONLY_RE = buildEmojiOnlyRegex();

// Commit to one complete emoji at a time. A trailing letter must not make the engine
// retry every possible split of a long run of emoji and skin-tone modifiers.
function matchesEmojiRun(text: string, token: RegExp): boolean {
  token.lastIndex = 0;
  while (token.lastIndex < text.length) {
    if (!token.test(text)) return false;
  }
  return true;
}

export function isEmojiOnlyTextFallback(text: string): boolean {
  return matchesEmojiRun(text, buildFallbackEmojiOnlyRegex());
}

export function isEmojiOnlyText(text: string): boolean {
  return matchesEmojiRun(text, EMOJI_ONLY_RE);
}

const TAGS_AND_ENTITIES = /<[^>]*>|&#?\w+;/g;

export function isRenderedEmojiOnly(html: string): boolean {
  // Nearly every message has a letter in it: no need to parse those
  if (/[a-z]/i.test(html.replace(TAGS_AND_ENTITIES, ''))) return false;
  const div = document.createElement('div');
  div.innerHTML = html;
  let hasContent = false;
  const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
  let node: Text | null;
  while ((node = walker.nextNode() as Text | null)) {
    const text = node.nodeValue ?? '';
    if (text.trim().length > 0) {
      if (!isEmojiOnlyText(text)) return false;
      hasContent = true;
    }
  }
  if (!hasContent) hasContent = div.querySelector('img') !== null;
  return hasContent;
}
