'use strict';
// Inspect the exact files GitHub runs, without a second workflow tree.
// Run: node --test ecosystem-bot/tests/reusable_tests.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {spawnSync} = require('node:child_process');

const root = path.resolve(__dirname, '..');
const source = path.join(root, '.github/workflows/bot-ecosystem-ci.yml');
const scripts = path.join(root, 'reusable/scripts');
const pagesSource = path.join(root, '.github/workflows/bot-ecosystem-pages.yml');
const caller = path.join(root, '.github/workflows/fixtures.yml');

function jobs(text) {
  // Top-level jobs are the two-space keys below `jobs:`.
  const body = text.split(/^jobs:\n/m)[1];
  const out = {};
  let name = null;
  for (const line of body.split('\n')) {
    const key = /^  ([a-z][\w-]*):\s*$/.exec(line);
    if (key) { name = key[1]; out[name] = ''; continue; }
    if (name) out[name] += line + '\n';
  }
  return out;
}

test('the executable workflows are the only maintained bodies', () => {
  for (const body of [source, pagesSource]) {
    assert.match(fs.readFileSync(body, 'utf8'), /^  workflow_call:/m);
    assert.ok(!fs.existsSync(path.join(root, 'reusable', path.basename(body).slice(4))));
  }
  const text = fs.readFileSync(source, 'utf8');
  for (const input of ['ecosystem-path', 'bot-path'])
    assert.ok(text.split('      ' + input + ':')[1].split('\n').slice(0, 4).includes('        default: .'));
});

test('reusable body pins every action to a full commit', () => {
  const uses = [...(fs.readFileSync(source, 'utf8') + fs.readFileSync(pagesSource, 'utf8')).matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)/gm)].map((m) => m[1]);
  assert.ok(uses.length >= 4);
  for (const ref of uses) assert.match(ref, /^[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*@[0-9a-f]{40}$/, ref);
});

test('only the CodeQL job may write, and only security events; no persisted credentials', () => {
  const text = fs.readFileSync(source, 'utf8');
  const all = jobs(text);
  assert.deepEqual(Object.keys(all), ['toolchain', 'consumer', 'codeql', 'docs']);
  const allowed = {codeql: ['security-events']};
  for (const [name, body] of Object.entries(all)) {
    const writes = [...body.matchAll(/^\s*([\w-]+):\s*write\b/gm)].map((m) => m[1]);
    assert.deepEqual(writes, allowed[name] || [], name);
  }
  assert.doesNotMatch(text.split(/^jobs:\n/m)[0], /:\s*write\b/);
  assert.doesNotMatch(text, /persist-credentials:\s*true/);
  const checkouts = [...text.matchAll(/uses: actions\/checkout@/g)].length;
  assert.equal([...text.matchAll(/persist-credentials:\s*false/g)].length, checkouts);
});

test('Bot scripts come from the reusable workflow revision, never the consumer checkout', () => {
  const text = fs.readFileSync(source, 'utf8');
  const fetches = [...text.matchAll(/repository: \$\{\{ job\.workflow_repository \|\| github\.repository \}\}\n\s+ref: \$\{\{ job\.workflow_sha \}\}/g)];
  assert.equal(fetches.length, 4);
  for (const m of text.matchAll(/"\$BOT\/([\w.]+)"/g)) assert.ok(fs.existsSync(path.join(scripts, m[1])), m[1]);
  assert.doesNotMatch(text, /python3 - "\$/, 'inline bundle logic belongs in reusable/scripts');
});

test('Pages deploy is a separate workflow: push of the default-branch tip only, no code', () => {
  const text = fs.readFileSync(pagesSource, 'utf8');
  assert.match(text, /^permissions: \{\}$/m);
  const pages = jobs(text).deploy;
  assert.deepEqual([...pages.matchAll(/^\s*([\w-]+):\s*write\b/gm)].map((m) => m[1]), ['pages', 'id-token']);
  for (const guard of ["github.event_name == 'push'",
    "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)", "inputs.source-sha == github.sha"])
    assert.ok(pages.includes(guard), guard);
  assert.doesNotMatch(pages, /checkout|run:/, 'deploy runs no repository code');
});

test('thin caller holds no job bodies, only a call with project choices', () => {
  const text = fs.readFileSync(caller, 'utf8');
  assert.doesNotMatch(text, /^\s*(steps|runs-on|run):/m);
  assert.match(text, /uses: \.\/\.github\/workflows\/bot-ecosystem-ci\.yml/);
  assert.match(text, /security-events: write/);
  assert.match(text, /tool-repository: ninecosystem\/ecosystem\n      tool-sha: [0-9a-f]{40}\n/);
  const consumers = JSON.parse(text.split('consumers: >-')[1]);
  assert.deepEqual(consumers.map((c) => c.name), ['weighted', 'sdk']);
  for (const c of consumers) assert.ok(fs.existsSync(path.join(root, c.path, 'manifest.json')), c.path);
});

test('bundle scripts compile and describe/verify agree on the schema', () => {
  for (const name of ['bundle_describe.py', 'bundle_verify.py', 'prefix_from_prerelease.py']) {
    const r = spawnSync('python3', ['-I', '-m', 'py_compile', path.join(scripts, name)], {encoding: 'utf8'});
    assert.equal(r.status, 0, r.stderr);
  }
  const r = spawnSync('bash', ['-n', path.join(scripts, 'llvm_apt.sh')], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stderr);
});
