'use strict';
// Thin entrypoint installer: single allowlisted writer, pinned reference,
// public native identity only, authored-file preservation, idempotence.
// Run: node --test ecosystem-bot/tests/thin_tests.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {header, integrate} = require('../tooling/thin.cjs');

const ref = 'ninecosystem/ecosystem-bot/.github/workflows/bot-ecosystem-ci.yml@' + 'a'.repeat(40);

function workspace(vars) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'thin-'));
  const project = path.join(root, 'nested/project');
  fs.mkdirSync(project, {recursive: true});
  fs.writeFileSync(path.join(project, 'manifest.json'), '{}\n');
  if (vars) fs.writeFileSync(path.join(project, 'ecosystem.github.vars.json'), JSON.stringify(vars));
  // Stub for the public `engels report matrix --json` identity contract.
  const engels = path.join(root, 'engels');
  fs.writeFileSync(engels, '#!/bin/sh\n[ "$1 $2 $3" = "report matrix --json" ] || exit 9\n'
    + 'printf \'{"project":"demo_project","facade_entry":"app:app","artifacts":[]}\'\n');
  fs.chmodSync(engels, 0o755);
  return {root, project, engels};
}

test('only an explicit coverage flag requests native coverage', () => {
  for (const setting of [true, false, undefined]) {
    const {project, engels} = workspace({thin_coverage: setting});
    const {contents} = integrate('render', project, engels, {workflow: ref});
    assert.equal(contents.includes('      coverage: true\n'), setting === true);
  }
  const {project, engels} = workspace({thin_coverage: 'false'});
  assert.throws(() => integrate('render', project, engels, {workflow: ref}), /thin_coverage/);
});

test('standalone project gets one pinned caller with project identity', () => {
  const {project, engels} = workspace({thin_apt_packages: 'libgtest-dev'});
  const result = integrate('install', project, engels, {workflow: ref});
  assert.equal(result.status, 'installed');
  assert.equal(result.target, path.join(fs.realpathSync(project), '.github/workflows/ecosystem.yml'));
  const text = fs.readFileSync(result.target, 'utf8');
  assert.ok(text.startsWith(header));
  assert.ok(text.includes("branches: [main, master]"));
  assert.match(text, new RegExp('uses: ' + ref.replace(/[.@/]/g, '\\$&')));
  assert.match(text, /source-sha: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
  assert.doesNotMatch(text, /^\s*(steps|runs-on|run):/m);
  // Only CodeQL result upload may write; the reusable body scopes it to that job.
  assert.deepEqual([...text.matchAll(/^\s*([\w-]+):\s*write\b/gm)].map((m) => m[1]), ["security-events"]);
  assert.doesNotMatch(text, /paths:/);
  assert.match(text, /cancel-in-progress: \$\{\{ github\.event_name == .pull_request. \}\}/);
  const consumers = JSON.parse(text.split('consumers: >-')[1]);
  assert.deepEqual(consumers, [{name: 'demo-project', path: '.', apt: 'libgtest-dev', red_probe: ''}]);
  assert.deepEqual(fs.readdirSync(path.join(project, '.github/workflows')), ['ecosystem.yml']);
});

test('repeat install is a byte-identical no-op and check reports current', () => {
  const {project, engels} = workspace();
  const first = integrate('install', project, engels, {workflow: ref});
  const before = fs.statSync(first.target);
  assert.equal(integrate('install', project, engels, {workflow: ref}).status, 'current');
  assert.equal(integrate('check', project, engels, {workflow: ref}).status, 'current');
  assert.equal(fs.statSync(first.target).mtimeMs, before.mtimeMs);
  const other = ref.replace(/a{40}$/, 'b'.repeat(40));
  assert.equal(integrate('check', project, engels, {workflow: other}).status, 'different');
  assert.equal(integrate('install', project, engels, {workflow: other}).status, 'updated');
});

test('authored workflow at the target path is never overwritten', () => {
  const {project, engels} = workspace();
  const target = path.join(project, '.github/workflows/ecosystem.yml');
  fs.mkdirSync(path.dirname(target), {recursive: true});
  fs.writeFileSync(target, 'name: authored\n');
  assert.equal(integrate('install', project, engels, {workflow: ref}).status, 'conflict');
  assert.equal(fs.readFileSync(target, 'utf8'), 'name: authored\n');
});

test('unpinned or local references are rejected', () => {
  const {project, engels} = workspace();
  for (const workflow of ['./.github/workflows/bot-ecosystem-ci.yml',
    'ninecosystem/ecosystem-bot/.github/workflows/bot-ecosystem-ci.yml@main', 'ninecosystem/ecosystem-bot@' + 'a'.repeat(40)])
    assert.throws(() => integrate('install', project, engels, {workflow}), /--workflow must be/);
});

test('workspace pilot: nested project, root output, dispatch events and probes', () => {
  const {root, project, engels} = workspace({thin_red_probe: "sed -i 's/1/2/' x.cpp"});
  const result = integrate('install', project, engels,
    {workflow: ref, repositoryRoot: root, output: 'pilot.yml', events: 'dispatch'});
  assert.equal(result.target, path.join(fs.realpathSync(root), '.github/workflows/pilot.yml'));
  const text = fs.readFileSync(result.target, 'utf8');
  assert.match(text, /workflow_dispatch:\n {4}inputs:/);
  assert.doesNotMatch(text, /^ {2}(push|pull_request):/m);
  assert.match(text, /failure-probe: \$\{\{ inputs\.failure_probe \}\}/);
  const [consumer] = JSON.parse(text.split('consumers: >-')[1]);
  assert.equal(consumer.path, 'nested/project');
  assert.equal(consumer.red_probe, "sed -i 's/1/2/' x.cpp");
});

test('nested project with standard events filters on its own tree and entrypoint', () => {
  const {root, project, engels} = workspace();
  const result = integrate('install', project, engels, {workflow: ref, repositoryRoot: root});
  const text = fs.readFileSync(result.target, 'utf8');
  const filter = "    paths:\n      - 'nested/project/**'\n      - '.github/workflows/ecosystem.yml'";
  assert.equal(text.split(filter).length, 3, text);
  assert.match(text, /schedule:\n {4}- cron:/);
});

test('failing native identity aborts before writing', () => {
  const {project} = workspace();
  assert.throws(() => integrate('install', project, '/bin/false', {workflow: ref}), /identity unavailable/);
  assert.equal(fs.existsSync(path.join(project, '.github')), false);
});

function legacyWorkspace(vars) {
  const w = workspace(vars);
  w.project = fs.realpathSync(w.project);
  fs.writeFileSync(w.engels, '#!/bin/sh\n[ "$1 $2 $3" = "report matrix --json" ] || exit 9\n'
    + 'printf \'{"project":"demo_project","facade_entry":"app:app","artifacts":[{"ref":"app:app","kind":"exe"}]}\'\n');
  const legacy = require('../tooling/project.cjs').integrate('install', w.project, w.engels);
  assert.equal(legacy.status, 'installed');
  return w;
}

test('migrate retires unmodified legacy Checks/CodeQL and keeps legacy Pages by default', () => {
  const {project, engels} = legacyWorkspace();
  fs.appendFileSync(path.join(project, '.github/workflows/codeql.yml'), '# local edit\n');
  const result = require('../tooling/thin.cjs').migrate(project, engels, {workflow: ref});
  assert.equal(result.status, 'installed');
  assert.deepEqual(result.retired, ['.github/workflows/tests.yml']);
  assert.ok(result.retained.some((r) => r.path === '.github/workflows/codeql.yml' && /modified/.test(r.reason)));
  assert.ok(result.retained.some((r) => r.path === '.github/workflows/html.yml' && /Pages/.test(r.reason)));
  assert.ok(fs.existsSync(path.join(project, '.github/actions/run-ecosystem-stage/action.yml')));
  assert.ok(fs.existsSync(path.join(project, '.github/SECURITY.md')));
});

test('migrate with thin Pages retires every unmodified legacy workflow and action', () => {
  const {project, engels} = legacyWorkspace({thin_pages: 'deploy'});
  const result = require('../tooling/thin.cjs').migrate(project, engels, {workflow: ref});
  assert.ok(result.retired.includes('.github/workflows/html.yml'));
  assert.equal(fs.existsSync(path.join(project, '.github/actions')), false);
  assert.deepEqual(fs.readdirSync(path.join(project, '.github/workflows')), ['ecosystem.yml']);
  assert.deepEqual(fs.readdirSync(path.join(project, '.github')).sort(), ['SECURITY.md', 'renovate.json', 'workflows']);
  const text = fs.readFileSync(path.join(project, '.github/workflows/ecosystem.yml'), 'utf8');
  assert.match(text, /\n  pages:\n {4}needs: ecosystem\n {4}permissions:\n {6}pages: write\n {6}id-token: write\n {4}uses: ninecosystem\/ecosystem-bot\/\.github\/workflows\/bot-ecosystem-pages\.yml@a{40}\n/);
  assert.match(text, /^permissions: \{\}$/m);
  assert.match(text, /pages: true/);
});

test('standalone client pins the Ecosystem tool repository and commit together', () => {
  const sha = 'e'.repeat(40);
  const {project, engels} = workspace({thin_tool_repository: 'ninecosystem/ecosystem', thin_tool_sha: sha});
  const text = fs.readFileSync(integrate('install', project, engels, {workflow: ref}).target, 'utf8');
  assert.match(text, new RegExp(`tool-repository: ninecosystem/ecosystem\\n {6}tool-sha: ${sha}\\n`));
  for (const vars of [{thin_tool_repository: 'ninecosystem/ecosystem'}, {thin_tool_sha: sha}, {thin_tool_repository: 'x', thin_tool_sha: sha},
    {thin_tool_repository: 'a/b', thin_tool_sha: 'main'}]) {
    const w = workspace(vars);
    assert.throws(() => integrate('install', w.project, w.engels, {workflow: ref}), /thin_tool/);
  }
});
