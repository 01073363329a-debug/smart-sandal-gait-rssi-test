export class QualityTracker {
  constructor() {
    this.reconnectCount = 0;
    this.duplicateBatches = 0;
    this.missingSequences = 0;
    this.clockWarnings = 0;
    this.recentErrors = [];
    this.recentBatches = [];
    this.missingWindows = { left: 0, right: 0 };
    this.totalWindows = { left: 0, right: 0 };
    this.lastClockOffsetMs = null;
  }

  noteError(detail) {
    this.recentErrors.unshift({ at: new Date().toISOString(), detail });
    this.recentErrors = this.recentErrors.slice(0, 20);
  }

  noteBatch(message, { duplicate = false, clockOffsetMs = null } = {}) {
    if (duplicate) {
      this.duplicateBatches += 1;
      return;
    }
    this.lastClockOffsetMs = clockOffsetMs;
    for (const foot of ["left", "right"]) {
      this.totalWindows[foot] += 1;
      if (message.beacons?.[foot]?.aggregate?.missing) {
        this.missingWindows[foot] += 1;
      }
    }
    this.recentBatches.unshift({
      sequence: message.sequence,
      session_id: message.session_id,
      window_id: message.window_id,
      sent_at_utc: message.sent_at_utc,
      left_median: message.beacons.left.aggregate.median_rssi,
      right_median: message.beacons.right.aggregate.median_rssi,
      left_count: message.beacons.left.aggregate.sample_count,
      right_count: message.beacons.right.aggregate.sample_count,
      left_missing: message.beacons.left.aggregate.missing,
      right_missing: message.beacons.right.aggregate.missing,
    });
    this.recentBatches = this.recentBatches.slice(0, 20);
  }

  snapshot() {
    const ratio = (foot) => {
      const total = this.totalWindows[foot];
      if (!total) {
        return 0;
      }
      return this.missingWindows[foot] / total;
    };
    return {
      reconnect_count: this.reconnectCount,
      duplicate_batches: this.duplicateBatches,
      missing_sequences: this.missingSequences,
      clock_warnings: this.clockWarnings,
      last_clock_offset_ms: this.lastClockOffsetMs,
      missing_window_count: { ...this.missingWindows },
      missing_window_ratio: { left: ratio("left"), right: ratio("right") },
      recent_errors: this.recentErrors,
      recent_batches: this.recentBatches,
    };
  }
}
