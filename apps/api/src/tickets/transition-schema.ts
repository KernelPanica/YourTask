const date = { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;
const fieldValue = {
  anyOf: [
    { type: "null" },
    { type: "number" },
    { type: "string", maxLength: 5000 },
    { type: "array", maxItems: 200, items: { type: "string", maxLength: 64 } },
  ],
} as const;
const checklistItem = {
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

export const transitionChangesSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    description: { type: "string", maxLength: 100_000 },
    values: { type: "object", maxProperties: 100, additionalProperties: fieldValue },
    checklist: { type: "array", maxItems: 300, items: checklistItem },
    startDate: date,
    endDate: date,
    people: {
      type: "object",
      additionalProperties: false,
      properties: {
        assigneeIds: { type: "array", maxItems: 50, items: { type: "string", maxLength: 64 } },
        customerId: { type: ["string", "null"], maxLength: 64 },
              customerIds: { type: "array", maxItems: 50, uniqueItems: true, items: { type: "string", maxLength: 64 } },
              reviewerIds: { type: "array", maxItems: 50, uniqueItems: true, items: { type: "string", maxLength: 64 } },
        testerId: { type: ["string", "null"], maxLength: 64 },
        watcherIds: { type: "array", maxItems: 200, items: { type: "string", maxLength: 64 } },
      },
    },
  },
} as const;
