const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('Linux release retention, recovery protection, assets and lock', {
  skip: process.platform !== 'linux',
}, () => {
  const result = spawnSync('python3', [path.join(__dirname, 'retention-test.py')], {
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
