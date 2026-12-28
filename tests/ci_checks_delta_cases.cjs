'use strict';
// Real Git/native policy and generated programs; GitHub API/runtime remain synthetic.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');
const {fixture, consumerFixture, evidence} = require('./ci_evidence_fixtures.cjs');
const engels = path.resolve(process.argv[3]);
const marx = process.env.MARX_BINARY || path.join(path.dirname(engels), 'marx');
const changes = require(path.join(path.dirname(path.resolve(process.argv[2])), 'changes.cjs'));
const delta = {VERIFICATION_SCOPE: 'delta', CHECK_SCOPE: 'repository',
  COVERAGE_OUTCOME: 'skipped', COVERAGE_STATUS: '', COVERAGE_EXIT_CODE: ''};
const choose = (f, classification) => evidence.requiredScope({root: f.root, context: f.record_context,
  kind: 'checks', baseScope: 'full', binary: engels, classification});
function prepare({root, write}) {
  write('docs/guide.md', '# Original\n');
  execFileSync(marx, ['sync'], {cwd: root, stdio: 'pipe'});
  // Native sync owns CMake. Test the shipped workflow in the native suite
  // and the independent Bot rendering when running from this repository.
  if (process.argv[4]) {
    write('.github/workflows/tests.yml', fs.readFileSync(process.argv[4]));
    for (const file of ['evidence.cjs', 'changes.cjs'])
      write('.github/actions/select-ecosystem-ci/' + file,
        fs.readFileSync(path.join(path.dirname(process.argv[2]), file)));
  } else {
    const {output} = require('../tooling/project.cjs').expected(root, engels);
    for (const [file, contents] of output) write(file, contents);
    // The setup-time matrix query initializes an empty build directory.
    // Require it to be empty and start the PR check with no build tree.
    const build = path.join(root, '.ecosystem/build');
    if (fs.existsSync(build)) fs.rmdirSync(build);
  }
}
function body(f, step, key, indentation = 10) {
  const text = fs.readFileSync(path.join(f.root, '.github/workflows/tests.yml'), 'utf8');
  const block = text.split(`      - name: ${step}\n`)[1]?.split('\n      - ')[0];
  assert.ok(block, step);
  const match = block.match(new RegExp(` {${indentation}}${key}: \\|\\n((?: {${indentation + 2}}.*\\n|\\n)*)`));
  assert.ok(match, step + ': ' + key);
  return match[1].split('\n').map(line => line.slice(indentation + 2)).join('\n');
}
function generatedSelection(f) {
  for (const name of ['changes.json', 'classification.json']) fs.unlinkSync(path.join(f.root, '.ecosystem/github', name));
  const output = {};
  const core = {setOutput: (key, value) => { output[key] = value; }, info() {}};
  const adapter = name => name.endsWith('changes.cjs')
    ? {collect: args => changes.collect({...args, root: f.root}), classify: args => changes.classify({...args, root: f.root})}
    : {requiredScope: args => evidence.requiredScope({...args, root: f.root})};
  for (const step of ['Resolve checked-out changes', 'Classify checked-out changes'])
    new Function('require', 'context', 'core', 'process', body(f, step, 'script'))(
      adapter, f.record_context, core, {cwd: () => f.root, env: {ENGELS_BINARY: engels, BASE_SCOPE: 'full'}});
  return output;
}

for (const mode of ['docs', 'empty']) test('generated repository-only PR: ' + mode, async t => {
  const f = fixture(t, mode, prepare);
  const selected = generatedSelection(f);
  assert.equal(selected.scope, 'repository');
  const command = body(f, 'Run required local checks', 'shell-command')
    .replaceAll('${{ steps.ecosystem.outputs.engels-binary }}', engels);
  const run = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', command], {
    cwd: f.root, env: {...process.env, CHECK_SCOPE: selected.scope}, encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, 'repository check passed\n');
  const repeated = spawnSync('bash', ['-e', '-c', command], {cwd: f.root,
    env: {...process.env, CHECK_SCOPE: selected.scope}, encoding: 'utf8'});
  assert.equal(repeated.status, 0); assert.equal(repeated.stdout, run.stdout);
  f.write('.ecosystem/github/reports/01-repository-checks/summary.md', '- status: `passed`\n- exit code: `0`\n');
  f.write('.ecosystem/github/reports/01-repository-checks/output.log', run.stdout);
  const before = choose(f);
  assert.deepEqual(choose(f), before, 'unchanged exact source selects deterministically');
  let invoked = false;
  const produce = async args => {
    const AsyncFunction = Object.getPrototypeOf(async function() {}).constructor;
    const program = new AsyncFunction('require', 'github', 'context', 'core', body(f, 'Record delta verification', 'script'));
    await program(name => {
      assert.equal(name, './.github/actions/select-ecosystem-ci/evidence.cjs');
      return {record: received => { invoked = true; return require(path.join(f.root, name)).record({...args, ...received}); }};
    }, args.github, args.context, args.core);
  };
  const receipt = await f.record('checks', delta, undefined, true, produce);
  assert.equal(invoked, true, 'the actual generated evidence program must execute');
  assert.equal(receipt.kind, 'checks-delta');
  assert.equal(receipt.coverage, null);
  assert.equal(receipt.verification.scope, 'delta');
  assert.deepEqual(receipt.verification.result, {outcome: 'success', status: 'passed', exit_code: 0});
  assert.deepEqual(receipt.verification.stages, {repository: 'full', build: 'none', tests: 'none', java: 'none',
    tidy: 'none', format: 'none', coverage: 'none'});
  assert.equal(f.outputs.name, 'ecosystem-delta-checks-101-1');
  assert.deepEqual(Object.keys(receipt.files).sort(), evidence.fileNames('checks', null, 'delta'));
  assert.equal(fs.readFileSync(path.join(f.outputs.directory, 'github/reports/01-repository-checks/output.log'), 'utf8'), run.stdout);
  assert.ok(!fs.existsSync(path.join(f.root, '.ecosystem/build')), 'no CMake build or tests were invoked');
  for (const name of ['ci.json', 'tidy.json', 'coverage.json']) assert.ok(!fs.existsSync(path.join(f.root, '.ecosystem/reports', name)));
  const selection = JSON.parse(fs.readFileSync(path.join(f.outputs.directory, 'github/selection/checks.json')));
  assert.equal(selection.report.format.scope, 'none');
  for (const name of Object.keys(receipt.verification.stages).filter(name => name !== 'repository')) {
    const changed = structuredClone(receipt); changed.verification.stages[name] = 'skipped';
    assert.throws(() => evidence.validateChange(selection, changed), /repository-only Checks/);
  }
  const changed = structuredClone(receipt); changed.verification.result.exit_code = 1;
  assert.throws(() => evidence.validateChange(selection, changed), /repository-only Checks/);
  const gate = body(f, 'Enforce required result', 'run', 8);
  const env = {...process.env, CHECK_SCOPE: 'repository', CHECK_OUTCOME: 'success', CHECK_STATUS: 'passed', CHECK_EXIT_CODE: '0',
    COVERAGE_OUTCOME: 'skipped', COVERAGE_STATUS: '', COVERAGE_EXIT_CODE: '', DIAGNOSTIC_OUTCOME: 'success', DIAGNOSTIC_STATUS: 'passed'};
  f.write('.ecosystem/github/reports/00-workflow/result.json', '{"status":"passed"}\n');
  assert.equal(spawnSync('bash', ['-e', '-c', gate], {cwd: f.root, env, stdio: 'pipe'}).status, 0);
  for (const override of [{CHECK_STATUS: ''}, {CHECK_STATUS: 'skipped', CHECK_EXIT_CODE: '3'}, {CHECK_STATUS: 'failed', CHECK_EXIT_CODE: '5'},
    {CHECK_OUTCOME: 'skipped'}, {COVERAGE_OUTCOME: 'success', COVERAGE_STATUS: 'passed', COVERAGE_EXIT_CODE: '0'}])
    assert.notEqual(spawnSync('bash', ['-e', '-c', gate], {cwd: f.root, env: {...env, ...override}, stdio: 'pipe'}).status, 0);
});

const scenarios = {
  source: f => f.write('src/main.cpp', 'int main() { return 1; }\n'),
  header: f => f.write('library/include/api.hpp', '#pragma once\nint changed();\n'),
  manifest: f => f.write('manifest.json', fs.readFileSync(path.join(f.root, 'manifest.json'), 'utf8').replace('Evidence fixture.', 'New intent.')),
  workflow: f => f.write('.github/workflows/tests.yml', '# changed workflow policy\n'),
  build: f => f.write('CMakeLists.txt', '# changed build policy\n'),
  owned_docs: f => f.write('library/include/notes.md', 'changed owned documentation\n'),
  rename: f => f.git('mv', 'docs/guide.md', 'docs/renamed.md'),
  delete: f => f.git('rm', 'docs/guide.md'),
  unknown: f => f.write('input.cfg', 'unknown\n'),
};
function graph(f) {
  f.write('manifest.json', JSON.stringify({id: 'fixture', description: 'Evidence fixture.', facade: 'app:main', artifacts: [
    {id: 'app:main', kind: 'exe', root: '.', owns: [], entry: 'src/main.cpp', dependencies: ['library:core']},
    {id: 'library:core', kind: 'static_lib', root: 'library', owns: ['include', 'src']}]}));
  f.write('library/include/api.hpp', '#pragma once\nint answer();\n');
  f.write('library/include/notes.md', 'owned build input\n');
  f.write('library/src/api.cpp', 'int answer() { return 42; }\n');
  prepare(f);
}
for (const [name, change] of Object.entries(scenarios)) test('PR requires full Checks: ' + name, async t => {
  const f = fixture(t, change, graph);
  assert.equal(choose(f).scope, 'full');
  if (name === 'header' || name === 'owned_docs') {
    const report = f.selection().report;
    assert.ok(report.affected_artifacts.includes('app:main'));
    assert.ok(report.affected_artifacts.includes('library:core'));
  }
  await assert.rejects(f.record('checks', delta), /Native policy requires full Checks/);
});
for (const mode of ['shallow', 'checkout', 'stale-base', 'missing-record', 'forged-record', 'forged-classification', 'bad-native', 'stale-classification'])
  test('PR cannot narrow invalid inputs: ' + mode, async t => {
    const f = fixture(t, 'docs', prepare);
    if (mode === 'shallow') f.write('.git/shallow', f.tested + '\n');
    if (mode === 'checkout') f.record_context.sha = f.base;
    if (mode === 'stale-base') f.record_context.payload.pull_request.base.sha = f.head;
    if (mode === 'missing-record') fs.unlinkSync(path.join(f.root, '.ecosystem/github/changes.json'));
    if (mode === 'forged-record') f.write('.ecosystem/github/changes.json', '{"complete":true}');
    let classification = f.selection().report;
    if (mode === 'missing-record') fs.unlinkSync(path.join(f.root, '.ecosystem/github/changes.json'));
    if (mode === 'forged-record') f.write('.ecosystem/github/changes.json', '{"complete":true}');
    if (mode === 'forged-classification') classification.format.scope = 'changed';
    if (mode === 'bad-native') classification.checks = null;
    if (mode === 'stale-classification') classification.comparison.head = f.base;
    assert.equal(choose(f, classification).scope, 'full');
    if (['forged-classification', 'bad-native', 'stale-classification'].includes(mode))
      f.write('.ecosystem/github/classification.json', JSON.stringify(classification));
    await assert.rejects(f.record('checks', delta));
    assert.equal(f.outputs.name, undefined);
  });

for (const [name, override] of Object.entries({
  missing: {CHECK_STATUS: ''}, failed: {CHECK_STATUS: 'failed', CHECK_EXIT_CODE: '5'},
  skipped: {CHECK_STATUS: 'skipped', CHECK_EXIT_CODE: '3'}, wrapper_failed: {CHECK_OUTCOME: 'failure'},
  coverage_claim: {COVERAGE_STATUS: 'passed', COVERAGE_EXIT_CODE: '0'}, coverage_executed: {COVERAGE_OUTCOME: 'success'},
})) test('Checks delta rejects incomplete execution: ' + name, async t => {
  const f = fixture(t, 'docs', prepare);
  await assert.rejects(f.record('checks', {...delta, ...override}));
  assert.equal(f.outputs.name, undefined);
});
for (const event of ['push', 'workflow_dispatch', 'schedule']) test(event + ' cannot activate Checks delta', async t => {
  const f = fixture(t, 'docs', prepare);
  Object.assign(f.record_context, {eventName: event, ref: 'refs/heads/main',
    payload: {repository: f.repository, before: f.base, after: f.tested}});
  f.selection();
  assert.equal(choose(f).scope, 'full');
  await assert.rejects(f.record('checks', delta), /requires a PR event/);
});

for (const mutation of ['unchanged', 'renamed-kind', 'forged-full-scope', 'modified-archive'])
  test('delta cannot replace full Checks: ' + mutation, async t => {
    const f = await consumerFixture(t, 'squash', undefined, delta);
    if (mutation === 'renamed-kind') f.changeReceipt('checks', r => { r.kind = 'checks'; });
    if (mutation === 'forged-full-scope') f.changeReceipt('checks', r => { r.verification.scope = 'full'; });
    if (mutation === 'modified-archive') f.state.archives[303] = Buffer.from('tampered ZIP');
    for (const key of Object.keys(f.outputs)) delete f.outputs[key];
    await f.select();
    assert.equal(f.outputs.verified, 'false');
    assert.equal(f.outputs.scope, 'full');
    assert.match(f.outputs.reason, /fresh-verification-required/);
    assert.equal(f.outputs.directory, undefined);
  });


test('delta requires repository evidence', async t => {
  const f = fixture(t, 'docs', prepare);
  await assert.rejects(f.record('checks', delta, undefined, false), /ENOENT/);
  assert.equal(f.outputs.name, undefined);
  assert.equal(fs.existsSync(path.join(f.root, '.ecosystem/github/evidence/checks-delta/receipt.json')), false);
});

test('repository drift rejects delta evidence', async t => {
  const f = fixture(t, 'docs', prepare);
  assert.equal(generatedSelection(f).scope, 'repository');
  fs.unlinkSync(path.join(f.root, 'CMakeLists.txt'));
  const command = body(f, 'Run required local checks', 'shell-command')
    .replaceAll('${{ steps.ecosystem.outputs.engels-binary }}', engels);
  const run = spawnSync('bash', ['-e', '-c', command], {cwd: f.root,
    env: {...process.env, CHECK_SCOPE: 'repository'}, encoding: 'utf8'});
  assert.equal(run.status, 5);
  assert.match(run.stderr, /out of sync/);
  await assert.rejects(f.record('checks', {...delta, CHECK_STATUS: 'failed', CHECK_EXIT_CODE: String(run.status)}));
  assert.equal(f.outputs.name, undefined);
});

test('selection requires the native actor', t => {
  const f = fixture(t, 'docs', prepare);
  assert.equal(evidence.requiredScope({root: f.root, context: f.record_context, kind: 'checks', baseScope: 'full',
    binary: '/missing/native-engels', classification: f.selection().report}).scope, 'full');
});

test('generated scope, reports and dependency conditions agree', t => {
  const f = fixture(t, 'docs', prepare);
  const workflow = fs.readFileSync(path.join(f.root, '.github/workflows/tests.yml'), 'utf8');
  const block = name => workflow.split(`      - name: ${name}\n`)[1].split('\n      - ')[0];
  const expression = (name, field) => {
    const value = block(name).match(new RegExp(field + ': \\$\\{\\{ (.*) \\}\\}'))[1];
    return new Function('needs', 'github', 'steps', `return (${value});`);
  };
  const first = expression('Setup ecosystem tool', 'install-project-deps');
  const promoted = expression('Setup project verification dependencies', 'if');
  const stage = expression('Run required local checks', 'stage-id');
  const reusable = expression('Record reusable verification', 'if');
  const partial = expression('Record delta verification', 'if');
  assert.match(block('Record delta verification'), /VERIFICATION_SCOPE: delta\n          CHECK_SCOPE: repository/);
  assert.match(block('Upload delta evidence'), /steps.delta.outputs.name/);
  for (const [event, initial, selected, before, after] of [
    ['pull_request', 'full', 'repository', false, false], ['pull_request', 'full', 'full', false, true],
    ['workflow_dispatch', 'full', 'full', true, false], ['push', 'cheap', 'full', false, true],
    ['push', 'cheap', 'cheap', false, false],
  ]) {
    const args = [{select: {outputs: {scope: initial}}}, {event_name: event}, {classification: {outputs: {scope: selected}}}];
    assert.equal(first(...args), before); assert.equal(promoted(...args), after);
    assert.equal(stage(...args), selected === 'repository' ? '01-repository-checks' : '01-required-checks');
    assert.equal(reusable(...args), selected === 'full');
    assert.equal(partial(...args), selected === 'repository');
  }
});

test('delta job trace cannot authorize full reuse', async t => {
  const f = await consumerFixture(t, 'squash', undefined, delta);
  for (const step of f.state.jobs[101][1].steps)
    if (['Record reusable verification', 'Upload verification evidence'].includes(step.name)) step.conclusion = 'skipped';
  for (const key of Object.keys(f.outputs)) delete f.outputs[key];
  await f.select();
  assert.equal(f.outputs.verified, 'false');
  assert.match(f.outputs.reason, /Required evidence step did not succeed/);
  assert.ok(!f.state.calls.some(([route]) => route.endsWith('/{archive_format}')));
});


test('unattestable tooling retains full Checks', t => {
  const f = fixture(t, 'docs', data => {
    data.write('ecosystem.github.vars.json', JSON.stringify({ecosystem_bootstrap: 'repository',
      ecosystem_repository: 'owner/tooling-fixture', ecosystem_ref: 'main'}));
    prepare(data);
  });
  assert.equal(f.selection().report.classification, 'presentation');
  assert.equal(choose(f).scope, 'full');
});
