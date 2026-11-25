export function runnerTimeout(localMs: number, ciMs: number): number {
  // Physics and terrain tests do deterministic work at different wall-clock speeds on shared runners.
  return process.env.CI === 'true' ? ciMs : localMs;
}
