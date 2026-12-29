# Ecosystem-Bot

The Bot connects GitHub events to [Ecosystem](https://github.com/ninecosystem/ecosystem).
It selects checks, runs native commands, validates execution evidence and
reports results. Marx and Engels own the build and verification rules.

## Use the reusable workflow

The CI workflow builds one tool prefix from a complete Marx handoff. Consumers
check the archive inventory, tool revision, workflow revision and run identity
before using the prefix. See `.github/workflows/fixtures.yml` for two native
consumers and `.github/workflows/integration.yml` for pinned cross-repository
builds, SDK relocation and local release verification.

Use Node.js 20 or newer. From this checkout, set `project` to an absolute
project directory and `ENGELS_BINARY` to the public Engels executable.
For an external consumer, set `thin_tool_repository` and `thin_tool_sha` in
its `ecosystem.github.vars.json` to the native source repository and full
commit ID. Set `thin_pages` to `none` for a project without Pages.
Set `thin_pages` to `deploy` to publish a successful default-branch push.
Set `thin_coverage` to `true` to run `engels check coverage` after native
checks and save the reports as workflow evidence. Only exit code 3 marks
coverage as unsupported.

```sh
ref="ninecosystem/ecosystem-bot/.github/workflows/bot-ecosystem-ci.yml@$(git rev-parse HEAD)"
node tooling/thin.cjs install "$project" "$ENGELS_BINARY" --workflow "$ref"
node tooling/thin.cjs check "$project" "$ENGELS_BINARY" --workflow "$ref"
```

Use a reviewed Bot revision available on GitHub. Review the generated
entrypoint before committing. The installer preserves authored workflows.

## Develop and test

Build the Ecosystem debug developer project with tests enabled. Set
`ECOSYSTEM_TEST_SOURCE` to its absolute source directory. Use Linux with
Git, Python 3, CMake and LLVM 23. The test host provides native rendering
for comparison with the installed Bot package.

```sh
d="$ECOSYSTEM_TEST_SOURCE/.ecosystem/build/project/desktop/debug/default"
export ENGELS_BINARY="$d/engels" MARX_BINARY="$d/marx" ECOSYSTEM_TEST_HOST="$d/core__core__tests"
node tooling/deploy.cjs check "$ECOSYSTEM_TEST_SOURCE"
npm test -- "$ECOSYSTEM_TEST_SOURCE" "$ENGELS_BINARY"
node --test tests/installer_tests.cjs tests/thin_tests.cjs tests/reusable_tests.cjs tests/bundle_scripts_tests.cjs
```

Edit action code under `actions`, templates under `resources/github` and
the corresponding tests under `tests`. To refresh the self-contained files
that ship with Marx, run `node tooling/deploy.cjs write "$ECOSYSTEM_TEST_SOURCE"`
and review the generated changes in Ecosystem.
