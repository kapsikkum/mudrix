// Android formatting for build.mjs: {{name}} placeholders become positional %n$s/%n$d.
// A literal % in the source text must be doubled (%%) before the placeholders are substituted,
// or Java's Formatter crashes when L10n.format hands the string to getString(id, *args):
// "Compressing {{percent}}%" formatted a trailing bare % (UnknownFormatConversionException),
// and Turkish "%{{percent}}" became "%%1$s", which the Formatter reads as a literal %
// followed by the literal text "1$s" instead of the argument. Doubling first keeps both right:
// "%{{percent}}" -> "%%%1$s" (%% for the literal %, then %1$s for the argument).
// Only argument-bearing strings are doubled: order is the source language's argument order for
// the key, so plural forms that leave a placeholder out in some language still count. Strings
// without arguments are fetched unformatted (getString(id) with no format args), where %%
// would show up literally instead of collapsing to %.
export const androidEscape = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/'/g, "\\'").replace(/"/g, '\\"');

export function androidFormat(text, order) {
  const escaped = androidEscape(text);
  const literal = order.length ? escaped.replace(/%/g, '%%') : escaped;
  return literal.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => {
    const pos = order.indexOf(name) + 1;
    return name === 'count' ? `%${pos}$d` : `%${pos}$s`;
  });
}
