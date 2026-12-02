// Labelling pipeline tunables.
export const BATCH_SIZE = 20;
export const SUMMARY_MAX_CHARS = 1500;
export const SEED_SUMMARY_MAX_CHARS = 600;
export const SEED_SAMPLE = 100;
export const SEED_MIN_SESSIONS = 20;
export const SEED_MIN_INTENTS = 8;
export const SEED_MAX_INTENTS = 20;
export const MAX_ACTIVE_INTENTS = 30;
export const ON_VIEW_BATCHES = 1;
export const WORKER_BATCHES = 5;
export const LEASE_MS = 120_000;
export const DAILY_TOKEN_BUDGET = 1_000_000;
export const WORK_TIME_BUDGET_MS = 30_000;

/** Each session in an `<sessions>` prompt block is introduced by a line `### session <id>`. */
export const SESSION_MARKER = "### session ";
