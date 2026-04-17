import { describe, expect, it } from "vitest";
import { generateFixPlan } from "../../src/domain/review/aiSuggestionEngine.js";
import { ReviewIssue } from "../../src/domain/review/types.js";

const issues: ReviewIssue[] = [
  {
    id: "a",
    type: "alignment",
    severity: "high",
    score: 0.9,
    bbox: { x: 20, y: 15, width: 40, height: 20 },
    message: "Header misaligned against reference baseline.",
    suggestion: "Align header container to the 16px grid baseline."
  },
  {
    id: "b",
    type: "color",
    severity: "medium",
    score: 0.52,
    bbox: { x: 12, y: 60, width: 48, height: 18 },
    message: "Button color token mismatched.",
    suggestion: "Use primary token from the design system."
  }
];

describe("ai suggestion engine", () => {
  it("creates fix plan sorted by highest impact first", () => {
    const plan = generateFixPlan(issues);

    expect(plan.length).toBe(2);
    expect(plan[0].priority).toBe(1);
    expect(plan[0].title.toLowerCase()).toContain("alignment");
    expect(plan[0].actions.length).toBeGreaterThan(0);
  });
});
