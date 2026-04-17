import {
  DecisionInput,
  PolicyPack,
  PolicyResult,
  PolicyViolation,
  RuleTraceEntry
} from "../contracts/decisionContract.js";

const REQUIRED_FIELDS_RULE = "REQUIRED_FIELDS";

function hasMissingRequiredData(input: DecisionInput): string[] {
  const missing: string[] = [];

  if (!input.consentToDataProcessing) {
    missing.push("consentToDataProcessing");
  }
  if (input.requestedAmount <= 0) {
    missing.push("requestedAmount");
  }
  if (input.termMonths <= 0) {
    missing.push("termMonths");
  }
  if (!input.applicant.applicantId) {
    missing.push("applicant.applicantId");
  }
  if (input.applicant.annualIncome <= 0) {
    missing.push("applicant.annualIncome");
  }

  return missing;
}

export function evaluatePolicy(input: DecisionInput, policyPack: PolicyPack): PolicyResult {
  const trace: RuleTraceEntry[] = [];
  const violations: PolicyViolation[] = [];

  const missing = hasMissingRequiredData(input);
  const requiredFieldsPassed = missing.length === 0;
  trace.push({
    ruleId: REQUIRED_FIELDS_RULE,
    passed: requiredFieldsPassed,
    hardStop: true,
    message: requiredFieldsPassed
      ? "All required fields provided"
      : `Missing required fields: ${missing.join(", ")}`
  });

  if (!requiredFieldsPassed) {
    violations.push({
      ruleId: REQUIRED_FIELDS_RULE,
      hardStop: true,
      reason: `Missing required fields: ${missing.join(", ")}`
    });
  }

  const agePassed = input.applicant.age >= policyPack.minAge;
  trace.push({
    ruleId: "MIN_AGE",
    passed: agePassed,
    hardStop: true,
    message: agePassed
      ? `Applicant meets minimum age ${policyPack.minAge}`
      : `Applicant age ${input.applicant.age} is below ${policyPack.minAge}`
  });
  if (!agePassed) {
    violations.push({
      ruleId: "MIN_AGE",
      hardStop: true,
      reason: "Applicant below minimum legal age"
    });
  }

  const sanctionedPassed = !input.applicant.sanctioned;
  trace.push({
    ruleId: "SANCTIONS_CHECK",
    passed: sanctionedPassed,
    hardStop: true,
    message: sanctionedPassed
      ? "No sanctions signal found"
      : "Applicant appears on sanctions list"
  });
  if (!sanctionedPassed) {
    violations.push({
      ruleId: "SANCTIONS_CHECK",
      hardStop: true,
      reason: "Sanctions list hit"
    });
  }

  const dti = input.applicant.existingDebt / Math.max(input.applicant.annualIncome, 1);
  const maxDti = policyPack.maxDtiByJurisdiction[input.jurisdiction];
  const dtiPassed = dti <= maxDti;
  trace.push({
    ruleId: "DTI_CAP",
    passed: dtiPassed,
    hardStop: false,
    message: dtiPassed
      ? `DTI ${dti.toFixed(3)} within jurisdiction limit ${maxDti.toFixed(3)}`
      : `DTI ${dti.toFixed(3)} exceeds jurisdiction limit ${maxDti.toFixed(3)}`
  });
  if (!dtiPassed) {
    violations.push({
      ruleId: "DTI_CAP",
      hardStop: false,
      reason: "Debt-to-income ratio above threshold"
    });
  }

  const loanToIncome = input.requestedAmount / Math.max(input.applicant.annualIncome, 1);
  const loanRatioPassed = loanToIncome <= policyPack.maxLoanToIncomeRatio;
  trace.push({
    ruleId: "LOAN_TO_INCOME_CAP",
    passed: loanRatioPassed,
    hardStop: false,
    message: loanRatioPassed
      ? `Loan-to-income ${loanToIncome.toFixed(3)} is acceptable`
      : `Loan-to-income ${loanToIncome.toFixed(3)} exceeds ${policyPack.maxLoanToIncomeRatio.toFixed(3)}`
  });
  if (!loanRatioPassed) {
    violations.push({
      ruleId: "LOAN_TO_INCOME_CAP",
      hardStop: false,
      reason: "Requested amount too high for stated income"
    });
  }

  const hardStops = violations.some((violation) => violation.hardStop);
  const requiresManualReview = !hardStops && violations.length > 0;

  return {
    policyVersion: policyPack.version,
    eligible: !hardStops,
    requiresManualReview,
    violations,
    trace
  };
}
