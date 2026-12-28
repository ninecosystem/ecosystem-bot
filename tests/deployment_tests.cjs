'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {deployment} = require('../tooling/deploy.cjs');

test('checked-in deployment is exactly derived from the sole maintained sources', () => {
  const root = process.env.ECOSYSTEM_TEST_SOURCE;
  for (const [file, contents] of deployment()) assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), contents, file);
});

test('twenty exports include five byte-identical Bot-owned GitHub resources', () => {
  const entries = deployment();
  assert.equal(entries.length, 20);
  assert.equal(new Set(entries.map(([file]) => file)).size, 20);
  const resources = path.resolve(__dirname, '../resources/github');
  const names = ['SECURITY.md.tpl', 'codeql.yml.tpl', 'html.yml.tpl', 'renovate.json', 'tests.yml.tpl'];
  // Deployed resources are the files here; thin/ holds the thin-client
  // template consumed only by tooling/thin.cjs.
  assert.deepEqual(fs.readdirSync(resources, {withFileTypes: true}).filter(entry => entry.isFile())
    .map(entry => entry.name).sort(), names);
  for (const name of names) {
    const target = name === 'renovate.json' ? 'assets/templates/.github/' + name
      : 'assets/templates/tracked/.github/' + (name === 'SECURITY.md.tpl' ? name : 'workflows/' + name);
    assert.deepEqual(Buffer.from(entries.find(([file]) => file === target)[1]), fs.readFileSync(path.join(resources, name)));
  }
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(resources, 'renovate.json'), 'utf8')));
});

test('all four existing composite actions have one maintained Bot source', () => {
  const expected = ['publish-ecosystem-report', 'run-ecosystem-stage', 'select-ecosystem-ci', 'setup-ecosystem'];
  const actions = path.resolve(__dirname, '../actions');
  const actual = fs.readdirSync(actions).filter(name => fs.existsSync(path.join(actions, name, 'action.yml.tpl'))).sort();
  assert.deepEqual(actual, expected);
  for (const name of expected) {
    const source = fs.readFileSync(path.join(actions, name, 'action.yml.tpl'), 'utf8');
    const deployed = path.join(process.env.ECOSYSTEM_TEST_SOURCE, 'assets/templates/bot/.github/actions', name, 'action.yml.tpl');
    assert.equal(fs.readFileSync(deployed, 'utf8').split('\n').slice(1).join('\n'), source);
    assert.equal(fs.existsSync(path.join(process.env.ECOSYSTEM_TEST_SOURCE, 'assets/templates/tracked/.github/actions', name, 'action.yml.tpl')), false);
  }
});

test('deployment is deterministic, preserves unrelated files and detects missing/modified assets', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ecosystem-bot-deployment-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const tool = path.resolve(__dirname, '../tooling/deploy.cjs');
  const run = mode => spawnSync(process.execPath, [tool, mode, root], {encoding: 'utf8'});
  fs.writeFileSync(path.join(root, 'unrelated'), 'retained');
  assert.notEqual(run('check').status, 0);
  assert.equal(run('write').status, 0);
  const before = deployment().map(([file]) => fs.readFileSync(path.join(root, file), 'utf8'));
  assert.equal(run('write').status, 0);
  assert.equal(run('check').status, 0);
  assert.deepEqual(deployment().map(([file]) => fs.readFileSync(path.join(root, file), 'utf8')), before);
  for (const [file, contents] of deployment()) {
    const changed = path.join(root, file);
    fs.appendFileSync(changed, '\n// drift\n');
    assert.notEqual(run('check').status, 0, file);
    fs.unlinkSync(changed);
    assert.notEqual(run('check').status, 0, file);
    fs.writeFileSync(changed, contents);
  }
  assert.equal(run('check').status, 0);
  assert.equal(fs.readFileSync(path.join(root, 'unrelated'), 'utf8'), 'retained');
});
