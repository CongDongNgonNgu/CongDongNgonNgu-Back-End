const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('transport holds the deployment lock throughout archive upload and activation', {
  skip: process.platform !== 'linux',
}, () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'cdnn-transport-'));
  try {
    const base = path.join(fixture, 'app');
    const source = path.join(fixture, 'source');
    const bin = path.join(fixture, 'bin');
    fs.mkdirSync(base);
    fs.mkdirSync(source);
    fs.mkdirSync(bin);
    const run = (program, args, options = {}) => {
      const result = spawnSync(program, args, {
        cwd: source, encoding: 'utf8', timeout: 15000, ...options,
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      return result.stdout.trim();
    };
    fs.mkdirSync(path.join(source, 'scripts', 'deploy'), { recursive: true });
    fs.writeFileSync(path.join(source, 'scripts', 'deploy', 'release.sh'), [
      'set -euo pipefail',
      'flock -n 9',
      'if flock -n "$TEST_BASE/.deploy.lock" true; then exit 42; fi',
      'test "$(cat .source-sha)" = "$1"',
      'test -f .retention-staging',
      'echo transported > "$TEST_BASE/result"',
    ].join('\n'));
    run('git', ['init', '-q']);
    run('git', ['add', '.']);
    run('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
      '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture']);
    const sha = run('git', ['rev-parse', 'HEAD']);
    for (const [name, body] of Object.entries({
      id: 'echo cdnn-deploy',
      'ssh-keygen': 'exit 0',
      ssh: 'for last in "$@"; do :; done; exec bash -c "$last"',
    })) {
      fs.writeFileSync(path.join(bin, name), '#!/bin/bash\n' + body + '\n', { mode: 0o755 });
    }
    const scriptPath = path.join(fixture, 'transport.sh');
    fs.writeFileSync(scriptPath, fs.readFileSync(path.join(__dirname, 'transport.sh'), 'utf8')
      .replace(/\/var\/www\/congdongngonngu\/(backend|frontend)/g, base));
    run('bash', [scriptPath], {
      env: {
        ...process.env, PATH: bin + ':' + process.env.PATH,
        APPROVED_SHA: sha, GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1',
        CDNN_SSH_USER: 'cdnn-deploy', CDNN_SSH_HOST: '103.173.226.189',
        CDNN_SSH_PRIVATE_KEY: 'fixture key', CDNN_KNOWN_HOSTS: 'fixture hosts',
        TEST_BASE: base,
      },
    });
    assert.equal(fs.readFileSync(path.join(base, 'result'), 'utf8').trim(), 'transported');
    assert.equal(fs.existsSync(path.join(base, '.releases', sha + '-1-1', 'source.tar')), false);
    run('flock', ['-n', path.join(base, '.deploy.lock'), 'true']);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
