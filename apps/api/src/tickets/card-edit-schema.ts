/** Shared by the Task editor and the versioned projection delegated to planning clients. */
export const checklistItem = {
  type: "object",
  additionalProperties: false,
  required: ["text", "done"],
  properties: {
    id: { type: "string", maxLength: 64 },
    text: { type: "string", maxLength: 500 },
    done: { type: "boolean" },
    childKey: { anyOf: [{ type: "null" }, { type: "string", maxLength: 40 }] },
  },
} as const;

export const cardEditFields = {
  reviewPolicy: { type: "string", enum: ["any", "all"] },
  description: { type: "string", maxLength: 100_000 },
  checklist: { type: "array", maxItems: 300, items: checklistItem },
  tags: { type: "array", maxItems: 50, items: { type: "string", maxLength: 60 } },
  blocked: { type: "boolean" },
  blockedReason: { type: ["string", "null"], maxLength: 500 },
} as const;
export const participantFields = {
  assigneeIds: { type: "array", maxItems: 50, items: { type: "string", maxLength: 64 } },
  customerId: { type: ["string", "null"], maxLength: 64 },
  customerIds: { type: "array", maxItems: 50, uniqueItems: true, items: { type: "string", maxLength: 64 } },
  reviewerIds: { type: "array", maxItems: 50, uniqueItems: true, items: { type: "string", maxLength: 64 } },
  testerId: { type: ["string", "null"], maxLength: 64 },
  watcherIds: { type: "array", maxItems: 200, items: { type: "string", maxLength: 64 } },
} as const;
