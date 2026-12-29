/** Client route policy for post-login navigation. Screen APIs still enforce their usual permissions. */
export function isTaskLoginScreen(pathname: string): boolean {
  if (["/API", "/api", "/API/", "/api/"].includes(pathname)) return true;
  const path = pathname === "/" ? "/" : pathname.replace(/\/$/, "");
  if (
    [
      "/",
      "/spaces",
      "/boards",
      "/products",
      "/trash",
      "/search",
      "/help",
      "/process-hints",
      "/access",
      "/settings/notifications",
      "/settings/planning",
      "/settings/sessions",
      "/settings/backup",
      "/settings/maintenance",
      "/integrations/ys-ai",
      "/people",
      "/types",
      "/fields",
      "/estimates",
      "/link-types",
      "/link-document",
      "/tags",
      "/attachment-settings",
      "/guilds",
      "/teams",
      "/dimensions",
    ].includes(path)
  )
    return true;
  return (
    /^\/products\/[a-zA-Z0-9_-]{1,128}$/.test(path) ||
    /^\/(?:boards|types|tickets|templates|fields|people|guilds|teams|dimensions)\/[^/]+$/.test(path) ||
    /^\/spaces\/[^/]+(?:\/tree)?$/.test(path) ||
    /^\/types\/[^/]+\/scheme$/.test(path) ||
    /^\/access\/profiles\/[^/]+$/.test(path) ||
    /^\/integrations\/ys-ai\/ticket-plans\/[^/]+$/.test(path)
  );
}
