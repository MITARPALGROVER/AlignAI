import {
  DecisionInput,
  DecisionOutcome,
  DecisionPacket,
  DEFAULT_POLICY_PACK,
  PolicyPack
} from "../domain/contracts/decisionContract.js";
import { evaluatePolicy } from "../domain/policy/policyEngine.js";
import { MockScoreAdapter, ScoreAdapter } from "../domain/scoring/scoreAdapter.js";
import { buildReasonCodes } from "../domain/explainability/reasonCodes.js";
import { applyOverride, OverrideRequest } from "../domain/hitl/overrideFlow.js";
import { AuditLog } from "../domain/audit/auditLog.js";
import { computeDriftMetrics, detectDriftSignals } from "../domain/telemetry/driftSignals.js";

function randomId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `dec_${Math.random().toString(36).slice(2)}`;
}

function chooseOutcome(input: {
  policyEligible: boolean;
  policyNeedsManualReview: boolean;
  hasHardStop: boolean;
  score: number;
  policyPack: PolicyPack;
}): DecisionOutcome {
  if (input.hasHardStop || !input.policyEligible) {
    return "auto-decline";
  }
  if (input.policyNeedsManualReview) {
    return "manual-review";
  }
  if (input.score >= input.policyPack.autoApproveFloorScore) {
    return "auto-approve";
  }
  if (input.score <= input.policyPack.autoDeclineCeilingScore) {
    return "auto-decline";
  }
  return "manual-review";
}

export class LendingDecisionOrchestrator {
  private readonly scoreAdapter: ScoreAdapter;
  private readonly auditLog: AuditLog;

  constructor(scoreAdapter?: ScoreAdapter, auditLog?: AuditLog) {
    this.scoreAdapter = scoreAdapter ?? new MockScoreAdapter();
    this.auditLog = auditLog ?? new AuditLog();
  }

  async evaluate(input: DecisionInput, policyPack: PolicyPack = DEFAULT_POLICY_PACK): Promise<DecisionPacket> {
    const policy = evaluatePolicy(input, policyPack);
    const score = this.scoreAdapter.score(input);

    const hasHardStop = policy.violations.some((violation) => violation.hardStop);
    const outcome = chooseOutcome({
      policyEligible: policy.eligible,
      policyNeedsManualReview: policy.requiresManualReview,
      hasHardStop,
      score: score.score,
      policyPack
    });

    const packet: DecisionPacket = {
      decisionId: randomId(),
      correlationId: input.correlationId,
      createdAtIso: new Date().toISOString(),
      input,
      policy,
      score,
      outcome,
      reasons: buildReasonCodes(outcome, policy, score)
    };

    await this.auditLog.appendEvent("decision-created", "system", packet);

    return packet;
  }

  async applyHumanOverride(packet: DecisionPacket, request: OverrideRequest): Promise<DecisionPacket> {
    const overridden = applyOverride(packet, request);
    await this.auditLog.appendEvent("decision-overridden", request.reviewerId, overridden);
    return overridden;
  }

  async getAuditBundle(decisionId: string) {
    return this.auditLog.buildDecisionBundle(decisionId);
  }

  async getTelemetry() {
    const events = await this.auditLog.getEvents();
    const metrics = computeDriftMetrics(events);
    const signals = detectDriftSignals(metrics);

    return {
      metrics,
      signals
    };
  }

  async replay(input: DecisionInput, newPolicyPack: PolicyPack) {
    return this.evaluate(input, newPolicyPack);
  }
}
