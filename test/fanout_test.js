/**
 * Unit tests for services/fanoutService.js (cross-node instant SSE push):
 *   1. returns null (schedules nothing) when BACKEND_NODES is unset
 *   2. returns null without a shared secret
 *   3. POSTs the serialized message + participant ids to every node with the
 *      shared secret header, and swallows unreachable-node failures
 *   4. serializes mongoose documents through toJSON()
 *   5. skips oversized payloads (multi-MB base64 media) so they fall back to
 *      the 300ms DB poll instead of being replicated to every node
 */
const assert = require('assert');
const http = require('http');

const fanout = require('../services/fanoutService');

async function startRecorder() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, requests, base: `http://127.0.0.1:${port}` };
}

async function run() {
  // 1. No nodes configured -> nothing scheduled, no fetch.
  delete process.env.BACKEND_NODES;
  assert.strictEqual(fanout.fanoutNewMessage({ _id: 'm1' }, ['u1', 'u2']), null);
  console.log('PASS  fanout returns null when BACKEND_NODES is unset');

  const { server, requests, base } = await startRecorder();
  // Dead port: connection refused, must be swallowed.
  const deadBase = 'http://127.0.0.1:1';
  process.env.BACKEND_NODES = `${base}, ${deadBase}`;
  process.env.JWT_SECRET = 'test-shared-secret';
  delete process.env.FANOUT_SECRET;

  // 2. Missing shared secret -> refuse to relay.
  delete process.env.JWT_SECRET;
  assert.strictEqual(fanout.fanoutNewMessage({ _id: 'm1' }, ['u1', 'u2']), null);
  console.log('PASS  fanout refuses to relay without a shared secret');

  process.env.JWT_SECRET = 'test-shared-secret';

  // 3. Happy path: correct method, path, secret header and payload; the
  //    unreachable node never breaks the promise.
  const task = fanout.fanoutNewMessage(
    { _id: 'm1', chatId: 'c1', senderId: 'u1', text: 'hello' },
    ['u1', 'u2']
  );
  assert.ok(task, 'expected a fanout task when nodes are configured');
  await task;

  assert.strictEqual(requests.length, 1, 'only the reachable node records a request');
  const rec = requests[0];
  assert.strictEqual(rec.method, 'POST');
  assert.strictEqual(rec.url, '/api/internal/fanout-message');
  assert.strictEqual(rec.headers['x-fanout-secret'], 'test-shared-secret');
  const payload = JSON.parse(rec.body);
  assert.strictEqual(payload.message.text, 'hello');
  assert.deepStrictEqual(payload.participantIds, ['u1', 'u2']);
  console.log('PASS  fanout POSTs serialized message to every other node (dead node swallowed)');

  // 4. Mongoose documents are serialized through toJSON().
  await fanout.fanoutNewMessage(
    { toJSON: () => ({ _id: 'm2', chatId: 'c1', senderId: 'u1', text: 'doc' }) },
    ['u1', 'u2']
  );
  assert.strictEqual(JSON.parse(requests[1].body).message.text, 'doc');
  console.log('PASS  fanout serializes mongoose documents via toJSON()');

  // 5. Oversized payload (base64 media) -> skipped, DB poll covers it.
  const before = requests.length;
  const huge = { _id: 'm3', chatId: 'c1', senderId: 'u1', imageUrl: 'data:image/png;base64,' + 'A'.repeat(600 * 1024) };
  assert.strictEqual(fanout.fanoutNewMessage(huge, ['u1', 'u2']), null);
  assert.strictEqual(requests.length, before);
  console.log('PASS  fanout skips oversized media payloads (DB poll safety net)');

  // Explicit FANOUT_SECRET overrides JWT_SECRET.
  process.env.FANOUT_SECRET = 'explicit-secret';
  await fanout.fanoutNewMessage({ _id: 'm4', chatId: 'c1', senderId: 'u1' }, ['u1', 'u2']);
  assert.strictEqual(requests[requests.length - 1].headers['x-fanout-secret'], 'explicit-secret');
  delete process.env.FANOUT_SECRET;
  console.log('PASS  FANOUT_SECRET overrides JWT_SECRET');

  server.close();
  delete process.env.BACKEND_NODES;
  console.log('\nAll fan-out tests passed!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});