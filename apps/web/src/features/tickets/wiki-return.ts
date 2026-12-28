/** Context contains only a return route; the document fragment remains unchanged. */
export function wikiReturnHref(url: string, ticketKey: string, taskOrigin = location.origin) {
  try {
    const target = new URL(url);
    if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) return url;
    target.searchParams.set("task-return", new URL(`/tickets/${encodeURIComponent(ticketKey)}`, taskOrigin).href);
    return target.href;
  } catch {
    return url;
  }
}
