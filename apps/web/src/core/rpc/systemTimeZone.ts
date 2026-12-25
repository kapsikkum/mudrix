const KEEP_MS = 60_000;

/**
 * The core's date library asks for the system time zone once per message each time a timeline changes, as
 * `new Intl.DateTimeFormat([], {}).resolvedOptions()`, and has no clock in wasm to cache the answer by. Creating a
 * formatter is slow enough for that to stall scrolling in a long room, so exactly that request is answered from here.
 */
export function keepSystemTimeZone(): void {
  let kept: { format: Intl.DateTimeFormat; at: number } | undefined;

  Intl.DateTimeFormat = new Proxy(Intl.DateTimeFormat, {
    construct(target, args, newTarget) {
      const [locales, options] = args as [unknown, unknown];
      const isPlain =
        Array.isArray(locales) &&
        locales.length === 0 &&
        typeof options === 'object' &&
        options !== null &&
        Object.keys(options).length === 0;
      if (!isPlain) return Reflect.construct(target, args, newTarget) as Intl.DateTimeFormat;

      const now = Date.now();
      if (!kept || Math.abs(now - kept.at) > KEEP_MS) {
        const format = new target();
        const resolved = format.resolvedOptions();
        format.resolvedOptions = () => ({ ...resolved });
        kept = { format, at: now };
      }
      return kept.format;
    },
  });
}
