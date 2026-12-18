#!/usr/bin/env node
'use strict';

/**
 * Dependency-free syntax check for every backend JavaScript file.
 * Runs `node --check` on each file and exits non-zero if any fails.
 * Used by `npm run lint` (and CI) so we do not need ESLint installed.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TARGET_DIRS = [
  'api',
  'config',
  'controllers',
  'middleware',
  'models',
  'routes',
  'services',
  'scripts',
  'test',
];
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.astro',
  '.wrangler',
  'console',
  'mobile',
]);

function collect(dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collect(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
}

const files = [];
for (const rel of TARGET_DIRS) {
  collect(path.join(ROOT, rel), files);
}

let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    failed += 1;
    console.error(`FAIL ${path.relative(ROOT, file)}`);
    if (result.stderr) console.error(result.stderr.trim());
  }
}

if (failed > 0) {
  console.error(`\nSyntax check failed for ${failed} file(s).`);
  process.exit(1);
}

console.log(`Syntax check OK (${files.length} files).`);
