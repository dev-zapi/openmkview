#!/usr/bin/env node
/**
 * Differential check: the Python Anchor helper documented in
 * references/api.md is a fallback that follows the CLI's earlier, simpler
 * block model.
 *
 * The helper is extracted from api.md at run time, so the docs are the source
 * under test. Each case runs both builders and compares the JSON with object
 * key order ignored.
 *
 * Guarantees: every case outside KNOWN_DIFFERENCES produces exactly the CLI's
 * Anchor. KNOWN_DIFFERENCES is the explicit list of the helper's documented
 * limits (api.md, "Anchor construction"); those cases are reported separately
 * and do not fail the run. Any other mismatch exits non-zero.
 *
 * Usage: differential-anchor-check.mjs --out results.json
 * Exit 0 when no unexpected mismatch remains, 1 otherwise.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { buildAnchorFromMarkdown } from '../../scripts/omk.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(SCRIPT_DIR, '..', '..');
const API_MD = path.join(SKILL_DIR, 'references', 'api.md');
const FIXTURE = path.join(SKILL_DIR, 'evals', 'fixture');

const EDGE_MARKDOWN = `# Guide

The quick brown fox jumps over the lazy dog.

## Setup

\`\`\`bash
npm install openmkview
npm run dev
\`\`\`

# Wrapped prose

The quick brown
fox jumps over
the lazy dog.

## Quote

> quote first line
> quote second line

## Escaped table

| Left | Right |
|---|---|
| x \\| y | z |

## Table

| A | B |
|---|---|
| C | D |

## Lists

- item first line
  continuation line
- second item

## Deep list

- deep item first line
      deeper continuation line
- second item

Setext first line
continued
===

## Images

Text before ![alt text](pic.png) text after.
`;

/* The helper's documented limits (api.md, "Anchor construction"): deeper list
 * continuations and whole-file anchors on a document with one. They are
 * expected to differ and are reported apart from real regressions. */
const KNOWN_DIFFERENCES = new Set([
  'edge.md [deeper continuation]',
  'edge.md [whole file]',
]);

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`);
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`Option ${token} requires a value`);
    options[token.slice(2)] = value;
    index += 1;
  }
  return options;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])])
    );
  }
  return value;
}

function sameJson(left, right) {
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

function extractHelper(markdown) {
  const blocks = [...markdown.matchAll(/```python\n([\s\S]*?)```/g)];
  if (blocks.length !== 1) {
    throw new Error(`expected exactly one python block in api.md, found ${blocks.length}`);
  }
  return blocks[0][1];
}

function pythonAnchor(helperPath, markdownPath, quote) {
  const args = [helperPath, markdownPath];
  if (quote !== undefined) args.push(quote);
  const output = execFileSync('python3', args, { encoding: 'utf8' });
  return JSON.parse(output);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.out) throw new Error('usage: differential-anchor-check.mjs --out results.json');

  const scratch = fs.mkdtempSync(path.join(os.homedir(), '.cache', 'omk-diff-'));
  const helperPath = path.join(scratch, 'anchor.py');
  fs.writeFileSync(helperPath, extractHelper(fs.readFileSync(API_MD, 'utf8')));
  const edgePath = path.join(scratch, 'edge.md');
  fs.writeFileSync(edgePath, EDGE_MARKDOWN);

  const files = [
    ['README.md', path.join(FIXTURE, 'README.md')],
    ['guide.md', path.join(FIXTURE, 'guide.md')],
    ['notes.md', path.join(FIXTURE, 'notes.md')],
    ['edge.md', edgePath],
  ];
  const cases = [
    ['README.md', 'fox jumps'],
    ['README.md', 'npm run dev'],
    ['README.md', 'omk list'],
    ['README.md', 'OpenMKView Fixture'],
    ['README.md', undefined],
    ['guide.md', 'never inside it'],
    ['guide.md', undefined],
    ['notes.md', 'First bullet'],
    ['notes.md', 'spanning two lines'],
    ['notes.md', undefined],
    ['edge.md', 'brownfox'],
    ['edge.md', 'linequote'],
    ['edge.md', 'linecontinuation'],
    ['edge.md', 'deeper continuation'],
    ['edge.md', 'first linecontinued'],
    ['edge.md', 'C D'],
    ['edge.md', 'before text after'],
    ['edge.md', 'x | y'],
    ['edge.md', 'y z'],
    ['edge.md', undefined],
  ];
  const byName = new Map(files);

  const results = [];
  const mismatches = [];
  const knownDifferences = [];
  for (const [file, quote] of cases) {
    const markdownPath = byName.get(file);
    const markdown = fs.readFileSync(markdownPath, 'utf8');
    const name = `${file} [${quote === undefined ? 'whole file' : quote}]`;
    let match = true;
    let detail = '';
    try {
      const cli = buildAnchorFromMarkdown(markdown, quote);
      const python = pythonAnchor(helperPath, markdownPath, quote);
      match = sameJson(cli, python);
      if (!match) detail = 'anchor JSON differs';
    } catch (error) {
      match = false;
      detail = error.message;
    }
    results.push({ name, match, detail });
    if (!match) {
      if (KNOWN_DIFFERENCES.has(name)) knownDifferences.push({ name, detail });
      else mismatches.push({ name, detail });
    }
  }

  fs.rmSync(scratch, { recursive: true, force: true });

  const compared = results.filter((entry) => !KNOWN_DIFFERENCES.has(entry.name));
  const passed = compared.filter((entry) => entry.match).length;
  const report = {
    helper: 'references/api.md python block',
    total: results.length,
    compared: compared.length,
    passed,
    knownDifferences,
    mismatches,
    cases: results,
  };
  fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
  fs.writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`);
  if (knownDifferences.length > 0) {
    process.stdout.write(
      `${passed}/${compared.length} compared cases match; ${knownDifferences.length} known differences, documented in references/api.md\n`
    );
  } else {
    process.stdout.write(`${passed}/${compared.length} compared cases match\n`);
  }
  process.exitCode = mismatches.length === 0 ? 0 : 1;
}

try {
  main();
} catch (error) {
  process.stderr.write(`${JSON.stringify({ error: error.message })}\n`);
  process.exitCode = 2;
}
