export interface ReviewImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface ReviewBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type IssueSeverity = "low" | "medium" | "high";

export type IssueType =
  | "spacing"
  | "alignment"
  | "sizing"
  | "typography"
  | "color"
  | "component-state";

export interface ReviewIssue {
  id: string;
  type: IssueType;
  severity: IssueSeverity;
  score: number;
  bbox: ReviewBoundingBox;
  message: string;
  suggestion: string;
}

export interface ReviewSummary {
  overallScore: number;
  mismatchRate: number;
  totalIssues: number;
  highSeverityCount: number;
  mediumSeverityCount: number;
  lowSeverityCount: number;
}

export interface ReviewOptions {
  blockSize?: number;
  colorThreshold?: number;
  edgeThreshold?: number;
  maxIssues?: number;
}

export interface ReviewResult {
  summary: ReviewSummary;
  issues: ReviewIssue[];
  assumptions: string[];
}
