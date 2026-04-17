import {
  DEFAULT_POLICY_PACK,
  DecisionInput,
  PolicyPack
} from "../domain/contracts/decisionContract.js";
import { LendingDecisionOrchestrator } from "../background/orchestrator.js";

function nowIso(): string {
  return new Date().toISOString();
}

const baseApplicant = {
  applicantId: "applicant-base",
  age: 31,
  annualIncome: 95000,
  existingDebt: 18000,
  creditHistoryMonths: 72,
  sanctioned: false,
  employmentYears: 5
};

export function defaultScenarios(): DecisionInput[] {
  return [
    {
      correlationId: "scenario-thin-file",
      timestampIso: nowIso(),
      jurisdiction: "US",
      requestedAmount: 25000,
      termMonths: 48,
      consentToDataProcessing: true,
      applicant: {
        ...baseApplicant,
        applicantId: "thin-file",
        creditHistoryMonths: 9,
        employmentYears: 1
      }
    },
    {
      correlationId: "scenario-borderline",
      timestampIso: nowIso(),
      jurisdiction: "EU",
      requestedAmount: 42000,
      termMonths: 60,
      consentToDataProcessing: true,
      applicant: {
        ...baseApplicant,
        applicantId: "borderline",
        annualIncome: 70000,
        existingDebt: 32000,
        creditHistoryMonths: 36
      }
    },
    {
      correlationId: "scenario-strong",
      timestampIso: nowIso(),
      jurisdiction: "SG",
      requestedAmount: 16000,
      termMonths: 36,
      consentToDataProcessing: true,
      applicant: {
        ...baseApplicant,
        applicantId: "strong-case",
        annualIncome: 120000,
        existingDebt: 12000,
        creditHistoryMonths: 96
      }
    },
    {
      correlationId: "scenario-sanctions-hit",
      timestampIso: nowIso(),
      jurisdiction: "IN",
      requestedAmount: 15000,
      termMonths: 24,
      consentToDataProcessing: true,
      applicant: {
        ...baseApplicant,
        applicantId: "sanctions-hit",
        sanctioned: true
      }
    }
  ];
}

export async function runDefaultScenarios(orchestrator: LendingDecisionOrchestrator) {
  const scenarios = defaultScenarios();
  const results = [];

  for (const scenario of scenarios) {
    const packet = await orchestrator.evaluate(scenario, DEFAULT_POLICY_PACK);
    results.push(packet);
  }

  return results;
}

export function stricterPolicyPack(): PolicyPack {
  return {
    ...DEFAULT_POLICY_PACK,
    version: "policy-v2-stricter",
    autoApproveFloorScore: 740,
    maxLoanToIncomeRatio: 0.45,
    maxDtiByJurisdiction: {
      US: 0.42,
      EU: 0.38,
      IN: 0.46,
      SG: 0.4
    }
  };
}
