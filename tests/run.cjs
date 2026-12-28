'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const [project, binary, generated] = process.argv.slice(2);
if (!project || !binary || ![4, 5].includes(process.argv.length))
  throw new Error('usage: node run.cjs ECOSYSTEM_SOURCE_DIRECTORY CURRENT_ENGELS_BINARY [GENERATED_MODULE_DIRECTORY]');
const ecosystem = fs.realpathSync(project);
const engels = fs.realpathSync(binary);
const actions = path.resolve(__dirname, '../actions');
const modules = process.argv.length === 5 ? fs.realpathSync(generated) : null;
const changes = modules ? path.join(modules, 'changes.cjs') : path.join(actions, 'select-ecosystem-ci/changes.cjs');
const evidence = modules ? path.join(modules, 'evidence.cjs') : path.join(actions, 'select-ecosystem-ci/evidence.cjs');
const diagnostics = modules ? path.join(modules, 'diagnostics.cjs') : path.join(actions, 'publish-ecosystem-report/diagnostics.cjs');
const common = [engels];
const cases = [
  ['ci_change_cases.cjs', changes, ...common],
  ['ci_evidence_cases.cjs', evidence, ...common],
  ['ci_codeql_delta_cases.cjs', evidence, ...common],
  ['ci_checks_delta_cases.cjs', evidence, ...common, ...(modules ? [path.join(modules, 'tests.yml')] : [])],
  ['ci_publication_cases.cjs', evidence, ...common],
  ['ci_diagnostics_cases.cjs', diagnostics, evidence, engels],
];
// Producer freshness is a source-package check; consumers verify their shipped modules.
if (!modules) cases.push(['deployment_tests.cjs']);
for (const [fixture, ...args] of cases) {
  const result = spawnSync(process.execPath, [path.join(__dirname, fixture), ...args], {
    env: {...process.env, ECOSYSTEM_TEST_SOURCE: ecosystem}, stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
