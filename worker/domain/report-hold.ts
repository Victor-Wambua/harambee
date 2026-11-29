/** Reports of a fake drive. Several different people must report before a drive is paused. */
export const HOLD_THRESHOLD = 3;
export const REPORT_WINDOW_MS = 24 * 3_600_000;

export function shouldHold(distinctReporters: number): boolean {
  return distinctReporters >= HOLD_THRESHOLD;
}

export const REPORT_REASONS = ['fake', 'not_the_organiser', 'wrong_details', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
