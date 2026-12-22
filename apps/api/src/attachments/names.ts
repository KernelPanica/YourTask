/** Безопасное имя для показа и скачивания: без путей, управляющих символов и с длиной в разумных пределах. */
export function safeName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base
    .normalize("NFC")
    .replace(/[\u0000-\u001F\u007F"<>|?*:]/g, "")
    .replace(/^\.+/, "")
    .trim()
    .slice(-200);
  return clean || "file";
}
