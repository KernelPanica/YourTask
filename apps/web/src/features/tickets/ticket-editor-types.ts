import type { Ticket } from "@yourtask/contracts";

export type OnError = (base: Ticket) => (error: unknown) => void;
