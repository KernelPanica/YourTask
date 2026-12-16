/** Parse a browser navigation URL. Callers decide which origins and paths they accept. */
export function navigationUrl(value: string, internalPaths = false): string | null {
  const text = value.trim();
  if (!text || /[\\\u0000-\u0020\u007f]/.test(text)) return null;
  try {
    if (internalPaths && text.startsWith("/") && !text.startsWith("//")) {
      const parsed = new URL(text, "https://yourtask.internal");
      // A normalized path must remain a relative reference when put back into an href.
      if (parsed.pathname.startsWith("//")) return null;
      return parsed.pathname + parsed.search + parsed.hash;
    }
    if (!/^https?:\/\//i.test(text)) return null;
    const parsed = new URL(text);
    return parsed.hostname && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}
