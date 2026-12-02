// Prints the code size and fails unless it is under the limit. Code is every tracked .js and .mjs file, tests included.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const LIMIT = 2_000;
const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).trim().split('\n');
const code = files.filter((file) => /\.m?js$/.test(file));
const count = (text) => (text === '' ? 0 : text.replace(/\n$/, '').split('\n').length);
const lines = code.reduce((sum, file) => sum + count(readFileSync(file, 'utf8')), 0);

console.log(`${files.length} files, ${code.length} code files, ${lines} lines of code (limit ${LIMIT})`);
if (lines >= LIMIT) {
  console.error(`At or over the limit by ${lines - LIMIT + 1} lines. Cut a feature instead of raising the limit.`);
  process.exit(1);
}
