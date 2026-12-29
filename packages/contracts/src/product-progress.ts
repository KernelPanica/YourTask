/** Fixed decimal strings cross the JSON boundary without losing currency precision. */
export type ProgressMode = "note" | "add" | "set";
export type ProgressSourceKind = "git" | "sale" | "custom";
export type ProductStageKind = "stage" | "release";
export type ProductProgressMode = "metric" | "linked_work";
export interface LinkedWorkProgress {
  completed: number;
  total: number;
}
export interface ProductDefinition {
  progressMode?: ProductProgressMode;
  name: string;
  metric: string;
  unit: string;
  target: string;
}
export interface ProductSummary extends ProductDefinition {
  id: string;
  spaceId: string;
  version: number;
  canManage: boolean;
  canConnect: boolean;
}
export interface ProductStage {
  id: string;
  name: string;
  kind: ProductStageKind;
  ticketKey: string | null;
}
export interface ProductSource {
  id: string;
  name: string;
  kind: ProgressSourceKind;
  mode: ProgressMode;
  stageId: string | null;
  state: "active" | "paused" | "revoked";
}
export interface ProgressEntry {
  id: string;
  stageId: string | null;
  sourceId: string | null;
  source: string | null;
  author: string | null;
  body: string;
  kind: ProgressMode | "release";
  amount: string | null;
  value: string | null;
  occurredAt: string;
  receivedAt: string;
}
export interface ProductMeasure {
  id: string;
  date: string;
  value: string;
}
export interface ProgressSummary extends ProductSummary {
  linkedWork?: LinkedWorkProgress;
  value: string | null;
  series: ProductMeasure[];
}
export interface ProductOverview extends ProgressSummary {
  selected?: ProgressEntry;
  stages: ProductStage[];
  sources: ProductSource[];
  entries: ProgressEntry[];
  nextCursor: string | null;
}
export interface ProductUpdate {
  eventId: string;
  stageId?: string | null;
  body: string;
  value?: string;
}
export interface CreateProductSource {
  name: string;
  kind: ProgressSourceKind;
  mode: ProgressMode;
  stageId?: string | null;
}
export interface CreateProductStage {
  name: string;
  kind: ProductStageKind;
  ticketKey?: string;
}
export interface IssuedProductSource {
  source: ProductSource;
  endpoint: string;
  secret: string;
}

export type ReleaseAction = "include" | "update" | "exclude" | "carry";
export interface ReleaseCard {
  key: string;
  title: string;
  version: number;
  action: ReleaseAction;
}
export interface ReleaseComposition {
  stage: ProductStage;
  confirmedAt: string | null;
  previousStageId: string | null;
  availableBases: ProductStage[];
  planTypeId: string | null;
  cards: ReleaseCard[];
  canConfirm: boolean;
  snapshot: string | null;
  outcomes: { statusId: string; name: string; values: string[] }[];
}
export interface ConfirmRelease {
  planTypeId: string;
  previousStageId?: string;
  snapshot: string;
  excludedKeys: string[];
  statusId: string;
  outcome: string;
  eventId: string;
}
