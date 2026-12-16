export interface DirectorySearchPerson {
  displayName?: string | null;
  fullName?: string | null;
  nickname?: string | null;
  username?: string | null;
  masked?: readonly string[];
}

function normalizeDirectoryText(text: string): string {
  return text.normalize('NFC').trim().toLocaleLowerCase('ru');
}

/** Match a substring of any individual, visible name, nickname or login. Filter authorized rows first. */
export function directorySearch(rawQuery?: string | null): (person: DirectorySearchPerson) => boolean {
  const query = normalizeDirectoryText(rawQuery ?? '');
  const loginQuery = query.startsWith('@') ? query.slice(1) : query;
  const fields = ['displayName', 'fullName', 'nickname', 'username'] as const;
  return person => !query || fields.some(field => {
    const value = person[field];
    if (!value || person.masked?.includes(field)) return false;
    const search = field === 'username' ? loginQuery : query;
    return !!search && normalizeDirectoryText(value).includes(search);
  });
}
