'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const evidence = require(path.resolve(process.argv[2]));
const changes = require(path.join(path.dirname(path.resolve(process.argv[2])), 'changes.cjs'));
const engels = path.resolve(process.argv[3]);
// Explicit synthetic identity for transport-only fixtures; never runner acceptance.
const runtime = {known: true, image: 'fixture-reviewed-image', node: process.version, architecture: process.arch,
  configuration: {'.clang-format': 'absent', '.clang-tidy': 'absent'}, build_environment: {},
  tools: Object.fromEntries(['clang', 'clang++', 'cmake', 'ctest', 'clang-tidy', 'clang-format', 'llvm-cov', 'llvm-profdata'].map(name => [name, 'reviewed'])), dependencies: evidence.hash('fixture-sdk')};

function coverageFixture(root) {
  // Explicit transport data, not measured coverage or a copy of the native renderer.
  const metrics = {
    lines: {count: 10, covered: 7, percent: 70}, functions: {count: 2, covered: 1, percent: 50},
    branches: {count: 2, covered: 1, percent: 50}, regions: {count: 4, covered: 3, percent: 75},
  };
  const native = 'llvm/coverage/src/main.cpp.html';
  const summary = {status: 'available', totals: metrics,
    files: [{path: 'src/main.cpp', html: native, metrics}],
    functions: [{name: 'covered()', path: 'src/main.cpp', line: 1, count: 4, html: native + '#L1'},
      {name: 'uncovered()', path: 'src/main.cpp', line: 2, count: 0, html: native + '#L2'}]};
  const files = {
    'index.html': '<!doctype html><html><body>Synthetic coverage fixture: 70.0%</body></html>',
    'summary.json': JSON.stringify(summary), 'coverage.css': '/* Synthetic fixture stylesheet. */',
    'coverage.js': '// Synthetic fixture script.\n', 'llvm/index.html': '<html>LLVM fixture index</html>',
    [native]: '<html><body><a id="L1">executed</a><a id="L2">unexecuted</a></body></html>',
  };
  // Use only the existing Python standard-library ZIP dependency. Fixed metadata
  // and stored members avoid wall-clock and compression-dependent fixture bytes.
  const archive = execFileSync('python3', ['-c', `
import io,json,sys,zipfile
output = io.BytesIO()
with zipfile.ZipFile(output, 'w', zipfile.ZIP_STORED) as archive:
    for name, data in json.load(sys.stdin).items():
        entry = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
        entry.create_system = 3
        entry.external_attr = 0o100644 << 16
        archive.writestr(entry, data)
sys.stdout.buffer.write(output.getvalue())
`], {input: JSON.stringify(files)});
  return {report: JSON.stringify({type: 'llvm.coverage.json.export', version: '2.0.1',
    data: [{files: [{filename: path.join(root, 'src/main.cpp'), summary: metrics}], totals: metrics}]}), archive};
}

function fixture(t, delta = 'source', prepare = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ecosystem-ci-evidence-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'commit.gpgsign=false', ...args], {encoding: 'utf8'}).trim();
  const write = (name, data) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), {recursive: true});
    fs.writeFileSync(path.join(root, name), data);
  };
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  write('manifest.json', JSON.stringify({id: 'fixture', description: 'Evidence fixture.', facade: 'app:main',
    artifacts: [{id: 'app:main', kind: 'exe', root: 'app', owns: [], entry: 'src/main.cpp'}]}));
  write('ecosystem.github.vars.json', '{"ecosystem_bootstrap":"checkout"}');
  write('.github/workflows/tests.yml', 'checks policy');
  write('.github/workflows/codeql.yml', 'codeql policy');
  write('.gitignore', '.ecosystem/\n');
  write('app/src/main.cpp', 'int main() { return 0; }\n');
  prepare({root, write, git});
  git('add', '.'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  if (typeof delta === 'function') delta({root, write, git});
  else if (delta === 'docs') write('docs/guide.md', '# Guide\n');
  else if (delta !== 'empty') write('app/src/main.cpp', 'int main() { return 1; }\n');
  git('add', '.'); git('commit', '--allow-empty', '-qm', 'feature');
  const head = git('rev-parse', 'HEAD');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const tested = git('commit-tree', tree, '-p', base, '-p', head, '-m', 'test merge');
  git('checkout', '-q', '--detach', tested);
  const repository = {id: 7, full_name: 'owner/project', default_branch: 'main'};
  const pr = {number: 42, head: {sha: head, repo: repository}, base: {sha: base, ref: 'main', repo: repository}};
  const outputs = {};
  const notices = [];
  const core = {setOutput: (key, value) => { outputs[key] = value; }, notice: m => notices.push(m), info: m => notices.push(m)};
  const runs = {};
  const github = {rest: {actions: {getWorkflowRun: async ({run_id}) => ({data: runs[run_id]})}}};
  const context = {repo: {owner: 'owner', repo: 'project'}, sha: tested, eventName: 'pull_request',
    ref: 'refs/pull/42/merge', payload: {repository, pull_request: pr}};
  function selection(selected = context) {
    const input = changes.resolve({root, context: selected});
    write('.ecosystem/github/changes.json', JSON.stringify(input));
    const report = changes.inspect({root, binary: engels});
    write('.ecosystem/github/classification.json', JSON.stringify(report));
    return {input, report};
  }
  selection();
  async function record(kind = 'checks', overrides = {}, identity = runtime, populate = true, produce = evidence.record) {
    delete outputs.name; delete outputs.directory;
    const runId = kind === 'checks' ? 101 : 202;
    runs[runId] = {id: runId, run_attempt: 1, workflow_id: runId + 1000,
      path: `.github/workflows/${kind === 'checks' ? 'tests' : 'codeql'}.yml`,
      repository, head_sha: context.eventName === 'pull_request' ? head : context.sha,
      event: context.eventName, pull_requests: context.payload.pull_request ? [pr] : [], status: 'completed', conclusion: 'success'};
    const env = {EVIDENCE_KIND: kind, VERIFICATION_SCOPE: 'full', TOOL_SOURCE_ROOT: root, ENGELS_BINARY: engels, GITHUB_RUN_ATTEMPT: '1',
      CODEQL_INIT_STATUS: 'success', CODEQL_ANALYZE_STATUS: 'success'};
    for (const prefix of ['CHECK', 'COVERAGE', 'REPOSITORY', 'CODEQL_BUILD']) {
      env[prefix + '_OUTCOME'] = 'success'; env[prefix + '_STATUS'] = 'passed'; env[prefix + '_EXIT_CODE'] = '0';
    }
    Object.assign(env, overrides);
    if (populate) for (const name of evidence.fileNames(kind, env.COVERAGE_STATUS, env.VERIFICATION_SCOPE === 'delta' ? 'delta' : 'full').filter(name => !name.startsWith('github/selection/')))
      if (!(kind === 'checks' && env.VERIFICATION_SCOPE === 'delta' && fs.existsSync(path.join(root, '.ecosystem', name))))
        write('.ecosystem/' + name, 'native evidence\n');
    if (populate && kind === 'checks' && env.VERIFICATION_SCOPE !== 'delta' && env.COVERAGE_STATUS === 'passed') {
      const coverage = coverageFixture(root);
      write('.ecosystem/reports/coverage.json', coverage.report);
      write('.ecosystem/reports/coverage.zip', coverage.archive);
    }
    await produce({github, core, context: {...context, runId}, env, root,
      ...(identity === 'default' ? {} : {runtime: identity})});
    if (!outputs.directory) return null;
    return JSON.parse(fs.readFileSync(path.join(outputs.directory, 'receipt.json')));
  }
  return {root, git, write, base, head, tree, tested, pr, repository, outputs, notices, core, github, runs, record, selection, record_context: context};
}

async function consumerFixture(t, strategy = 'squash', identity = runtime, checks = {}) {
  const f = fixture(t, checks.VERIFICATION_SCOPE === 'delta' ? 'docs' : 'source');
  const recorded = await f.record('checks', checks, identity); await f.record('codeql', {}, identity);
  const executionRuntime = recorded.environment;
  const target = f.git('commit-tree', f.tree, '-p', f.base,
    ...(strategy === 'merge' ? ['-p', f.head] : []), '-m', strategy + ' result');
  f.git('checkout', '-q', '--detach', target);
  const context = {repo: {owner: 'owner', repo: 'project'}, runId: 999,
    sha: target, ref: 'refs/heads/main', eventName: 'push', payload: {repository: f.repository}};
  const pr = {...f.pr, merged: true, merged_at: '2026-09-27T00:00:00Z', merge_commit_sha: target};
  const state = {associated: [pr], pr, jobs: {}, artifacts: {}, archives: {}, calls: [], runs: f.runs};
  const directoryFor = kind => path.join(f.root, '.ecosystem/github/evidence', kind === 'checks' ? recorded.kind : kind);
  function repack(kind, runId = kind === 'checks' ? 101 : 202, id = kind === 'checks' ? 303 : 404) {
    const directory = directoryFor(kind);
    const zip = path.join(f.root, '.ecosystem', kind + '.zip');
    execFileSync('python3', ['-c',
      'import pathlib,sys,zipfile\nr=pathlib.Path(sys.argv[1])\nwith zipfile.ZipFile(sys.argv[2],"w") as z:\n for p in r.rglob("*"):\n  if p.is_file(): z.write(p,p.relative_to(r))',
      directory, zip]);
    const data = fs.readFileSync(zip);
    const run = f.runs[runId];
    state.archives[id] = data;
    state.artifacts[id] = {id, name: evidence.artifactName(kind, run.id, run.run_attempt),
      expired: false, expires_at: '2100-01-01T00:00:00Z', size_in_bytes: data.length,
      digest: 'sha256:' + evidence.hash(data), workflow_run: {id: run.id, repository_id: 7, head_sha: run.head_sha}};
  }
  function changeReceipt(kind, change) {
    const file = path.join(directoryFor(kind), 'receipt.json');
    const receipt = JSON.parse(fs.readFileSync(file));
    change(receipt);
    fs.writeFileSync(file, JSON.stringify(receipt));
    repack(kind);
  }
  function changeSelection(kind, change) {
    const name = `github/selection/${kind}.json`;
    const file = path.join(directoryFor(kind), name);
    const value = JSON.parse(fs.readFileSync(file));
    change(value);
    const data = JSON.stringify(value) + '\n';
    fs.writeFileSync(file, data);
    changeReceipt(kind, receipt => { receipt.files[name] = {bytes: Buffer.byteLength(data), sha256: evidence.hash(data)}; });
  }
  for (const kind of ['checks', 'codeql']) {
    const run = f.runs[kind === 'checks' ? 101 : 202];
    const name = kind === 'checks' ? 'checks' : 'analyze (cpp)';
    state.jobs[run.id] = ['select', name].map(job => ({name: job, run_id: run.id, status: 'completed', conclusion: 'success',
      steps: [kind === 'checks' ? 'Enforce required result' : 'Enforce CodeQL result',
        'Record reusable verification', 'Upload verification evidence'].map(step => ({name: step, status: 'completed', conclusion: 'success'}))}));
    repack(kind);
  }
  f.github.request = async (route, params) => {
    state.calls.push([route, params]);
    if (state.hook) state.hook(route, params);
    if (state.response) {
      const data = state.response(route, params);
      if (data !== undefined) return {data: structuredClone(data)};
    }
    let data;
    if (route.endsWith('/commits/{commit_sha}/pulls')) data = state.associated;
    else if (route.endsWith('/pulls/{pull_number}')) data = state.pr;
    else if (route.endsWith('/workflows/{workflow_id}/runs'))
      data = {workflow_runs: [f.runs[params.workflow_id === 'tests.yml' ? 101 : 202]]};
    else if (route.endsWith('/attempts/{attempt_number}/jobs')) {
      assert.equal(params.attempt_number, f.runs[params.run_id].run_attempt);
      data = {jobs: state.jobs[params.run_id]};
    } else if (route.endsWith('/runs/{run_id}/artifacts'))
      data = {artifacts: Object.values(state.artifacts).filter(a => a.workflow_run.id === params.run_id)};
    else if (route.endsWith('/runs/{run_id}')) data = f.runs[params.run_id];
    else if (route.endsWith('/artifacts/{artifact_id}')) data = state.artifacts[params.artifact_id];
    else if (route.endsWith('/{archive_format}')) data = state.archives[params.artifact_id];
    else if (route.endsWith('/git/commits/{commit_sha}')) data = {
      sha: params.commit_sha, tree: {sha: f.git('rev-parse', params.commit_sha + '^{tree}')},
      parents: f.git('show', '-s', '--format=%P', params.commit_sha).split(' ').map(sha => ({sha})),
    };
    else throw new Error('Unexpected API route: ' + route);
    return {data: structuredClone(data)};
  };
  const select = async (kind = 'checks', scope = 'full', identity = executionRuntime) => evidence.select({github: f.github, context,
    core: f.core, root: f.root, runtime: identity, env: {BASE_SCOPE: scope, EVIDENCE_KIND: kind, ENGELS_BINARY: engels}});
  return {...f, state, context, repack, changeReceipt, changeSelection, select, runtime: executionRuntime};
}

module.exports = {fixture, consumerFixture, coverageFixture, evidence};
