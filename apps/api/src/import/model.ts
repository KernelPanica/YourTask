export type ImportState = "created" | "updated" | "unchanged" | "skipped" | "loss";
export type ImportKind =
  | "project"
  | "person"
  | "ticket"
  | "comment"
  | "history"
  | "link"
  | "attachment"
  | "roadmap"
  | "absence";

export interface ImportEntry {
  kind: ImportKind;
  sourceKey: string;
  state: ImportState;
  message?: string;
  targetId?: string;
}

export type ReportImport = (entry: ImportEntry) => void;

export interface TaigaPerson {
  sourceKey: string;
  username?: string;
  email?: string;
  name: string;
}

export interface TaigaComment {
  sourceKey: string;
  authorKey?: string;
  body: string;
  createdAt: number;
  editedAt?: number;
}

export interface TaigaHistory {
  sourceKey: string;
  actorKey?: string;
  at: number;
  field: string;
  from: unknown;
  to: unknown;
  fromText?: string;
  toText?: string;
}

export interface TaigaAttachment {
  sourceKey: string;
  ticketKey: string;
  name: string;
  url?: string;
  size?: number;
  contentType?: string;
  inlineData?: string;
  authorKey?: string;
  createdAt?: number;
}

export interface TaigaTicket {
  sourceKey: string;
  project: string;
  ref: number;
  legacyNumber: string;
  aliases: string[];
  spaceSlug: string;
  typeKey: string;
  title: string;
  description: string;
  statusName: string;
  outcome?: string;
  archiveReason?: "unmarked" | "postponed";
  priority?: string;
  tags: string[];
  assigneeKeys: string[];
  watcherKeys: string[];
  createdByKey?: string;
  createdAt: number;
  updatedAt: number;
  startDate?: string;
  endDate?: string;
  historyIncomplete: boolean;
  comments: TaigaComment[];
  restrictedCommentKeys?: string[];
  history: TaigaHistory[];
}

export interface TaigaRelation {
  sourceKey: string;
  fromKey: string;
  toKey: string;
  kind: "parent" | "blocks" | "relates" | "duplicates" | "causes";
}
export interface TaigaImport {
  people: TaigaPerson[];
  tickets: TaigaTicket[];
  relations: TaigaRelation[];
  attachments: TaigaAttachment[];
}

export interface TaigaOptions {
  profile?: "aos-legacy";
  namespace?: string;
  /** Create isolated spaces from explicit project-name mappings; never copy access grants. */
  createSpaces?: boolean;
  projectMap?: Record<
    string,
    { spaceSlug: string; spaceName?: string; typeKey?: string; archiveReason?: "unmarked" | "postponed" }
  >;
  typeMap?: Record<string, string>;
  priorWork?: { hypotheses?: "tag" | "archive"; production?: "tag" | "archive" };
  statusByType?: Record<string, Record<string, Record<string, string>>>;
  statusMap?: Record<string, Record<string, string>>;
}
