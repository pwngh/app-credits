// @ts-check
// Prints the code size. Code is every tracked .js and .mjs file, tests included.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).trim().split('\n');
const code = files.filter((file) => /\.m?js$/.test(file));
/**
 * Counts the lines in a file's text. A last line without a newline still counts.
 * @param {string} text
 * @returns {number}
 */
const count = (text) => (text === '' ? 0 : text.replace(/\n$/, '').split('\n').length);
const lines = code.reduce((sum, file) => sum + count(readFileSync(file, 'utf8')), 0);

console.log(`${files.length} files, ${code.length} code files, ${lines} lines of code`);
