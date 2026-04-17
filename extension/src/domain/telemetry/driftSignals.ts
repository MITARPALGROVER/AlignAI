import { DecisionEvent } from "../audit/auditLog.js";

export interface DriftMetrics {
  sampleSize: number;
  overrideRate: number;
  manualReviewRate: number;
  declineRate: number;
  averageScore: number;
  traceCompletenessRate: number;
}

export interface DriftSignal {
  metric: keyof DriftMetrics;
  severity: "info" | "warning" | "critical";
  message: string;
}

export function computeDriftMetrics(events: DecisionEvent[]): DriftMetrics {
  if (events.length === 0) {
    return {
      sampleSize: 0,
      overrideRate: 0,
      manualReviewRate: 0,
      declineRate: 0,
      averageScore: 0,
      traceCompletenessRate: 0
    };
  }

  const uniqueDecisionMap = new Map<string, DecisionEvent>();
  for (const event of events) {
    uniqueDecisionMap.set(event.decisionId, event);
  }

  const decisions = [...uniqueDecisionMap.values()].map((event) => event.payload);
  const sampleSize = decisions.length;

  const overrides = decisions.filter((packet) => Boolean(packet.override)).length;
  const manualReviews = decisions.filter((packet) => packet.outcome === "manual-review").length;
  const declines = decisions.filter((packet) => packet.outcome === "auto-decline").length;
  const averageScore = decisions.reduce((acc, packet) => acc + packet.score.score, 0) / sampleSize;
  const traceCompleteness = decisions.filter((packet) => packet.policy.trace.length > 0 && packet.reasons.length > 0).length;

  return {
    sampleSize,
    overrideRate: Number((overrides / sampleSize).toFixed(3)),
    manualReviewRate: Number((manualReviews / sampleSize).toFixed(3)),
    declineRate: Number((declines / sampleSize).toFixed(3)),
    averageScore: Number(averageScore.toFixed(2)),
    traceCompletenessRate: Number((traceCompleteness / sampleSize).toFixed(3))
  };
}

export function detectDriftSignals(metrics: DriftMetrics): DriftSignal[] {
  const signals: DriftSignal[] = [];

  if (metrics.sampleSize === 0) {
    signals.push({
      metric: "sampleSize",
      severity: "info",
      message: "No decisions available yet for drift detection"
    });
    return signals;
  }

  if (metrics.overrideRate > 0.2) {
    signals.push({
      metric: "overrideRate",
      severity: "warning",
      message: "Override rate is above 20%, review policy-model alignment"
    });
  }

  if (metrics.declineRate > 0.55) {
    signals.push({
      metric: "declineRate",
      severity: "critical",
      message: "Decline rate is above 55%, risk of over-restrictive policy"
    });
  }

  if (metrics.traceCompletenessRate < 1) {
    signals.push({
      metric: "traceCompletenessRate",
      severity: "critical",
      message: "Some decisions are missing explainability trace coverage"
    });
  }

  if (signals.length === 0) {
    signals.push({
      metric: "sampleSize",
      severity: "info",
      message: "No concerning drift signals detected"
    });
  }

  return signals;
}
