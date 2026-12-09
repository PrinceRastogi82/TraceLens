// Shared constants for the fault harness (inject.ts) and the detector (detect.ts).
// One place, so the two files can never disagree about what "enough spans" means.

// A run counts only if the culprit service has at least this many spans in BOTH windows.
// Guess, not tuned. Below this, traffic did not reach the service and the run is unusable.
export const MIN_RUN_SPANS = 50;