import type { BoardCard, BoardColumn, BoardStatusOption } from "@yourtask/contracts";

export interface Choice {
  column: BoardColumn;
  status: BoardStatusOption;
  outcome?: string;
}

export interface Chooser {
  card: BoardCard;
  title: string;
  choices: Choice[];
  adjacent?: { column: BoardColumn; previous: string | null; next: string | null };
  beforeKey: string | null;
  x: number;
  y: number;
}

export type NoticeState = { tone: "danger" | "success" | "info"; text: string; items?: string[]; link?: string } | null;
