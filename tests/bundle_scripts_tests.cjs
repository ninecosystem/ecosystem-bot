'use strict';
// Local behaviour of the reusable workflow's bundle scripts (no GitHub needed).
// Run: node --test ecosystem-bot/tests/bundle_scripts_tests.cjs
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {spawnSync} = require('node:child_process');

const scripts = path.resolve(__dirname, '../reusable/scripts');
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

function handoff({tamper = false, status = 'succeeded', install = null} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-prerelease-'));
  const attempt = path.join(root, '.ecosystem/prerelease/attempts/1-2-x');
  const files = [];
  for (const [rel, body, mode] of [['usr/bin/marx', '#!/bin/sh\n', 0o755], ['usr/bin/engels', '#!/bin/sh\n', 0o755],
    ['usr/share/ecosystem/templates/a.tpl', 'template\n', 0o644]]) {
    const file = path.join(attempt, 'prepared/payload', rel);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, body, {mode});
    files.push({artifact: 'marx:marx', role: 'data', source: path.relative(root, file), install_path: install && rel.endsWith('a.tpl') ? install : rel,
      size: body.length, sha256: sha(body)});
  }
  if (tamper) fs.appendFileSync(path.join(attempt, 'prepared/payload/usr/bin/engels'), 'x');
  fs.writeFileSync(path.join(attempt, 'prepared/input.json'), JSON.stringify({input_version: 1,
    project: {id: 'ecosystem'}, product: {artifact: 'marx:marx'}, distribution: {complete: true, files}}));
  fs.writeFileSync(path.join(attempt, 'summary.json'), JSON.stringify({status, exit_code: status === 'succeeded' ? 0 : 1}));
  return {root, summary: '.ecosystem/prerelease/attempts/1-2-x/summary.json', prefix: path.join(root, 'prefix')};
}

function materialize(h) {
  return spawnSync('python3', ['-I', path.join(scripts, 'prefix_from_prerelease.py'), h.root, h.summary, h.prefix], {encoding: 'utf8'});
}

test('prefix maps the usr/ payload onto the prefix with modes', () => {
  const h = handoff();
  const r = materialize(h);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(fs.statSync(path.join(h.prefix, 'bin/marx')).mode & 0o100);
  assert.equal(fs.readFileSync(path.join(h.prefix, 'share/ecosystem/templates/a.tpl'), 'utf8'), 'template\n');
});

test('changed payload, failed attempt or escaping install path are rejected', () => {
  for (const [options, message] of [[{tamper: true}, /digest changed/], [{status: 'failed'}, /did not succeed/],
    [{install: 'usr/../../etc/x'}, /outside usr/], [{install: 'opt/x'}, /outside usr/]]) {
    const r = materialize(handoff(options));
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, message);
  }
});

test('describe then verify round-trips; a foreign revision is rejected', {skip: process.platform !== 'linux' && 'needs ldd and llvm-config-23'}, () => {
  const h = handoff();
  assert.equal(materialize(h).status, 0);
  const out = path.join(h.root, 'out');
  const output = path.join(h.root, 'gh-output');
  const env = {...process.env, TOOL_SHA: 'a'.repeat(40), TOOL_REPOSITORY: 'o/tool', GITHUB_REPOSITORY: 'o/r', WORKFLOW_REF: 'w', WORKFLOW_SHA: 'b'.repeat(40),
    JOB_WORKFLOW_SHA: 'c'.repeat(40), GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1', GITHUB_OUTPUT: output};
  const d = spawnSync('python3', ['-I', path.join(scripts, 'bundle_describe.py'), h.prefix, out], {encoding: 'utf8', env});
  assert.equal(d.status, 0, d.stderr);
  const outputs = Object.fromEntries(fs.readFileSync(output, 'utf8').trim().split('\n').map((l) => l.split('=')));
  const venv = {...env, EXPECTED_BUNDLE_SHA: outputs['bundle-sha256'], EXPECTED_DESCRIPTOR_SHA: outputs['descriptor-sha256']};
  const bad = spawnSync('python3', ['-I', path.join(scripts, 'bundle_verify.py'), out, path.join(h.root, 'x'), 'd'.repeat(40)], {encoding: 'utf8', env: venv});
  assert.match(bad.stdout, /tool_sha/);
});
