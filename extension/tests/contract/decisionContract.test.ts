import { describe, expect, it } from "vitest";
import { compareUiScreens } from "../../src/domain/review/uiDiffEngine.js";
import { ReviewImage } from "../../src/domain/review/types.js";

function createSolidImage(width: number, height: number, r: number, g: number, b: number): ReviewImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < data.length; index += 4) {
    data[index] = r;
    data[index + 1] = g;
    data[index + 2] = b;
    data[index + 3] = 255;
  }
  return { width, height, data };
}

function paintRect(image: ReviewImage, x: number, y: number, width: number, height: number, color: [number, number, number]) {
  for (let dy = y; dy < y + height; dy += 1) {
    for (let dx = x; dx < x + width; dx += 1) {
      const pixel = (dy * image.width + dx) * 4;
      image.data[pixel] = color[0];
      image.data[pixel + 1] = color[1];
      image.data[pixel + 2] = color[2];
      image.data[pixel + 3] = 255;
    }
  }
}

describe("ui diff engine", () => {
  it("returns high design match for identical screens", () => {
    const reference = createSolidImage(80, 80, 240, 240, 240);
    const implementation = createSolidImage(80, 80, 240, 240, 240);

    const result = compareUiScreens(reference, implementation, {
      blockSize: 20,
      colorThreshold: 20,
      edgeThreshold: 0.08,
      maxIssues: 20
    });

    expect(result.summary.totalIssues).toBe(0);
    expect(result.summary.overallScore).toBe(100);
  });

  it("detects and scores mismatches in modified regions", () => {
    const reference = createSolidImage(120, 120, 235, 235, 235);
    const implementation = createSolidImage(120, 120, 235, 235, 235);

    paintRect(implementation, 30, 20, 50, 24, [40, 120, 220]);
    paintRect(implementation, 55, 65, 35, 35, [20, 20, 20]);

    const result = compareUiScreens(reference, implementation, {
      blockSize: 20,
      colorThreshold: 25,
      edgeThreshold: 0.07,
      maxIssues: 25
    });

    expect(result.summary.totalIssues).toBeGreaterThan(0);
    expect(result.summary.overallScore).toBeLessThan(100);
    expect(result.issues.some((issue) => issue.type === "color" || issue.type === "component-state")).toBe(true);
  });
});
