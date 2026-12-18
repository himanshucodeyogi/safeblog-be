/**
 * Unit test for services/pushTargets.js.
 *
 * Verifies Telegram-style multi-device push routing:
 *   - every DeviceSession row of an account contributes its own token
 *   - tokens are deduped per account
 *   - the legacy User.fcmToken keeps working as a fallback
 *   - revoked rows are excluded by the query
 */
const assert = require('assert');

const modelsPath = require.resolve('../models');
const rows = [
  { userId: 'user-a', fcmToken: 'tok-a-phone' },
  { userId: 'user-a', fcmToken: 'tok-a-tablet' },
  { userId: 'user-b', fcmToken: 'tok-b-phone' },
];
let lastQuery = null;

require.cache[modelsPath] = {
  id: modelsPath,
  filename: modelsPath,
  loaded: true,
  exports: {
    DeviceSession: {
      find: (query) => {
        lastQuery = query;
        return {
          select: () => ({
            lean: async () => rows,
          }),
        };
      },
    },
  },
};

const { tokensByUser, tokensForUser } = require('../services/pushTargets');

async function main() {
  const map = await tokensByUser(
    ['user-a', 'user-b', 'user-a'],
    [
      { _id: 'user-a', fcmToken: 'tok-a-phone' }, // duplicate, must dedupe
      { _id: 'user-c', fcmToken: 'legacy-c' },
    ]
  );

  assert.deepStrictEqual(map.get('user-a'), ['tok-a-phone', 'tok-a-tablet']);
  assert.deepStrictEqual(map.get('user-b'), ['tok-b-phone']);
  assert.deepStrictEqual(map.get('user-c'), ['legacy-c'], 'legacy token must be used');
  assert.strictEqual(lastQuery.revokedAt, null, 'revoked devices must be excluded');
  assert.deepStrictEqual(
    lastQuery.userId.$in,
    ['user-a', 'user-b'],
    'only requested accounts are queried'
  );
  console.log('PASS  push targets fan out to every device and dedupe tokens');

  const one = await tokensForUser('user-b', { _id: 'user-b', fcmToken: 'tok-b-phone' });
  assert.deepStrictEqual(one, ['tok-b-phone']);
  const missing = await tokensForUser('', null);
  assert.deepStrictEqual(missing, []);
  console.log('PASS  single-account token lookup');

  console.log('\nAll push target tests passed!');
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});