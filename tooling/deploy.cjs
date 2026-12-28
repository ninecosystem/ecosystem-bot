'use strict';
// Produce Marx's self-contained deployment assets, never a second maintained implementation.
const fs = require('node:fs');
const path = require('node:path');

const files = [
  'select-ecosystem-ci/changes.cjs',
  'select-ecosystem-ci/evidence.cjs',
  'select-ecosystem-ci/action.yml.tpl',
  'publish-ecosystem-report/diagnostics.cjs',
  'publish-ecosystem-report/action.yml.tpl',
  'setup-ecosystem/action.yml.tpl',
  'run-ecosystem-stage/action.yml.tpl',
];
const source = path.resolve(__dirname, '../actions');
const fixtures = [
  'ci_change_cases.cjs', 'ci_evidence_cases.cjs',
  'ci_evidence_fixtures.cjs', 'ci_publication_cases.cjs',
  'ci_codeql_delta_cases.cjs', 'ci_checks_delta_cases.cjs', 'ci_diagnostics_cases.cjs', 'run.cjs',
];
const resources = [
  ['tests.yml.tpl', 'assets/templates/tracked/.github/workflows/tests.yml.tpl'],
  ['codeql.yml.tpl', 'assets/templates/tracked/.github/workflows/codeql.yml.tpl'],
  ['html.yml.tpl', 'assets/templates/tracked/.github/workflows/html.yml.tpl'],
  ['SECURITY.md.tpl', 'assets/templates/tracked/.github/SECURITY.md.tpl'],
  ['renovate.json', 'assets/templates/.github/renovate.json'],
];

function actionContents(file, contents = fs.readFileSync(path.join(source, file), 'utf8')) {
  const prefix = file.endsWith('.cjs') ? '// ' : '# ';
  return `${prefix}Generated from ecosystem-bot/actions/${file}; do not edit.\n`
    + contents;
}

function deployment() {
  const actions = files.map(file => {
    return ['assets/templates/bot/.github/actions/' + (file.endsWith('.tpl') ? file : file + '.tpl'), actionContents(file)];
  });
  return actions.concat(fixtures.map(file => ['assets/dataset/test/bot/' + file,
    `// Generated from ecosystem-bot/tests/${file}; do not edit.\n` + fs.readFileSync(path.resolve(__dirname, '../tests', file), 'utf8')]),
  resources.map(([name, destination]) => [destination,
    fs.readFileSync(path.resolve(__dirname, '../resources/github', name), 'utf8')]));
}

module.exports = {deployment, files, actionContents};

if (require.main === module) {
  const [mode, target, ...arguments_] = process.argv.slice(2);
  if (['package', 'install', 'check-project'].includes(mode)) {
    const project = require('./project.cjs');
    let previous;
    const position = arguments_.indexOf('--previous');
    if (position >= 0 && mode !== 'package' && arguments_[position + 1] && !arguments_[position + 1].startsWith('--'))
      previous = arguments_.splice(position, 2)[1];
    if (!target || arguments_.length > 1 || arguments_.some(value => value.startsWith('--')) || (mode === 'package' && !arguments_.length))
      throw new Error('usage: deploy.cjs package RESOURCE_DIRECTORY OUTPUT_DIRECTORY | install|check-project PROJECT_DIRECTORY [ENGELS_BINARY] [--previous TRUSTED_BOT_DIRECTORY]');
    const result = mode === 'package' ? project.packageBot(target, arguments_[0])
      : project.integrate(mode, target, arguments_[0] || process.env.ENGELS_BINARY || 'engels', previous);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    process.exitCode = result.status === 'different' ? 1 : 0;
  } else {
    if (!['write', 'check'].includes(mode) || !target || process.argv.length !== 4)
      throw new Error('usage: node tooling/deploy.cjs write|check ECOSYSTEM_SOURCE_DIRECTORY');
    const destination = path.resolve(target);
    for (const [file, contents] of deployment()) {
      const output = path.join(destination, file);
      if (mode === 'check') {
        if (fs.readFileSync(output, 'utf8') !== contents) throw new Error(`stale Bot deployment: ${output}`);
      } else {
        fs.mkdirSync(path.dirname(output), {recursive: true});
        fs.writeFileSync(output, contents);
      }
    }
  }
}
