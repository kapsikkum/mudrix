const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const INLINE_CODE_RE = /(?<!`)(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g;

const blank = (text: string) => text.replace(/[^\n]/g, ' ');

/** Markdown with its code blanked out, every other character still at the same offset */
export function withoutCode(markdown: string): string {
  let fence: { char: string; length: number } | null = null;
  const unfenced = markdown.split('\n').map((line) => {
    const m = FENCE_RE.exec(line);
    if (fence) {
      if (m && m[1][0] === fence.char && m[1].length >= fence.length && !m[2].trim()) fence = null;
      return blank(line);
    }
    if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
      fence = { char: m[1][0], length: m[1].length };
      return blank(line);
    }
    return line;
  });
  return unfenced.join('\n').replace(INLINE_CODE_RE, blank);
}
