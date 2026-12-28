export type AbsenceCreateRow = { personId: string; startDate: string; endDate: string; reason?: string };
export type AbsenceDateRow = { key: string; version: number; startDate: string; endDate: string };
export type AbsenceBatchInput =
  | { requestId: string; spaceId: string; kind: "create"; rows: AbsenceCreateRow[] }
  | { requestId: string; spaceId: string; kind: "dates"; rows: AbsenceDateRow[] };
