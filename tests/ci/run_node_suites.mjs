// Run the existing Node unit suites and fail on failures or empty discovery.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const runner = path.join(rootDir, 'poc-browser/tests/run.mjs');

const result = spawnSync(process.execPath, [runner], {
  cwd: rootDir,
  encoding: 'utf8',
  env: process.env
});

if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);

if (result.error) {
  console.error(`Failed to start Node test runner: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(`Node test runner exited with status ${result.status}`);
  process.exit(result.status ?? 1);
}

const output = `${result.stdout || ''}\n${result.stderr || ''}`;
const suites = [
  { name: 'AI integration suite', pattern: /Verification Complete: (\d+)\/(\d+) tests passed cleanly\./ },
  { name: 'Planner suite', pattern: /Planner Verification Complete: (\d+)\/(\d+) tests passed cleanly\./ }
];

let totalPassed = 0;
for (const suite of suites) {
  const match = suite.pattern.exec(output);
  if (!match) {
    console.error(`Missing summary for ${suite.name}; discovery may be empty.`);
    process.exit(1);
  }
  const passed = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isFinite(total) || total <= 0) {
    console.error(`${suite.name} ran no tests (${passed}/${total}).`);
    process.exit(1);
  }
  if (passed !== total) {
    console.error(`${suite.name} reported ${passed}/${total} passing tests.`);
    process.exit(1);
  }
  totalPassed += passed;
  console.log(`CI guard: ${suite.name} ran ${passed}/${total} tests.`);
}

if (totalPassed <= 0) {
  console.error('No Node unit tests were discovered across either suite.');
  process.exit(1);
}
console.log(`CI guard: ${totalPassed} Node unit tests passed across 2 suites.`);
