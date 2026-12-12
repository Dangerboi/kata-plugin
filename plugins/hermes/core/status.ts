// Generated from core/status.ts; edit there.
// The plan statuses and the record guards: the stable leaf modules that read these import it instead of the plan vocabulary of model.ts.

export type Status = "pending" | "in_progress" | "completed" | "abandoned" | "blocked";
export const OPEN: ReadonlySet<Status> = new Set(["pending", "in_progress", "blocked"]);
export const WORKING: ReadonlySet<Status> = new Set(["in_progress", "blocked"]);

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
export const asRecord = (value: unknown): Record<string, unknown> | undefined => isRecord(value) ? value : undefined;
