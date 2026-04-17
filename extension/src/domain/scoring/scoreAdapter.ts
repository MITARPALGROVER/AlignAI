import { DecisionInput, RiskBand, ScoreResult } from "../contracts/decisionContract.js";

function computeRiskBand(score: number): RiskBand {
  if (score >= 720) {
    return "low";
  }
  if (score >= 620) {
    return "medium";
  }
  return "high";
}

export interface ScoreAdapter {
  score(input: DecisionInput): ScoreResult;
}

export class MockScoreAdapter implements ScoreAdapter {
  private readonly modelVersion: string;

  constructor(modelVersion = "mock-score-v1") {
    this.modelVersion = modelVersion;
  }

  score(input: DecisionInput): ScoreResult {
    const applicant = input.applicant;
    let score = 650;
    const factors: string[] = [];

    if (applicant.creditHistoryMonths >= 60) {
      score += 60;
      factors.push("Long credit history");
    } else if (applicant.creditHistoryMonths < 12) {
      score -= 45;
      factors.push("Limited credit history");
    }

    const dti = applicant.existingDebt / Math.max(applicant.annualIncome, 1);
    if (dti <= 0.25) {
      score += 40;
      factors.push("Healthy debt-to-income");
    } else if (dti > 0.5) {
      score -= 70;
      factors.push("High debt-to-income");
    }

    if (applicant.employmentYears >= 4) {
      score += 35;
      factors.push("Stable employment history");
    } else if (applicant.employmentYears < 1) {
      score -= 40;
      factors.push("Unstable employment history");
    }

    const requestedToIncome = input.requestedAmount / Math.max(applicant.annualIncome, 1);
    if (requestedToIncome > 0.65) {
      score -= 50;
      factors.push("Aggressive requested amount");
    }

    if (!input.consentToDataProcessing) {
      score -= 120;
      factors.push("No consent to data processing");
    }

    score = Math.max(300, Math.min(850, score));

    const confidence = Math.max(
      0,
      Math.min(1, 0.6 + Math.min(applicant.creditHistoryMonths, 120) / 300 + applicant.employmentYears / 20)
    );

    return {
      modelVersion: this.modelVersion,
      score,
      confidence: Number(confidence.toFixed(3)),
      riskBand: computeRiskBand(score),
      factors
    };
  }
}
