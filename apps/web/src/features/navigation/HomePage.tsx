import { Navigate } from "react-router-dom";
import { useBoards } from "../../api/boards";
import { useMe } from "../../api/hooks";
import { Loading, ErrorState } from "../../app/states";
import { BoardsPage } from "../boards/BoardsPage";
import { selectedBoards, useNavigationPreferences } from "./preferences";
export function HomePage() {
  const me = useMe(),
    boards = useBoards();
  const [prefs] = useNavigationPreferences(me.data?.user.id ?? "anonymous");
  if (boards.isPending) return <Loading />;
  if (boards.isError) return <ErrorState error={boards.error} onRetry={() => void boards.refetch()} />;
  const items = boards.data.items,
    mine = items.find((board) => board.kind === "mine");
  const chosen =
    prefs.start === "board"
      ? items.find((board) => board.id === prefs.startBoard)
      : prefs.start === "mine"
        ? mine
        : selectedBoards(items, prefs.recent)[0];
  if (chosen) return <Navigate replace to={`/boards/${chosen.id}`} />;
  if (prefs.start !== "last" && mine) return <Navigate replace to={`/boards/${mine.id}`} />;
  return <BoardsPage compactStart />;
}
