#!/usr/bin/env node
/**
 * Standalone corpus validator (no Vite): schema, ASCII, tilde ban, line/code
 * length bounds, composition counts, and a buildQueue-equivalent cell count
 * (mirrors src/game/queue.ts: indent collapses to one Tab cell per level,
 * space runs collapse to one cell, Enter cells between lines).
 *
 * Usage: node scripts/validate-corpus.mjs  (exits nonzero on any violation)
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SNIPPET_DIR = join(dirname(fileURLToPath(import.meta.url)), '../src/data/snippets');
const LANGS = new Set(['python', 'javascript', 'java', 'cpp']);
const MIN_CELLS = 60;

function countCells(rawCode) {
  const lines = rawCode
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''));
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (lines.length === 0) return 0;

  let minSpaces = Infinity;
  let unitLen = 4;
  for (const line of lines) {
    const leading = line.match(/^[ \t]*/)[0];
    if (leading.includes('\t')) {
      unitLen = 1;
      minSpaces = Infinity;
      break;
    }
    if (leading.length > 0 && line.length > leading.length) {
      minSpaces = Math.min(minSpaces, leading.length);
    }
  }
  if (minSpaces !== Infinity) unitLen = minSpaces;

  let cells = 0;
  for (let li = 0; li < lines.length; li++) {
    const content = lines[li];
    const leading = content.match(/^[ \t]*/)[0];
    if (leading.length > 0) cells += Math.max(1, Math.floor(leading.length / unitLen));
    let i = leading.length;
    while (i < content.length) {
      if (content[i] === ' ') {
        while (i < content.length && content[i] === ' ') i++;
      } else {
        i++;
      }
      cells++;
    }
    if (li < lines.length - 1) cells++; // Enter
  }
  return cells;
}

function validateSnippet(name, raw) {
  const errs = [];
  let s;
  try {
    s = JSON.parse(raw);
  } catch (e) {
    return [`${name}: invalid JSON (${e.message})`];
  }
  const need = ['id', 'lang', 'topics', 'difficulty', 'title', 'code'];
  for (const k of need) if (!(k in s)) errs.push(`${name}: missing field '${k}'`);
  const extra = Object.keys(s).filter((k) => !need.includes(k));
  if (extra.length) errs.push(`${name}: unexpected fields ${extra.join(',')}`);
  if (errs.length) return errs;

  if (typeof s.id !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)+$/.test(s.id))
    errs.push(`${name}: id must be kebab-case, got '${s.id}'`);
  if (s.id !== name.replace(/\.json$/, ''))
    errs.push(`${name}: id '${s.id}' does not match filename`);
  if (!LANGS.has(s.lang)) errs.push(`${name}: unknown lang '${s.lang}'`);
  if (!Array.isArray(s.topics) || s.topics.length === 0 || !s.topics.every((t) => typeof t === 'string'))
    errs.push(`${name}: topics must be a non-empty string array`);
  if (!Number.isInteger(s.difficulty) || s.difficulty < 1 || s.difficulty > 5)
    errs.push(`${name}: difficulty must be an integer 1-5`);
  if (typeof s.title !== 'string' || s.title.length === 0) errs.push(`${name}: empty title`);
  if (typeof s.code !== 'string') return [...errs, `${name}: code must be a string`];

  const code = s.code;
  for (let i = 0; i < code.length; i++) {
    const c = code.charCodeAt(i);
    if (c !== 0x09 && c !== 0x0a && (c < 0x20 || c > 0x7e)) {
      errs.push(`${name}: non-ASCII/control byte 0x${c.toString(16)} at index ${i}`);
      break;
    }
  }
  if (code.includes('~')) errs.push(`${name}: contains forbidden '~'`);
  if (code.includes('\r')) errs.push(`${name}: CR line ending (LF only)`);
  const lines = code.split('\n');
  lines.forEach((l, i) => {
    if (l.length > 80) errs.push(`${name}: line ${i + 1} is ${l.length} chars (max 80)`);
  });
  if (code.length < 120) errs.push(`${name}: code is ${code.length} chars (min 120)`);
  if (code.length > 600) errs.push(`${name}: code is ${code.length} chars (max 600)`);
  const cells = countCells(code);
  if (cells < MIN_CELLS) errs.push(`${name}: only ${cells} queue cells (min ${MIN_CELLS})`);
  return errs;
}

const files = readdirSync(SNIPPET_DIR).filter((f) => f.endsWith('.json')).sort();
const all = [];
const errors = [];
for (const f of files) {
  const raw = readFileSync(join(SNIPPET_DIR, f), 'utf8');
  const errs = validateSnippet(f, raw);
  errors.push(...errs);
  if (errs.length === 0) all.push(JSON.parse(raw));
}

const ids = new Set();
for (const s of all) {
  if (ids.has(s.id)) errors.push(`duplicate id '${s.id}'`);
  ids.add(s.id);
}

const easyPy = all.filter((s) => s.lang === 'python' && s.difficulty >= 1 && s.difficulty <= 2);
const medJsJava = all.filter(
  (s) => (s.lang === 'javascript' || s.lang === 'java') && s.difficulty >= 2 && s.difficulty <= 4,
);
const hardCpp = all.filter((s) => s.lang === 'cpp' && s.difficulty >= 3 && s.difficulty <= 5);
const pyAll = all.filter((s) => s.lang === 'python').length;
const jsJavaAll = all.filter((s) => s.lang === 'javascript' || s.lang === 'java').length;
const cppAll = all.filter((s) => s.lang === 'cpp').length;

if (files.length !== 30) errors.push(`expected 30 snippet files, found ${files.length}`);
if (easyPy.length !== 10 || pyAll !== 10)
  errors.push(`expected 10 easy python (diff 1-2), found ${easyPy.length} of ${pyAll} python`);
if (medJsJava.length !== 10 || jsJavaAll !== 10)
  errors.push(`expected 10 medium js/java (diff 2-4), found ${medJsJava.length} of ${jsJavaAll}`);
if (hardCpp.length !== 10 || cppAll !== 10)
  errors.push(`expected 10 hard cpp (diff 3-5), found ${hardCpp.length} of ${cppAll} cpp`);

if (errors.length > 0) {
  console.error(`corpus INVALID (${errors.length} error${errors.length === 1 ? '' : 's'}):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(
  `corpus OK: ${files.length} snippets (py ${pyAll}, js/java ${jsJavaAll}, cpp ${cppAll}), all cells >= ${MIN_CELLS}`,
);
