import { ReviewIssue } from "./types.js";

export interface FixPlanItem {
  priority: number;
  title: string;
  rationale: string;
  actions: string[];
}

export function generateFixPlan(issues: ReviewIssue[]): FixPlanItem[] {
  const sorted = [...issues].sort((a, b) => b.score - a.score);
  const top = sorted.slice(0, 5);

  return top.map((issue, index) => {
    const title = `${issue.type} issue near (${issue.bbox.x}, ${issue.bbox.y})`;
    return {
      priority: index + 1,
      title,
      rationale: issue.message,
      actions: [
        `Inspect component bounds around ${issue.bbox.width}x${issue.bbox.height} region`,
        `Apply suggested fix: ${issue.suggestion}`,
        "Re-run visual comparison to confirm mismatch reduction"
      ]
    };
  });
}
