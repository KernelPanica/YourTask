import type { BoardSummary } from "@yourtask/contracts";

export function groupBoards(boards: readonly BoardSummary[], locale: string) {
  const personal: BoardSummary[] = [];
  const spaces = new Map<string, { id: string; name: string; boards: BoardSummary[] }>();
  for (const board of boards) {
    if (board.owner.kind === "person") {
      personal.push(board);
      continue;
    }
    const { spaceId, spaceName } = board.owner;
    const group = spaces.get(spaceId) ?? { id: spaceId, name: spaceName, boards: [] };
    group.boards.push(board);
    spaces.set(spaceId, group);
  }
  const compare = new Intl.Collator(locale, { numeric: true }).compare;
  return {
    personal: personal.sort((a, b) => Number(b.kind === "mine") - Number(a.kind === "mine") || compare(a.name, b.name)),
    spaces: [...spaces.values()]
      .sort((a, b) => compare(a.name, b.name))
      .map((group) => ({
        ...group,
        boards: group.boards.sort((a, b) => compare(a.name, b.name)),
      })),
  };
}
