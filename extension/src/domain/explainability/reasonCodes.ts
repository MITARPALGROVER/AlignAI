import {
  DecisionOutcome,
  DecisionReason,
  PolicyResult,
  ScoreResult
} from "../contracts/decisionContract.js";

export function buildReasonCodes(
  outcome: DecisionOutcome,
  policy: PolicyResult,
  score: ScoreResult
): DecisionReason[] {
  const reasons: DecisionReason[] = [];

  for (const violation of policy.violations) {
    reasons.push({
      code: `POLICY_${violation.ruleId}`,
      message: violation.reason,
      source: "policy"
    });
  }

  if (score.score >= 720) {
    reasons.push({
      code: "MODEL_STRONG_SCORE",
      message: `Model score ${score.score} indicates low risk`,
      source: "model"
    });
  } else if (score.score >= 620) {
    reasons.push({
      code: "MODEL_BORDERLINE_SCORE",
      message: `Model score ${score.score} indicates moderate risk`,
      source: "model"
    });
  } else {
    reasons.push({
      code: "MODEL_WEAK_SCORE",
      message: `Model score ${score.score} indicates elevated risk`,
      source: "model"
    });
  }

  if (score.confidence < 0.7) {
    reasons.push({
      code: "MODEL_LOW_CONFIDENCE",
      message: `Model confidence ${score.confidence} is below 0.7 threshold`,
      source: "model"
    });
  }

  reasons.push({
    code: `OUTCOME_${outcome.toUpperCase().replace("-", "_")}`,
    message: `Final outcome is ${outcome}`,
    source: "model"
  });

  return reasons;
}
