import { expect } from 'vitest';

export function checkLocalSolveTarget(label: string, medianMs: number): void {
  if (process.env.CI === 'true') {
    console.info(`${label} median warm solve: ${medianMs.toFixed(2)} ms`);
  } else {
    expect(medianMs, `${label} median warm solve time in ms`).toBeLessThan(15);
  }
}
