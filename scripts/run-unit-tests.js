#!/usr/bin/env node
'use strict';

/**
 * Runs the backend unit tests that do not need a live MongoDB connection.
 * Integration tests that hit Mongo are run separately (see README / CI).
 */

const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TESTS = [
  'stealth_lifecycle_test.js',
  'instant_delivery_test.js',
  'sync_and_idempotency_test.js',
  'fanout_test.js',
  'chat_query_overlap_test.js',
  'realtime_presence_test.js',
  'edit_message_test.js',
  'reply_file_test.js',
  'gif_message_test.js',
  'gif_search_test.js',
  'push_targets_test.js',
];

const failed = [];
for (const name of TESTS) {
  const file = path.join(ROOT, 'test', name);
  process.stdout.write(`\n=== ${name} ===\n`);
  const result = spawnSync(process.execPath, [file], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'test' },
    timeout: 60000,
  });
  if (result.status !== 0) {
    failed.push(name);
  }
}

if (failed.length > 0) {
  console.error(`\nFailed unit tests: ${failed.join(', ')}`);
  process.exit(1);
}

console.log(`\nAll ${TESTS.length} unit test suites passed.`);
