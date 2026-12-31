import { writeFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import { formatTable, runAll } from './bench';

// Only run via `npm run perf` (vitest.perf.config.ts). Set PERF_OUT=<file> to save the markdown table.
describe('perf benchmark', () => {
  it('prints median/p95 and work counts', () => {
    const table = formatTable(runAll());
    console.log(`\n${table}\n`);
    if (process.env.PERF_OUT) writeFileSync(process.env.PERF_OUT, `${table}\n`);
  }, 600_000);
});
