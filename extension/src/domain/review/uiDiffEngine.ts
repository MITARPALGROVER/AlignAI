import {
  IssueSeverity,
  IssueType,
  ReviewImage,
  ReviewIssue,
  ReviewOptions,
  ReviewResult
} from "./types.js";

interface BlockSignals {
  avgR: number;
  avgG: number;
  avgB: number;
  edgeDensity: number;
  centerX: number;
  centerY: number;
}

const DEFAULT_OPTIONS: Required<ReviewOptions> = {
  blockSize: 24,
  colorThreshold: 34,
  edgeThreshold: 0.12,
  maxIssues: 40
};

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function colorDistance(a: BlockSignals, b: BlockSignals): number {
  const dr = a.avgR - b.avgR;
  const dg = a.avgG - b.avgG;
  const db = a.avgB - b.avgB;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function severityFromScore(score: number): IssueSeverity {
  if (score >= 0.75) {
    return "high";
  }
  if (score >= 0.45) {
    return "medium";
  }
  return "low";
}

function evaluateBlockSignals(
  image: ReviewImage,
  startX: number,
  startY: number,
  width: number,
  height: number
): BlockSignals {
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let edgeCount = 0;
  let total = 0;

  let weightedX = 0;
  let weightedY = 0;
  let edgeWeight = 0;

  const threshold = 18;

  for (let y = startY; y < startY + height; y += 1) {
    for (let x = startX; x < startX + width; x += 1) {
      const index = (y * image.width + x) * 4;
      const r = image.data[index];
      const g = image.data[index + 1];
      const b = image.data[index + 2];

      sumR += r;
      sumG += g;
      sumB += b;
      total += 1;

      if (x + 1 < startX + width && y + 1 < startY + height) {
        const rightIndex = (y * image.width + (x + 1)) * 4;
        const downIndex = ((y + 1) * image.width + x) * 4;

        const l = luminance(r, g, b);
        const lr = luminance(image.data[rightIndex], image.data[rightIndex + 1], image.data[rightIndex + 2]);
        const ld = luminance(image.data[downIndex], image.data[downIndex + 1], image.data[downIndex + 2]);
        const edgeStrength = Math.max(Math.abs(l - lr), Math.abs(l - ld));

        if (edgeStrength >= threshold) {
          edgeCount += 1;
          edgeWeight += edgeStrength;
          weightedX += (x - startX) * edgeStrength;
          weightedY += (y - startY) * edgeStrength;
        }
      }
    }
  }

  return {
    avgR: sumR / Math.max(total, 1),
    avgG: sumG / Math.max(total, 1),
    avgB: sumB / Math.max(total, 1),
    edgeDensity: edgeCount / Math.max(total, 1),
    centerX: edgeWeight === 0 ? width / 2 : weightedX / edgeWeight,
    centerY: edgeWeight === 0 ? height / 2 : weightedY / edgeWeight
  };
}

function classifyIssue(
  ref: BlockSignals,
  impl: BlockSignals,
  colorDelta: number,
  edgeDelta: number,
  options: Required<ReviewOptions>,
  blockTop: number,
  imageHeight: number
): { type: IssueType; suggestion: string; score: number } {
  const centerShift = Math.sqrt((ref.centerX - impl.centerX) ** 2 + (ref.centerY - impl.centerY) ** 2);
  const normalizedColor = clamp(colorDelta / (options.colorThreshold * 2.2), 0, 1);
  const normalizedEdge = clamp(edgeDelta / (options.edgeThreshold * 2), 0, 1);
  const normalizedShift = clamp(centerShift / (options.blockSize * 0.35), 0, 1);

  if (normalizedColor > 0.65 && normalizedEdge < 0.4) {
    return {
      type: "color",
      suggestion: "Match color tokens, opacity, and gradient stops with the Figma reference.",
      score: 0.5 * normalizedColor + 0.2 * normalizedShift + 0.3 * normalizedEdge
    };
  }

  if (normalizedShift > 0.6 && normalizedEdge > 0.35) {
    return {
      type: "alignment",
      suggestion: "Align component anchors and check parent flex/grid constraints.",
      score: 0.55 * normalizedShift + 0.25 * normalizedEdge + 0.2 * normalizedColor
    };
  }

  if (normalizedEdge > 0.6 && normalizedShift <= 0.6) {
    return {
      type: "sizing",
      suggestion: "Verify width, height, and responsive breakpoints for this component.",
      score: 0.6 * normalizedEdge + 0.25 * normalizedColor + 0.15 * normalizedShift
    };
  }

  if (blockTop < imageHeight * 0.32 && normalizedEdge > 0.35) {
    return {
      type: "typography",
      suggestion: "Compare font size, line height, weight, and letter spacing against design specs.",
      score: 0.5 * normalizedEdge + 0.3 * normalizedColor + 0.2 * normalizedShift
    };
  }

  if (normalizedColor > 0.35 && normalizedEdge > 0.35) {
    return {
      type: "component-state",
      suggestion: "Check interactive state styling (hover, active, disabled, focus) for this element.",
      score: 0.4 * normalizedColor + 0.4 * normalizedEdge + 0.2 * normalizedShift
    };
  }

  return {
    type: "spacing",
    suggestion: "Adjust spacing and padding to match the rhythm used in the design.",
    score: 0.45 * normalizedShift + 0.35 * normalizedEdge + 0.2 * normalizedColor
  };
}

export function compareUiScreens(
  reference: ReviewImage,
  implementation: ReviewImage,
  partialOptions: ReviewOptions = {}
): ReviewResult {
  if (reference.width !== implementation.width || reference.height !== implementation.height) {
    throw new Error("Input images must have identical dimensions before comparison");
  }

  const options = {
    ...DEFAULT_OPTIONS,
    ...partialOptions
  };

  const issues: ReviewIssue[] = [];
  let checkedBlocks = 0;
  let mismatchedBlocks = 0;

  for (let y = 0; y < reference.height; y += options.blockSize) {
    for (let x = 0; x < reference.width; x += options.blockSize) {
      const blockWidth = Math.min(options.blockSize, reference.width - x);
      const blockHeight = Math.min(options.blockSize, reference.height - y);
      checkedBlocks += 1;

      const refSignals = evaluateBlockSignals(reference, x, y, blockWidth, blockHeight);
      const implSignals = evaluateBlockSignals(implementation, x, y, blockWidth, blockHeight);

      const colorDelta = colorDistance(refSignals, implSignals);
      const edgeDelta = Math.abs(refSignals.edgeDensity - implSignals.edgeDensity);

      if (colorDelta < options.colorThreshold && edgeDelta < options.edgeThreshold) {
        continue;
      }

      mismatchedBlocks += 1;

      const classification = classifyIssue(
        refSignals,
        implSignals,
        colorDelta,
        edgeDelta,
        options,
        y,
        reference.height
      );

      const issueScore = clamp(classification.score, 0, 1);
      issues.push({
        id: `issue_${x}_${y}`,
        type: classification.type,
        severity: severityFromScore(issueScore),
        score: Number(issueScore.toFixed(3)),
        bbox: {
          x,
          y,
          width: blockWidth,
          height: blockHeight
        },
        message: `${classification.type} mismatch detected (color delta ${colorDelta.toFixed(1)}, structure delta ${edgeDelta.toFixed(3)}).`,
        suggestion: classification.suggestion
      });
    }
  }

  const prioritized = issues.sort((a, b) => b.score - a.score).slice(0, options.maxIssues);

  const highSeverityCount = prioritized.filter((issue) => issue.severity === "high").length;
  const mediumSeverityCount = prioritized.filter((issue) => issue.severity === "medium").length;
  const lowSeverityCount = prioritized.filter((issue) => issue.severity === "low").length;
  const mismatchRate = checkedBlocks === 0 ? 0 : mismatchedBlocks / checkedBlocks;

  return {
    summary: {
      overallScore: Number((100 - mismatchRate * 100).toFixed(1)),
      mismatchRate: Number(mismatchRate.toFixed(3)),
      totalIssues: prioritized.length,
      highSeverityCount,
      mediumSeverityCount,
      lowSeverityCount
    },
    issues: prioritized,
    assumptions: [
      "Reference and implementation were resized to the same viewport dimensions before analysis.",
      "This AI-assisted reviewer prioritizes major visual mismatches and may under-report tiny stylistic nuances.",
      "Human verification is recommended for final acceptance to prevent false positives."
    ]
  };
}
