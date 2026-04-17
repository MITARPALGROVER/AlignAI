import {
  DecisionOutcome,
  DecisionPacket,
  OverrideMetadata
} from "../contracts/decisionContract.js";

export interface OverrideRequest {
  reviewerId: string;
  justification: string;
  nextOutcome: DecisionOutcome;
}

export function applyOverride(packet: DecisionPacket, request: OverrideRequest): DecisionPacket {
  if (!request.reviewerId.trim()) {
    throw new Error("Override rejected: reviewerId is required");
  }
  if (request.justification.trim().length < 12) {
    throw new Error("Override rejected: justification must be at least 12 characters");
  }

  const hasHardStop = packet.policy.violations.some((violation) => violation.hardStop);
  if (hasHardStop && request.nextOutcome === "auto-approve") {
    throw new Error("Override rejected: hard-stop policies cannot be overridden to auto-approve");
  }

  const override: OverrideMetadata = {
    reviewerId: request.reviewerId.trim(),
    justification: request.justification.trim(),
    overriddenAtIso: new Date().toISOString(),
    previousOutcome: packet.outcome,
    nextOutcome: request.nextOutcome
  };

  return {
    ...packet,
    outcome: request.nextOutcome,
    override,
    reasons: [
      ...packet.reasons,
      {
        code: "HITL_OVERRIDE",
        message: `Outcome changed from ${override.previousOutcome} to ${override.nextOutcome} by reviewer ${override.reviewerId}`,
        source: "override"
      }
    ]
  };
}
