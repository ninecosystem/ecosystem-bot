'use strict';
const {test, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const source = path.resolve(__dirname, '..');
const {packageBot} = require('../tooling/project.cjs');

const ecosystem = fs.realpathSync(process.env.ECOSYSTEM_TEST_SOURCE);
const testHost = process.env.ECOSYSTEM_TEST_HOST || path.join(path.dirname(process.env.ENGELS_BINARY), 'core__core__tests');
const native = fs.realpathSync(process.env.ENGELS_BINARY);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-installer-'));
after(() => fs.rmSync(temporary, {recursive: true, force: true}));
const inputs = path.join(source, 'resources/github');
const bundle = path.join(temporary, 'installed-bot');
packageBot(inputs, bundle);
const {integrate, expected} = require(path.join(bundle, 'tooling/project.cjs'));

function fixture(t) {
  const root = fs.mkdtempSync(path.join(temporary, 'project-'));
  const write = (name, contents) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), {recursive: true});
    fs.writeFileSync(path.join(root, name), contents);
  };
  write('manifest.json', JSON.stringify({id: 'installer_fixture', description: 'Public metadata fixture', facade: 'app:main',
    artifacts: [{id: 'app:main', kind: 'exe', root: '.', owns: [], entry: 'src/main.cpp'}]}));
  write('src/main.cpp', 'int main() { return 0; }\n');
  write('ecosystem.github.vars.json', '{"ecosystem_bootstrap":"checkout"}\n');
  return {root, write, config: value => write('ecosystem.github.vars.json', JSON.stringify(value)),
    run: mode => integrate(mode, root, native)};
}
function tree(root) {
  const entries = [];
  for (const row of fs.readdirSync(root, {withFileTypes: true})) {
    const file = path.join(root, row.name);
    if (row.isDirectory()) entries.push(...tree(file));
    else entries.push([file, fs.readFileSync(file).toString('base64')]);
  }
  return entries.sort(([a], [b]) => a.localeCompare(b));
}
function fakeIdentity(value, exit = 0) {
  // Explicitly synthetic transport fixture, never used for the native parity test.
  const script = path.join(temporary, 'identity-' + fs.readdirSync(temporary).length);
  fs.writeFileSync(script, '#!/usr/bin/env node\nprocess.stdout.write(' + JSON.stringify(value) + ');process.exit(' + exit + ');\n', {mode: 0o755});
  return script;
}

// Compare the packaged installer against the native template bundle. All
// installation attempts use disposable projects, even for the real checkout.
function parityProjects(t) {
  const cases = [
    {ecosystem_bootstrap: 'checkout'}, {},
    {ecosystem_repository: 'ninecosystem/ecosystem', ecosystem_ref: 'a'.repeat(40)},
    {ecosystem_source_path: 'tools/source'}, {ecosystem_build_parallelism: '1'},
    {sphinx_theme: 'alabaster', sphinx_theme_package: 'alabaster'},
    {codeql_action_ref: 'v4'}, {checkout_action: 'actions/checkout@v4'},
    {github_script_action: 'actions/github-script@v8'},
    {upload_artifact_action: 'actions/upload-artifact@v5'},
    {download_artifact_action: 'actions/download-artifact@v5'},
  ];
  return cases.map((vars, index) => {
    const f = fixture(t);
    const name = 'project_' + index;
    const manifest = JSON.parse(fs.readFileSync(path.join(f.root, 'manifest.json')));
    f.write('manifest.json', JSON.stringify({...manifest, id: name}));
    f.config(vars);
    const render = spawnSync(testHost, ['--github-export', index === 0 ? ecosystem : f.root], {encoding: 'utf8'});
    assert.equal(render.status, 0, render.stderr);
    const files = JSON.parse(render.stdout);
    assert.equal(Object.keys(files).length, 12);
    if (index === 0) {
      // Check real native identity and checkout-mode settings without writing to the source.
      const id = JSON.parse(fs.readFileSync(path.join(ecosystem, 'manifest.json'))).id;
      f.write('manifest.json', JSON.stringify({...manifest, id}));
    }
    for (const [file, contents] of Object.entries(files)) f.write(file, contents);
    return {name, root: f.root};
  });
}

test('real public metadata reproduces every current GitHub file for eleven native configurations', async t => {
  const projects = parityProjects(t);
  assert.equal(projects.length, 11);
  for (const {name, root} of projects) await t.test(name, () => {
    const plan = expected(root, native);
    assert.equal(plan.output.size, 12);
    for (const [file, contents] of plan.output)
      assert.deepEqual(contents, fs.readFileSync(path.join(root, file)), name + '/' + file);
    assert.equal(integrate('check-project', root, native).status, 'current');
    const mtimes = [...plan.output.keys()].map(file => fs.statSync(path.join(root, file)).mtimeMs);
    assert.equal(integrate('install', root, native).status, 'current');
    assert.deepEqual([...plan.output.keys()].map(file => fs.statSync(path.join(root, file)).mtimeMs), mtimes);
  });
});

test('installed package preserves exact action/module and resource bodies', () => {
  for (const name of require('../tooling/deploy.cjs').files)
    assert.deepEqual(fs.readFileSync(path.join(bundle, 'actions', name)), fs.readFileSync(path.join(source, 'actions', name)));
  // The package contract is the declared resource list; the thin-client
  // template under resources/github/thin is source-side tooling input.
  for (const name of require('../tooling/project.cjs').resources)
    assert.deepEqual(fs.readFileSync(path.join(bundle, 'resources/github', name)), fs.readFileSync(path.join(inputs, name)));
  assert.equal(fs.existsSync(path.join(bundle, 'tests')), false);
  const second = path.join(temporary, 'second-package');
  packageBot(inputs, second);
  assert.deepEqual(tree(bundle).map(([file, bytes]) => [path.relative(bundle, file), bytes]),
    tree(second).map(([file, bytes]) => [path.relative(second, file), bytes]));
  assert.throws(() => packageBot(inputs, second), /must be new/);
});

test('Bot-only sources package and install deterministically using real public identity', t => {
  const standalone = path.join(temporary, 'standalone-source');
  fs.mkdirSync(standalone);
  for (const name of ['actions', 'resources', 'tooling'])
    fs.cpSync(path.join(source, name), path.join(standalone, name), {recursive: true});
  const env = {...process.env, ECOSYSTEM_TEST_SOURCE: '/absent/ecosystem', ECOSYSTEM_TEMPLATE_ROOT: '/absent/templates'};
  const run = (tool, args) => spawnSync(process.execPath, [tool, ...args], {cwd: standalone, env, encoding: 'utf8'});
  const first = path.join(temporary, 'standalone-package'), second = first + '-repeat';
  for (const output of [first, second]) {
    const built = run(path.join(standalone, 'tooling/deploy.cjs'), ['package', path.join(standalone, 'resources/github'), output]);
    assert.equal(built.status, 0, built.stderr);
    assert.equal(JSON.parse(built.stdout).files.length, 14);
  }
  const bytes = directory => tree(directory).map(([file, contents]) => [path.relative(directory, file), contents]);
  assert.deepEqual(bytes(first), bytes(second));
  fs.rmSync(standalone, {recursive: true});
  const f = fixture(t), tool = path.join(first, 'tooling/deploy.cjs');
  const relocated = path.join(temporary, 'standalone-engels');
  fs.copyFileSync(native, relocated); fs.chmodSync(relocated, 0o755);
  const integrate = mode => spawnSync(process.execPath, [tool, mode, f.root, relocated], {cwd: temporary, env, encoding: 'utf8'});
  f.write('.github/SECURITY.md', 'Authored policy\n');
  f.write('.github/workflows/hardening.yml', '# Custom workflow\n');
  f.write('.github/settings.yml', '# Custom settings\n');
  const installed = integrate('install');
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(JSON.parse(installed.stdout).created.length, 11);
  assert.deepEqual(JSON.parse(installed.stdout).preserved, ['.github/SECURITY.md']);
  const action = path.join(f.root, '.github/actions/run-ecosystem-stage/action.yml');
  assert.equal(fs.readFileSync(action, 'utf8'), require(tool).actionContents('run-ecosystem-stage/action.yml.tpl'));
  assert.deepEqual(fs.readFileSync(path.join(first, 'actions/run-ecosystem-stage/action.yml.tpl')),
    fs.readFileSync(path.join(source, 'actions/run-ecosystem-stage/action.yml.tpl')));
  assert.equal(JSON.parse(integrate('check-project').stdout).status, 'current');
  const before = tree(path.join(f.root, '.github'));
  const times = before.map(([file]) => fs.statSync(file).mtimeMs);
  const repeated = integrate('install');
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.deepEqual(JSON.parse(repeated.stdout).created, []);
  assert.deepEqual(JSON.parse(repeated.stdout).updated, []);
  assert.deepEqual(tree(path.join(f.root, '.github')), before);
  assert.deepEqual(before.map(([file]) => fs.statSync(file).mtimeMs), times);
  assert.equal(fs.readFileSync(path.join(f.root, '.github/SECURITY.md'), 'utf8'), 'Authored policy\n');
  assert.equal(fs.readFileSync(path.join(f.root, '.github/workflows/hardening.yml'), 'utf8'), '# Custom workflow\n');
  assert.equal(fs.readFileSync(path.join(f.root, '.github/settings.yml'), 'utf8'), '# Custom settings\n');
  const workflow = path.join(f.root, '.github/workflows/tests.yml'), saved = fs.readFileSync(workflow);
  fs.appendFileSync(workflow, '\n# User edit\n');
  const conflict = tree(path.join(f.root, '.github'));
  assert.equal(integrate('check-project').status, 1);
  assert.notEqual(integrate('install').status, 0);
  assert.deepEqual(tree(path.join(f.root, '.github')), conflict);
  fs.writeFileSync(workflow, saved);
  const outside = path.join(temporary, 'standalone-outside'); fs.writeFileSync(outside, 'retained\n');
  fs.unlinkSync(action); fs.symlinkSync(outside, action);
  assert.notEqual(integrate('install').status, 0);
  assert.equal(fs.readlinkSync(action), outside);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'retained\n');
});

test('install/check/repeat are deterministic and preserve custom workflow, settings and authored security', t => {
  const f = fixture(t);
  f.write('.github/workflows/hardening.yml', 'custom project-specific workflow\n');
  f.write('.github/SECURITY.md', 'Authored security contacts and policy\n');
  f.write('.github/settings.yml', 'authored settings\n');
  const before = f.run('check-project');
  assert.equal(before.status, 'different'); assert.equal(before.missing.length, 11);
  const installed = f.run('install');
  assert.equal(installed.status, 'installed'); assert.equal(installed.created.length, 11);
  assert.deepEqual(installed.preserved, ['.github/SECURITY.md']);
  const snapshots = tree(path.join(f.root, '.github'));
  assert.equal(f.run('check-project').status, 'current');
  assert.equal(f.run('install').status, 'current');
  assert.deepEqual(tree(path.join(f.root, '.github')), snapshots);
  assert.equal(fs.readFileSync(path.join(f.root, '.github/workflows/hardening.yml'), 'utf8'), 'custom project-specific workflow\n');
});

test('missing and modified files are reported; all conflicts preflight before any writes', t => {
  const f = fixture(t);
  f.run('install');
  const missing = '.github/actions/select-ecosystem-ci/changes.cjs';
  fs.unlinkSync(path.join(f.root, missing));
  const modified = '.github/workflows/tests.yml';
  f.write(modified, 'modified caller workflow\n');
  const report = f.run('check-project');
  assert.equal(report.status, 'different'); assert.deepEqual(report.missing, [missing]);
  assert.deepEqual(report.modified, [modified]);
  const snapshots = tree(path.join(f.root, '.github'));
  assert.throws(() => f.run('install'), /modified or unrecognized/);
  assert.deepEqual(tree(path.join(f.root, '.github')), snapshots);
  f.write(modified, expected(f.root, native).output.get(modified));
  assert.deepEqual(f.run('install').created, [missing]);
});

for (const name of ['.github', '.github/actions', '.github/workflows']) test('rejects symlink directory: ' + name, t => {
  const f = fixture(t), outside = fs.mkdtempSync(path.join(temporary, 'outside-'));
  fs.mkdirSync(path.dirname(path.join(f.root, name)), {recursive: true});
  fs.symlinkSync(outside, path.join(f.root, name));
  assert.throws(() => f.run('install'), /symlink/);
  assert.deepEqual(fs.readdirSync(outside), []);
});
test('rejects root aliases, traversal, file aliases, config aliases and hardlinks', t => {
  const f = fixture(t), alias = path.join(temporary, 'root-alias');
  fs.symlinkSync(f.root, alias);
  assert.throws(() => integrate('install', alias, native), /symlink/);
  assert.throws(() => integrate('install', f.root + '/../' + path.basename(f.root), native), /unsafe path/);
  f.run('install');
  const file = path.join(f.root, '.github/workflows/tests.yml');
  fs.linkSync(file, path.join(temporary, 'workflow-alias'));
  assert.throws(() => f.run('install'), /unaliased/);
  fs.unlinkSync(path.join(temporary, 'workflow-alias'));
  fs.unlinkSync(file); fs.symlinkSync(path.join(f.root, 'manifest.json'), file);
  assert.throws(() => f.run('check-project'), /symlink/);
  fs.unlinkSync(path.join(f.root, 'ecosystem.github.vars.json'));
  fs.symlinkSync(path.join(f.root, 'manifest.json'), path.join(f.root, 'ecosystem.github.vars.json'));
  assert.throws(() => f.run('install'), /symlink/);
});

test('a nonregular destination is rejected without blocking or partially installing', t => {
  const f = fixture(t), file = path.join(f.root, '.github/workflows/tests.yml');
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const fifo = spawnSync('mkfifo', [file], {encoding: 'utf8'});
  assert.equal(fifo.status, 0, fifo.stderr);
  const result = spawnSync(process.execPath, [path.join(bundle, 'tooling/deploy.cjs'), 'install', f.root, native],
    {encoding: 'utf8', timeout: 5000});
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /regular file/);
  assert.equal(fs.existsSync(path.join(f.root, '.github/actions')), false);
});

for (const [name, config] of Object.entries({array: [], wrong_type: {checkout_action: 3},
  missing_pair: {ecosystem_repository: 'vendor/tooling'}, bad_bootstrap: {ecosystem_bootstrap: 'other'},
  contradictory_checkout: {ecosystem_bootstrap: 'checkout', ecosystem_repository: 'vendor/tooling', ecosystem_ref: 'revision'},
  parent_escape: {ecosystem_source_path: '../escape'}, absolute_source: {ecosystem_source_path: '/escape'},
  expression: {ecosystem_ref: '${{ secrets.TOKEN }}', ecosystem_repository: 'vendor/tooling'},
  zero_parallelism: {ecosystem_build_parallelism: '0'}, multiline: {checkout_action: 'a/b@v1\npermissions: write-all'},
  action_injection: {checkout_action: 'a/b@v1 # injected'}, shell_injection: {sphinx_theme_package: 'theme; command'},
})) test('invalid configuration fails before writes: ' + name, t => {
  const f = fixture(t); f.config(config);
  assert.throws(() => f.run('install'));
  assert.equal(fs.existsSync(path.join(f.root, '.github')), false);
});
test('malformed configuration and missing resource/binding fail explicitly', t => {
  const f = fixture(t); f.write('ecosystem.github.vars.json', '{');
  assert.throws(() => f.run('install'), SyntaxError);
  f.config({ecosystem_bootstrap: 'checkout'});
  const input = path.join(bundle, 'resources/github/tests.yml.tpl'), saved = fs.readFileSync(input);
  try {
    fs.unlinkSync(input); assert.throws(() => f.run('install'), /ENOENT/);
    fs.writeFileSync(input, '{{unknown_binding}}'); assert.throws(() => f.run('install'), /unresolved/);
    assert.equal(fs.existsSync(path.join(f.root, '.github')), false);
  } finally { fs.writeFileSync(input, saved); }
});

test('installed action sources reject symlink and hardlink aliases before writing', t => {
  const f = fixture(t), file = path.join(bundle, 'actions/select-ecosystem-ci/changes.cjs');
  const saved = fs.readFileSync(file), outside = path.join(temporary, 'aliased-action');
  fs.writeFileSync(outside, saved);
  try {
    fs.unlinkSync(file); fs.symlinkSync(outside, file);
    assert.throws(() => f.run('install'), /symlink/);
    fs.unlinkSync(file); fs.linkSync(outside, file);
    assert.throws(() => f.run('install'), /unaliased/);
    assert.equal(fs.existsSync(path.join(f.root, '.github')), false);
  } finally { fs.unlinkSync(file); fs.writeFileSync(file, saved); }
});

test('remote setup selection and literal GitHub expressions preserve the existing contract', t => {
  const f = fixture(t); f.config({ecosystem_bootstrap: 'checkout', ecosystem_setup_action: 'vendor/actions/setup@commit',
    sphinx_theme_package: 'sphinx-theme[extra]>=1.0,<2'});
  const plan = expected(f.root, native);
  assert.equal(plan.output.size, 11);
  assert.equal(plan.output.has('.github/actions/setup-ecosystem/action.yml'), false);
  const yaml = plan.output.get('.github/workflows/codeql.yml').toString();
  assert.ok(yaml.includes('${{ matrix.language }}'));
  assert.ok(yaml.includes('uses: vendor/actions/setup@commit'));
  assert.ok(plan.output.get('.github/workflows/html.yml').toString().includes('sphinx-theme[extra]>=1.0,<2'));
  assert.equal(f.run('install').created.length, 11);
});

for (const [name, output, exit] of [['malformed', 'not json', 0], ['missing', '{}', 0],
  ['wrong identity type', '{"project":true,"facade_entry":"app:main","artifacts":[{"ref":"app:main","kind":"exe"}]}', 0],
  ['wrong shape', '{"project":"ok","facade_entry":"app:main","artifacts":[]}', 0],
  ['unsafe identity', '{"project":"bad\\nname","facade_entry":"app:main","artifacts":[{"ref":"app:main","kind":"exe"}]}', 0],
  ['failed command', '{}', 2]]) test('invalid public native identity: ' + name, t => {
  const f = fixture(t);
  assert.throws(() => integrate('install', f.root, fakeIdentity(output, exit)));
  assert.equal(fs.existsSync(path.join(f.root, '.github')), false);
});
test('missing native executable and invalid real manifest fail before writes', t => {
  const f = fixture(t);
  assert.throws(() => integrate('install', f.root, path.join(temporary, 'absent-engels')), /identity unavailable/);
  f.write('manifest.json', '{}');
  assert.throws(() => f.run('install'), /identity unavailable/);
});

test('late filesystem failure rolls back only exclusively installed files', t => {
  const f = fixture(t); f.write('.github/custom.yml', 'untouched\n');
  const original = fs.linkSync; let calls = 0;
  const mocked = t.mock.method(fs, 'linkSync', (...args) => {
    if (++calls === 3) throw Object.assign(new Error('synthetic disk failure'), {code: 'ENOSPC'});
    return original(...args);
  });
  assert.throws(() => f.run('install'), /synthetic disk failure/);
  mocked.mock.restore();
  assert.deepEqual(fs.readdirSync(path.join(f.root, '.github')), ['custom.yml']);
  assert.equal(fs.readdirSync(f.root).some(name => name.startsWith('.ecosystem-bot-install-')), false);
  assert.equal(f.run('install').status, 'installed');
});
test('concurrent file creation is never overwritten and previous new files roll back', t => {
  const f = fixture(t), original = fs.linkSync; let calls = 0;
  t.mock.method(fs, 'linkSync', (from, to) => {
    if (++calls === 2) fs.writeFileSync(to, 'concurrent user bytes\n');
    return original(from, to);
  });
  assert.throws(() => f.run('install'), /EEXIST/);
  const action = path.join(f.root, '.github/actions/select-ecosystem-ci/evidence.cjs');
  assert.equal(fs.readFileSync(action, 'utf8'), 'concurrent user bytes\n');
  assert.equal(fs.existsSync(path.join(f.root, '.github/actions/select-ecosystem-ci/changes.cjs')), false);
});

test('rollback refuses to delete changed user bytes and reports retained recovery storage', t => {
  const f = fixture(t), original = fs.linkSync; let first, calls = 0;
  t.mock.method(fs, 'linkSync', (from, to) => {
    if (++calls === 2) {
      fs.writeFileSync(first, 'user changed installed bytes\n');
      throw new Error('synthetic late failure');
    }
    first = to; return original(from, to);
  });
  assert.throws(() => f.run('install'), /incomplete rollback; inspect/);
  assert.equal(fs.readFileSync(first, 'utf8'), 'user changed installed bytes\n');
  assert.equal(fs.readdirSync(f.root).filter(name => name.startsWith('.ecosystem-bot-install-')).length, 1);
  assert.equal(f.run('check-project').status, 'different');
});

test('project/config mutation by a synthetic metadata provider is rejected before installation', t => {
  const f = fixture(t), script = path.join(temporary, 'mutating-identity');
  fs.writeFileSync(script, '#!/usr/bin/env node\nrequire("node:fs").writeFileSync("ecosystem.github.vars.json", "{}");'
    + 'process.stdout.write(JSON.stringify({project:"installer_fixture",facade_entry:"app:main",artifacts:[{ref:"app:main",kind:"exe"}]}));\n', {mode: 0o755});
  assert.throws(() => integrate('install', f.root, script), /configuration changed/);
  assert.equal(fs.existsSync(path.join(f.root, '.github')), false);
});

test('standalone installed Bot CLI uses relocated public Engels, with no source-tree resource lookup', t => {
  const f = fixture(t), relocated = path.join(temporary, 'engels');
  fs.copyFileSync(native, relocated); fs.chmodSync(relocated, 0o755);
  const env = {...process.env, ECOSYSTEM_TEST_SOURCE: '/absent/source', ECOSYSTEM_TEMPLATE_ROOT: '/absent/templates'};
  const cli = path.join(bundle, 'tooling/deploy.cjs');
  const run = mode => spawnSync(process.execPath, [cli, mode, f.root, relocated], {cwd: temporary, env, encoding: 'utf8'});
  const installed = run('install');
  assert.equal(installed.status, 0, installed.stderr); assert.equal(JSON.parse(installed.stdout).created.length, 12);
  assert.equal(run('check-project').status, 0);
  assert.equal(JSON.parse(run('install').stdout).status, 'current');
  fs.unlinkSync(path.join(f.root, '.github/workflows/html.yml'));
  assert.equal(run('check-project').status, 1);
});

// A uses the canonical resources with the create-only installer.
// B differs only by controlled resource/code comments. No history database or old engine is needed.
function updateFixture(t) {
  const f = fixture(t), directory = fs.mkdtempSync(path.join(temporary, 'distributions-'));
  const a = path.join(directory, 'A'), b = path.join(directory, 'B');
  packageBot(inputs, a); packageBot(inputs, b);
  fs.appendFileSync(path.join(b, 'actions/select-ecosystem-ci/changes.cjs'), '\n// Controlled distribution B fixture.\n');
  fs.appendFileSync(path.join(b, 'resources/github/tests.yml.tpl'), '\n# Controlled distribution B workflow fixture.\n');
  const old = spawnSync(process.execPath, [path.join(a, 'tooling/deploy.cjs'), 'install', f.root, native], {encoding: 'utf8'});
  assert.equal(old.status, 0, old.stderr);
  const updater = require(path.join(b, 'tooling/project.cjs'));
  return {...f, a, b, updater, run: (mode, reference = a) => updater.integrate(mode, f.root, native, reference)};
}
function commitIntegration(f) {
  for (const args of [['init', '-q'], ['add', '--', '.github', 'manifest.json', 'ecosystem.github.vars.json', 'src/main.cpp'],
    ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
      '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Recognized A output']]) {
    const result = spawnSync('git', ['-C', f.root, ...args], {encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
  }
}
const changesFile = '.github/actions/select-ecosystem-ci/changes.cjs';
const workflowFile = '.github/workflows/tests.yml';

test('A to B uses exact reference bytes, restores missing files and leaves matching files untouched', t => {
  const f = updateFixture(t);
  f.write('.github/SECURITY.md', 'Authored security policy\n');
  f.write('.github/workflows/hardening.yml', 'custom project workflow\n');
  f.write('.github/custom.yml', 'unrelated\n');
  const check = f.run('check-project');
  assert.equal(check.status, 'different');
  assert.deepEqual(check.recognized, [changesFile, workflowFile]);
  assert.deepEqual(check.modified, []);
  assert.deepEqual(check.preserved, ['.github/SECURITY.md']);
  const matched = check.matched.map(name => [name, fs.statSync(path.join(f.root, name))]);
  const missing = '.github/actions/run-ecosystem-stage/action.yml';
  fs.unlinkSync(path.join(f.root, missing));
  fs.chmodSync(path.join(f.root, changesFile), 0o444);
  const result = f.run('install');
  assert.deepEqual(result.updated, [changesFile, workflowFile]);
  assert.deepEqual(result.created, [missing]);
  assert.equal(fs.statSync(path.join(f.root, changesFile)).mode & 0o777, 0o444);
  for (const [name, before] of matched.filter(([name]) => name !== missing)) {
    const after = fs.statSync(path.join(f.root, name));
    assert.equal(after.ino, before.ino, name); assert.equal(after.mtimeMs, before.mtimeMs, name);
  }
  const installed = tree(path.join(f.root, '.github'));
  const repeat = f.run('install');
  assert.equal(repeat.status, 'current'); assert.deepEqual(repeat.updated, []); assert.deepEqual(repeat.created, []);
  assert.deepEqual(tree(path.join(f.root, '.github')), installed);
  assert.equal(f.run('check-project', undefined).status, 'current');
  assert.equal(fs.readFileSync(path.join(f.root, '.github/workflows/hardening.yml'), 'utf8'), 'custom project workflow\n');
});

test('B recognizes actual canonical Marx output for eleven native configurations without changing it', t => {
  const f = updateFixture(t);
  const projects = parityProjects(t);
  assert.equal(projects.length, 11);
  for (const {name, root} of projects) {
    const before = tree(path.join(root, '.github'));
    const report = f.updater.integrate('check-project', root, native, f.a);
    assert.deepEqual(report.recognized, [changesFile, workflowFile], name);
    assert.deepEqual(report.modified, [], name);
    assert.deepEqual(tree(path.join(root, '.github')), before, name);
  }
});

test('Git-tracked generated comments alone cannot authorize replacement', t => {
  const f = updateFixture(t); commitIntegration(f);
  const before = tree(path.join(f.root, '.github'));
  assert.throws(() => f.run('install', null), /no exact managed-output proof/);
  assert.deepEqual(tree(path.join(f.root, '.github')), before);
});

test('an edited A file blocks every update; Git is only a negative diagnostic', t => {
  const f = updateFixture(t); commitIntegration(f);
  fs.appendFileSync(path.join(f.root, changesFile), '\n// User edit preserving provenance.\n');
  const before = tree(path.join(f.root, '.github'));
  const check = f.run('check-project');
  assert.deepEqual(check.user_modified, [changesFile]);
  assert.deepEqual(check.recognized, [workflowFile]);
  assert.throws(() => f.run('install'), /user-modified known Git baseline/);
  assert.deepEqual(tree(path.join(f.root, '.github')), before);
});

test('forged provenance remains unrecognized even after committing it', t => {
  const f = updateFixture(t);
  f.write(changesFile, '// Generated from ecosystem-bot/actions/select-ecosystem-ci/changes.cjs; do not edit.\nuserOwned();\n');
  commitIntegration(f);
  const before = tree(path.join(f.root, '.github'));
  assert.deepEqual(f.run('check-project').unrecognized, [changesFile]);
  assert.throws(() => f.run('install'), /no exact managed-output proof/);
  assert.deepEqual(tree(path.join(f.root, '.github')), before);
});

test('unrecognized workflow content and invalid configuration preflight all writes', t => {
  const f = updateFixture(t);
  f.write(workflowFile, 'name: Authored workflow\n');
  const before = tree(path.join(f.root, '.github'));
  assert.deepEqual(f.run('check-project').unrecognized, [workflowFile]);
  assert.throws(() => f.run('install'), /nothing written/);
  f.config({ecosystem_bootstrap: 'invalid'});
  assert.throws(() => f.run('install'), /invalid ecosystem_bootstrap/);
  assert.deepEqual(tree(path.join(f.root, '.github')), before);
});

test('different security defaults never override an existing policy', t => {
  const f = updateFixture(t), security = path.join(f.root, '.github/SECURITY.md');
  const old = fs.readFileSync(security);
  fs.appendFileSync(path.join(f.b, 'resources/github/SECURITY.md.tpl'), '\nChanged default in B.\n');
  assert.deepEqual(f.run('check-project').preserved, ['.github/SECURITY.md']);
  f.run('install');
  assert.deepEqual(fs.readFileSync(security), old);
});

test('updates reject reference overlap, source/destination symlinks and hardlinks', t => {
  const f = updateFixture(t), outside = path.join(temporary, 'reference-alias');
  assert.throws(() => f.run('install', f.root), /overlap/);
  fs.symlinkSync(f.a, outside);
  assert.throws(() => f.run('install', outside), /symlink/);
  const reference = path.join(f.a, 'resources/github/tests.yml.tpl');
  const alias = path.join(temporary, 'hardlinked-reference');
  fs.linkSync(reference, alias);
  assert.throws(() => f.run('install'), /unaliased/); fs.unlinkSync(alias);
  const file = path.join(f.root, changesFile);
  fs.linkSync(file, alias);
  assert.throws(() => f.run('install'), /unaliased/); fs.unlinkSync(alias);
  const original = fs.readFileSync(file);
  fs.unlinkSync(file); fs.writeFileSync(alias, original); fs.symlinkSync(alias, file);
  assert.throws(() => f.run('install'), /symlink/);
  assert.deepEqual(fs.readFileSync(alias), original);
});

test('special permission bits on a recognized old file prevent all updates', t => {
  const f = updateFixture(t), file = path.join(f.root, changesFile), before = tree(path.join(f.root, '.github'));
  fs.chmodSync(file, 0o4644);
  assert.throws(() => f.run('install'), /unsafe special permissions/);
  assert.equal(fs.statSync(file).mode & 0o7777, 0o4644);
  assert.deepEqual(tree(path.join(f.root, '.github')), before);
});

test('late update failure restores originals, modes and unrelated files', t => {
  const f = updateFixture(t); f.write('.github/unrelated', 'keep\n');
  fs.chmodSync(path.join(f.root, changesFile), 0o444);
  const before = tree(path.join(f.root, '.github')), original = fs.linkSync; let calls = 0;
  const mocked = t.mock.method(fs, 'linkSync', (...args) => {
    if (++calls === 2) throw Object.assign(new Error('synthetic update ENOSPC'), {code: 'ENOSPC'});
    return original(...args);
  });
  assert.throws(() => f.run('install'), /synthetic update ENOSPC/);
  mocked.mock.restore();
  assert.deepEqual(tree(path.join(f.root, '.github')), before);
  assert.equal(fs.statSync(path.join(f.root, changesFile)).mode & 0o777, 0o444);
  assert.equal(fs.readdirSync(f.root).some(name => name.startsWith('.ecosystem-bot-install-')), false);
  assert.equal(f.run('install').updated.length, 2);
});

test('a capture failure reported after rename still restores the previous data', t => {
  const f = updateFixture(t), before = tree(path.join(f.root, '.github')), original = fs.renameSync;
  t.mock.method(fs, 'renameSync', (...args) => { original(...args); throw new Error('synthetic post-rename failure'); });
  assert.throws(() => f.run('install'), /post-rename failure/);
  assert.deepEqual(tree(path.join(f.root, '.github')), before);
});

test('a link failure reported after creation still rolls back the captured original', t => {
  const f = updateFixture(t), before = tree(path.join(f.root, '.github')), original = fs.linkSync; let failed = false;
  t.mock.method(fs, 'linkSync', (...args) => {
    const result = original(...args);
    if (!failed) { failed = true; throw new Error('synthetic post-link failure'); }
    return result;
  });
  assert.throws(() => f.run('install'), /post-link failure/);
  assert.deepEqual(tree(path.join(f.root, '.github')), before);
});

test('a concurrent edit at capture is preserved and stops the update', t => {
  const f = updateFixture(t), original = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    fs.appendFileSync(from, '\nConcurrent edit at capture\n');
    return original(from, to);
  });
  assert.throws(() => f.run('install'), /changed during update/);
  assert.ok(fs.readFileSync(path.join(f.root, changesFile), 'utf8').endsWith('Concurrent edit at capture\n'));
  assert.equal(f.run('check-project').status, 'different');
});

test('a symlink substituted at capture is restored without following or writing it', t => {
  const f = updateFixture(t), target = path.join(f.root, changesFile), original = fs.renameSync;
  const outside = path.join(temporary, 'concurrent-symlink-target'); fs.writeFileSync(outside, 'outside bytes\n');
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === target) { fs.unlinkSync(from); fs.symlinkSync(outside, from); }
    return original(from, to);
  });
  assert.throws(() => f.run('install'), /symlink/);
  assert.equal(fs.readlinkSync(target), outside);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'outside bytes\n');
});

test('a concurrent gap creation is not clobbered; the captured original remains recoverable', t => {
  const f = updateFixture(t), original = fs.linkSync, old = fs.readFileSync(path.join(f.root, changesFile));
  t.mock.method(fs, 'linkSync', (from, to) => {
    if (to === path.join(f.root, changesFile)) fs.writeFileSync(to, 'concurrent new file\n');
    return original(from, to);
  });
  assert.throws(() => f.run('install'), /incomplete rollback; inspect/);
  assert.equal(fs.readFileSync(path.join(f.root, changesFile), 'utf8'), 'concurrent new file\n');
  const stage = fs.readdirSync(f.root).find(name => name.startsWith('.ecosystem-bot-install-'));
  assert.deepEqual(fs.readFileSync(path.join(f.root, stage, '0.old')), old);
});

test('concurrent edits to newly installed B bytes retain both edited bytes and the old backup', t => {
  const f = updateFixture(t), original = fs.linkSync, old = fs.readFileSync(path.join(f.root, changesFile)); let calls = 0;
  t.mock.method(fs, 'linkSync', (...args) => {
    if (++calls === 2) {
      fs.writeFileSync(path.join(f.root, changesFile), 'user-edited B bytes\n');
      throw new Error('synthetic late update failure');
    }
    return original(...args);
  });
  assert.throws(() => f.run('install'), /incomplete rollback; inspect/);
  assert.equal(fs.readFileSync(path.join(f.root, changesFile), 'utf8'), 'user-edited B bytes\n');
  const stage = fs.readdirSync(f.root).find(name => name.startsWith('.ecosystem-bot-install-'));
  assert.deepEqual(fs.readFileSync(path.join(f.root, stage, '0.old')), old);
});

test('a user write after rollback byte inspection is never silently deleted', t => {
  const f = updateFixture(t), target = path.join(f.root, changesFile), old = fs.readFileSync(target);
  const link = fs.linkSync, open = fs.openSync, close = fs.closeSync, opened = new Map();
  let calls = 0, rollingBack = false, edited = false;
  t.mock.method(fs, 'linkSync', (...args) => {
    if (++calls === 2) { rollingBack = true; throw new Error('synthetic rollback trigger'); }
    return link(...args);
  });
  t.mock.method(fs, 'openSync', (file, ...args) => {
    const fd = open(file, ...args); opened.set(fd, String(file)); return fd;
  });
  t.mock.method(fs, 'closeSync', fd => {
    const file = opened.get(fd); opened.delete(fd); close(fd);
    if (rollingBack && !edited && (file === target || file?.endsWith('/0.installed'))) {
      edited = true;
      fs.writeFileSync(target, 'user write after inspection\n');
    }
  });
  assert.throws(() => f.run('install'), /incomplete rollback; inspect/);
  assert.equal(edited, true);
  assert.equal(fs.readFileSync(target, 'utf8'), 'user write after inspection\n');
  const stage = fs.readdirSync(f.root).find(name => name.startsWith('.ecosystem-bot-install-'));
  assert.deepEqual(fs.readFileSync(path.join(f.root, stage, '0.old')), old);
});

for (const input of ['manifest.json', 'ecosystem.github.vars.json']) test('input changes during update roll back GitHub files: ' + input, t => {
  const f = updateFixture(t), before = tree(path.join(f.root, '.github')), original = fs.linkSync; let changed = false;
  t.mock.method(fs, 'linkSync', (...args) => {
    const result = original(...args);
    if (!changed) { changed = true; fs.appendFileSync(path.join(f.root, input), '\n'); }
    return result;
  });
  assert.throws(() => f.run('install'), /changed during installation/);
  assert.deepEqual(tree(path.join(f.root, '.github')), before);
});

test('changed reference inputs stop an update and restore project data', t => {
  const f = updateFixture(t), before = tree(path.join(f.root, '.github')), original = fs.linkSync; let changed = false;
  t.mock.method(fs, 'linkSync', (...args) => {
    const result = original(...args);
    if (!changed) { changed = true; fs.appendFileSync(path.join(f.a, 'resources/github/tests.yml.tpl'), '\n# concurrent reference edit\n'); }
    return result;
  });
  assert.throws(() => f.run('install'), /distribution input changed/);
  assert.deepEqual(tree(path.join(f.root, '.github')), before);
});

test('installed update uses only public Engels and reference data, never old code or a build', t => {
  const f = updateFixture(t), bin = path.join(temporary, 'update-bin'); fs.mkdirSync(bin);
  const relocated = path.join(bin, 'engels'), marker = path.join(bin, 'unexpected-command');
  fs.copyFileSync(native, relocated); fs.chmodSync(relocated, 0o755);
  for (const name of ['marx', 'cmake', 'ninja', 'make', 'clang', 'clang++', 'curl', 'wget', 'git'])
    fs.writeFileSync(path.join(bin, name), '#!' + process.execPath + '\nrequire("node:fs").appendFileSync('
      + JSON.stringify(marker) + ', ' + JSON.stringify(name + '\n') + ');process.exit(89);\n', {mode: 0o755});
  fs.writeFileSync(path.join(f.a, 'tooling/project.cjs'), 'throw new Error("Previous installer must not execute");\n');
  const env = {...process.env, PATH: bin + path.delimiter + process.env.PATH,
    ECOSYSTEM_TEST_SOURCE: '/absent/source', ECOSYSTEM_TEMPLATE_ROOT: '/absent/templates'};
  const run = (mode, extra = []) => spawnSync(process.execPath, [path.join(f.b, 'tooling/deploy.cjs'), mode, f.root, relocated,
    '--previous', f.a, ...extra], {cwd: temporary, env, encoding: 'utf8'});
  const check = run('check-project'); assert.equal(check.status, 1, check.stderr);
  assert.equal(JSON.parse(check.stdout).recognized.length, 2);
  const installed = run('install'); assert.equal(installed.status, 0, installed.stderr);
  assert.equal(JSON.parse(installed.stdout).updated.length, 2);
  assert.equal(JSON.parse(run('install').stdout).status, 'current');
  assert.equal(run('check-project').status, 0);
  assert.notEqual(run('install', ['--force']).status, 0);
  assert.equal(fs.existsSync(marker), false);
});
