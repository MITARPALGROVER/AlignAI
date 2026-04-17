export type DecisionOutcome = "auto-approve" | "manual-review" | "auto-decline";

export type RiskBand = "low" | "medium" | "high";

export interface ApplicantProfile {
  applicantId: string;
  age: number;
  annualIncome: number;
  existingDebt: number;
  creditHistoryMonths: number;
  sanctioned: boolean;
  employmentYears: number;
}

export interface DecisionInput {
  correlationId: string;
  timestampIso: string;
  jurisdiction: "US" | "EU" | "IN" | "SG";
  requestedAmount: number;
  termMonths: number;
  applicant: ApplicantProfile;
  consentToDataProcessing: boolean;
}

export interface RuleTraceEntry {
  ruleId: string;
  passed: boolean;
  hardStop: boolean;
  message: string;
}

export interface PolicyViolation {
  ruleId: string;
  hardStop: boolean;
  reason: string;
}

export interface PolicyResult {
  policyVersion: string;
  eligible: boolean;
  requiresManualReview: boolean;
  violations: PolicyViolation[];
  trace: RuleTraceEntry[];
}

export interface ScoreResult {
  modelVersion: string;
  score: number;
  confidence: number;
  riskBand: RiskBand;
  factors: string[];
}

export interface DecisionReason {
  code: string;
  message: string;
  source: "policy" | "model" | "override";
}

export interface OverrideMetadata {
  reviewerId: string;
  justification: string;
  overriddenAtIso: string;
  previousOutcome: DecisionOutcome;
  nextOutcome: DecisionOutcome;
}

export interface DecisionPacket {
  decisionId: string;
  correlationId: string;
  createdAtIso: string;
  input: DecisionInput;
  policy: PolicyResult;
  score: ScoreResult;
  outcome: DecisionOutcome;
  reasons: DecisionReason[];
  override?: OverrideMetadata;
}

export interface PolicyPack {
  version: string;
  minAge: number;
  maxDtiByJurisdiction: Record<DecisionInput["jurisdiction"], number>;
  manualReviewFloorScore: number;
  autoApproveFloorScore: number;
  autoDeclineCeilingScore: number;
  maxLoanToIncomeRatio: number;
}

export const DEFAULT_POLICY_PACK: PolicyPack = {
  version: "policy-v1",
  minAge: 18,
  maxDtiByJurisdiction: {
    US: 0.45,
    EU: 0.4,
    IN: 0.5,
    SG: 0.42
  },
  manualReviewFloorScore: 620,
  autoApproveFloorScore: 720,
  autoDeclineCeilingScore: 619,
  maxLoanToIncomeRatio: 0.55
};
