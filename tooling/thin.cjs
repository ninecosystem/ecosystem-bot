'use strict';
// Only the Bot writes the allowlisted caller file. Resolve native identity
// exclusively from public Engels output.
// usage: node thin.cjs install|check|render|migrate PROJECT ENGELS --workflow OWNER/REPO/.github/workflows/F.yml@SHA
//        [--repository-root DIR] [--output NAME.yml] [--events standard|dispatch]
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {render} = require('./project.cjs');

const header = '# Installed by ecosystem-bot (thin entrypoint); do not edit.';
const template = path.resolve(__dirname, '../resources/github/thin/ecosystem.yml.tpl');
const pinned = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml@[0-9a-f]{40}$/;
const probes = ['none', 'tampered-bundle', 'foreign-source', 'red-check'];

function fail(message) { throw new Error(message); }

function identity(project, engels) {
  // Resolve before changing directory: a relative path names the caller's file.
  const result = spawnSync(path.resolve(engels), ['report', 'matrix', '--json'], {cwd: project, encoding: 'utf8', maxBuffer: 4 << 20});
  if (result.error || result.status !== 0)
    fail('native project identity unavailable: ' + (result.error?.message || result.stderr || result.status));
  const matrix = JSON.parse(result.stdout);
  if (!matrix || typeof matrix.project !== 'string' || !/^[a-z][a-z0-9_]*$/.test(matrix.project))
    fail('invalid native project identity');
  return matrix.project;
}

function choices(project) {
  // Project-owned choices live beside the other GitHub variables.
  const file = path.join(project, 'ecosystem.github.vars.json');
  const values = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const apt = values.thin_apt_packages ?? '';
  const coverage = values.thin_coverage ?? false;
  if (typeof coverage !== 'boolean') fail('invalid thin_coverage');
  const red = values.thin_red_probe ?? '';
  // Pages: 'deploy' (reusable docs + Pages deployment), 'none' (the project
  // publishes no Pages) or unset (the legacy Pages workflow stays in place).
  const pages = values.thin_pages ?? 'legacy';
  if (!['deploy', 'none', 'legacy'].includes(pages)) fail('invalid thin_pages');
  // A standalone client builds the Ecosystem tool from a pinned commit of
  // another repository; inside the tool's own repository both stay unset.
  const toolRepository = values.thin_tool_repository ?? '';
  const toolSha = values.thin_tool_sha ?? '';
  if (typeof toolRepository !== 'string' || !/^(|[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.test(toolRepository))
    fail('invalid thin_tool_repository');
  if (typeof toolSha !== 'string' || !/^(|[0-9a-f]{40})$/.test(toolSha)) fail('invalid thin_tool_sha');
  if (Boolean(toolRepository) !== Boolean(toolSha)) fail('thin_tool_repository and thin_tool_sha go together');
  const codeqlUpload = values.thin_codeql_upload ?? 'always';
  if (!['always', 'never'].includes(codeqlUpload)) fail('invalid thin_codeql_upload');
  if (typeof apt !== 'string' || !/^[a-z0-9+.\- ]*$/.test(apt)) fail('invalid thin_apt_packages');
  if (typeof red !== 'string' || /[\x00-\x1f\x7f]/.test(red) || red.includes('{{')) fail('invalid thin_red_probe');
  return {apt, red, pages, coverage, toolRepository, toolSha, codeqlUpload};
}

function plan(projectArgument, engels, options) {
  const project = fs.realpathSync(projectArgument);
  const root = fs.realpathSync(options.repositoryRoot || project);
  if (project !== root && !project.startsWith(root + path.sep)) fail('project must be inside the repository root');
  if (!pinned.test(options.workflow || '')) fail('--workflow must be OWNER/REPO/.github/workflows/FILE.yml@<40-hex commit>');
  const output = options.output || 'ecosystem.yml';
  if (!/^[A-Za-z0-9_.-]+\.ya?ml$/.test(output)) fail('invalid --output');
  const events = options.events || 'standard';
  if (!['standard', 'dispatch'].includes(events)) fail('invalid --events');
  const name = identity(project, engels);
  const {apt, red, pages, coverage, toolRepository, toolSha, codeqlUpload} = choices(project);
  const consumers = JSON.stringify([{name: name.replace(/_/g, '-'), path: path.relative(root, project) || '.', apt, red_probe: red}]);
  const dispatch = events === 'dispatch';
  // A project nested in a larger repository reacts only to its own tree and
  // its own entrypoint; a standalone project reacts to every change.
  const nested = path.relative(root, project);
  const paths = nested
    ? `\n    paths:\n      - '${nested.split(path.sep).join('/')}/**'\n      - '.github/workflows/${output}'`
    : '';
  const bindings = {
    workflow_name: dispatch ? `Ecosystem pilot (${name})` : nested ? `Ecosystem (${name})` : 'Ecosystem',
    run_name: dispatch ? 'run-name: "Ecosystem at ${{ inputs.source_sha }} (probe: ${{ inputs.failure_probe }})"' : '',
    events: dispatch
      ? '  workflow_dispatch:\n    inputs:\n      source_sha:\n        description: Exact 40-character commit\n'
        + '        required: true\n        type: string\n      failure_probe:\n        type: choice\n'
        + `        default: none\n        options: [${probes.join(', ')}]`
      : `  push:\n    branches: [main, master]${paths}\n  pull_request:${paths}\n  schedule:\n    - cron: '23 4 * * 1'\n  workflow_dispatch:`,
    concurrency: dispatch ? ''
      : 'concurrency:\n  group: ecosystem-${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}\n'
        + "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}\n",
    bot_workflow: options.workflow,
    source_sha: dispatch ? '${{ inputs.source_sha }}' : '${{ github.event.pull_request.head.sha || github.sha }}',
    probe_input: dispatch ? '      failure-probe: ${{ inputs.failure_probe }}\n' : '',
    consumers,
    pages_job: pages === 'deploy'
      ? `  pages:\n    needs: ecosystem\n    permissions:\n      pages: write\n      id-token: write\n`
        + `    uses: ${options.workflow.replace(/\/[^/@]+\.ya?ml@/, '/bot-ecosystem-pages.yml@')}\n`
        + `    with:\n      source-sha: ${dispatch ? '${{ inputs.source_sha }}' : '${{ github.event.pull_request.head.sha || github.sha }}'}\n`
      : '',
    pages_input: (pages === 'deploy' ? '      pages: true\n' : '')
      + (coverage ? '      coverage: true\n' : '')
      + (toolRepository ? `      tool-repository: ${toolRepository}\n      tool-sha: ${toolSha}\n` : '')
      + (codeqlUpload === 'never' ? '      codeql-upload: never\n' : ''),
  };
  const contents = render(fs.readFileSync(template, 'utf8'), bindings).toString();
  if (!contents.startsWith(header)) fail('template lost its ownership header');
  return {target: path.join(root, '.github/workflows', output), contents, project: name, pages};
}

function integrate(mode, project, engels, options) {
  const {target, contents, project: name} = plan(project, engels, options);
  if (mode === 'render') return {status: 'rendered', project: name, target, contents};
  const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
  if (existing !== null && !existing.startsWith(header))
    return {status: 'conflict', project: name, target, reason: 'authored workflow is not Bot-owned; left unchanged'};
  if (existing === contents) return {status: 'current', project: name, target};
  if (mode === 'check') return {status: 'different', project: name, target};
  for (let dir = path.dirname(target); dir !== path.dirname(dir); dir = path.dirname(dir))
    if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) fail('unsafe symlinked destination: ' + dir);
  fs.mkdirSync(path.dirname(target), {recursive: true});
  fs.writeFileSync(target, contents);
  return {status: existing === null ? 'installed' : 'updated', project: name, target};
}

// Legacy full-copy files that the thin entrypoint replaces. SECURITY.md and
// renovate.json are not CI orchestration and stay Bot-installed resources.
const legacyChecks = ['.github/workflows/tests.yml', '.github/workflows/codeql.yml'];
const legacyPages = ['.github/workflows/html.yml'];
const legacyActions = '.github/actions/';

function migrate(projectArgument, engels, options) {
  const installed = integrate('install', projectArgument, engels, options);
  if (installed.status === 'conflict') return {...installed, retired: [], retained: []};
  const project = fs.realpathSync(projectArgument);
  const {pages} = plan(projectArgument, engels, options);
  // Only bytes Bot itself would have written (current or an explicit previous
  // distribution) are removed; anything else is reported and left alone.
  const legacy = require('./project.cjs').expected(project, engels, options.previous);
  const retire = new Set(legacyChecks);
  if (pages !== 'legacy') {
    for (const name of legacy.output.keys()) if (name.startsWith(legacyActions)) retire.add(name);
    for (const name of legacyPages) retire.add(name);
  }
  const retired = [], retained = [];
  for (const name of [...legacy.output.keys()].sort()) {
    const file = path.join(project, name);
    if (!fs.existsSync(file)) continue;
    if (fs.lstatSync(file).isSymbolicLink()) fail('unsafe symlinked legacy file: ' + name);
    const bytes = fs.readFileSync(file);
    const ours = bytes.equals(legacy.output.get(name)) || Boolean(legacy.previous?.get(name)?.equals(bytes));
    if (retire.has(name) && ours) { fs.unlinkSync(file); retired.push(name); }
    else if (retire.has(name)) retained.push({path: name, reason: 'modified; not written by Bot'});
    else retained.push({path: name, reason: name.startsWith('.github/workflows/') || name.startsWith(legacyActions)
      ? 'legacy Pages still active (set thin_pages)' : 'Bot resource, not CI orchestration'});
  }
  // Drop directories that the retirement emptied, deepest first.
  for (const dir of [...new Set(retired.map((name) => path.dirname(path.join(project, name))))].sort().reverse())
    for (let d = dir; d.startsWith(path.join(project, '.github') + path.sep) && fs.existsSync(d) && !fs.readdirSync(d).length; d = path.dirname(d))
      fs.rmdirSync(d);
  return {...installed, retired, retained};
}

module.exports = {header, plan, integrate, migrate};

if (require.main === module) {
  const [mode, project, engels, ...rest] = process.argv.slice(2);
  const options = {};
  const names = {'--workflow': 'workflow', '--repository-root': 'repositoryRoot', '--output': 'output', '--events': 'events',
    '--previous': 'previous'};
  for (let i = 0; i < rest.length; i += 2) {
    if (!names[rest[i]] || rest[i + 1] === undefined) fail('unknown or incomplete option: ' + rest[i]);
    options[names[rest[i]]] = rest[i + 1];
  }
  if (!['install', 'check', 'render', 'migrate'].includes(mode) || !project || !engels)
    fail('usage: thin.cjs install|check|render|migrate PROJECT ENGELS --workflow REF [--repository-root DIR] [--output NAME]'
      + ' [--events standard|dispatch] [--previous BOT_DISTRIBUTION]');
  const result = mode === 'migrate' ? migrate(project, engels, options) : integrate(mode, project, engels, options);
  if (mode === 'render') process.stdout.write(result.contents);
  else process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  process.exitCode = ['conflict', 'different'].includes(result.status) ? 1 : 0;
}
