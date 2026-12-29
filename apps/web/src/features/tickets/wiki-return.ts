/** Context contains only a return route; the document fragment remains unchanged. */
export function wikiReturnHref(url: string, ticketKey: string, taskPage = location.href) {
  try {
    const target = new URL(url);
    if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) return url;
    const page = new URL(taskPage);
    const back = new URL(`/tickets/${encodeURIComponent(ticketKey)}`, page.origin);
    if (page.pathname === back.pathname) {
      // Only public navigation state belongs in a cross-product link.
      const tab = page.searchParams.get("tab");
      if (tab && ["comments", "history", "relations", "attachments"].includes(tab)) back.searchParams.set("tab", tab);
      if (/^#(?:new-comment|reply|relations|comment-[a-zA-Z0-9_-]{1,100})$/.test(page.hash)) back.hash = page.hash;
    }
    target.searchParams.set("task-return", back.href);
    return target.href;
  } catch {
    return url;
  }
}
