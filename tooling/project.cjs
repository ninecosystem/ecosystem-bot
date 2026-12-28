'use strict';
// Project installation only. Native intent and policy are obtained through Engels.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {files, actionContents} = require('./deploy.cjs');

const resources = ['tests.yml.tpl', 'codeql.yml.tpl', 'html.yml.tpl', 'SECURITY.md.tpl', 'renovate.json'];
const localSetup = './.github/actions/setup-ecosystem';
const defaults = {
  ecosystem_bootstrap: 'repository', ecosystem_repository: '', ecosystem_ref: '', ecosystem_source_path: '.',
  ecosystem_setup_action: localSetup, ecosystem_build_parallelism: '2', sphinx_theme: 'sphinx_rtd_theme',
  sphinx_theme_package: 'sphinx-rtd-theme', checkout_action: 'actions/checkout@v4',
  install_qt_action: 'jurplel/install-qt-action@48d3ad6db93f3627c8ee7a0454bc6f3744f7e730',
  github_script_action: 'actions/github-script@v7', codeql_action_ref: 'v3',
  upload_artifact_action: 'actions/upload-artifact@v4', download_artifact_action: 'actions/download-artifact@v4',
  configure_pages_action: 'actions/configure-pages@v5', upload_pages_artifact_action: 'actions/upload-pages-artifact@v3',
  deploy_pages_action: 'actions/deploy-pages@v4',
};
function requireValue(ok, message) { if (!ok) throw new Error(message); }
function checkedPath(value) {
  requireValue(typeof value === 'string' && value && !value.includes('\\') && !/[\x00-\x1f\x7f]/.test(value)
    && !value.split('/').includes('..'), 'unsafe path: ' + value);
  const absolute = path.resolve(value);
  let current = path.parse(absolute).root;
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try { requireValue(!fs.lstatSync(current).isSymbolicLink(), 'symlink path: ' + current); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return absolute;
}
function read(file) {
  checkedPath(file);
  const initial = fs.lstatSync(file);
  requireValue(initial.isFile() && initial.nlink === 1 && initial.size <= 4 * 1024 * 1024,
    'expected bounded, unaliased regular file: ' + file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    requireValue(info.isFile() && info.nlink === 1 && info.size <= 4 * 1024 * 1024
      && info.ino === initial.ino && info.dev === initial.dev,
      'expected bounded, unaliased regular file: ' + file);
    const data = Buffer.alloc(info.size + 1);
    let size = 0;
    while (size < data.length) {
      const count = fs.readSync(fd, data, size, data.length - size, size);
      if (!count) break;
      size += count;
    }
    requireValue(size === info.size && fs.fstatSync(fd).size === info.size, 'file changed while reading: ' + file);
    return data.subarray(0, size);
  } finally { fs.closeSync(fd); }
}
function text(file) { return new TextDecoder('utf-8', {fatal: true}).decode(read(file)); }
function exists(file) {
  try { fs.lstatSync(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function configuration(root) {
  const file = path.join(root, 'ecosystem.github.vars.json');
  const raw = exists(file) ? text(file) : null;
  const supplied = raw === null ? {} : JSON.parse(raw);
  requireValue(supplied && typeof supplied === 'object' && !Array.isArray(supplied), 'GitHub configuration must be an object');
  const values = {...defaults};
  for (const key of Object.keys(defaults)) {
    if (Object.hasOwn(supplied, key)) values[key] = supplied[key];
    requireValue(typeof values[key] === 'string' && !/[\x00-\x1f\x7f]/.test(values[key])
      && !values[key].includes('{{'), 'invalid literal GitHub configuration: ' + key);
    if (!['ecosystem_repository', 'ecosystem_ref'].includes(key)) requireValue(values[key], 'empty GitHub configuration: ' + key);
  }
  requireValue(['checkout', 'repository'].includes(values.ecosystem_bootstrap), 'invalid ecosystem_bootstrap');
  requireValue(Boolean(values.ecosystem_repository) === Boolean(values.ecosystem_ref), 'repository and ref must be configured together');
  requireValue(values.ecosystem_bootstrap !== 'checkout' || !values.ecosystem_repository,
    'checkout bootstrap cannot specify repository/ref');
  requireValue(!path.isAbsolute(values.ecosystem_source_path) && !/[:\\]/.test(values.ecosystem_source_path)
    && !values.ecosystem_source_path.split('/').includes('..'), 'unsafe ecosystem_source_path');
  requireValue(/^[1-9][0-9]*$/.test(values.ecosystem_build_parallelism), 'invalid ecosystem_build_parallelism');
  for (const key of Object.keys(values).filter(key => key.endsWith('_action'))) {
    const value = values[key];
    const local = value.startsWith('./') && value.slice(2).split('/').every(p => /^[A-Za-z0-9_.-]+$/.test(p) && p !== '.' && p !== '..');
    requireValue(local || /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+@[A-Za-z0-9_./-]+$/.test(value), 'invalid action reference: ' + key);
  }
  requireValue(/^[A-Za-z0-9_./-]+$/.test(values.codeql_action_ref), 'invalid codeql_action_ref');
  requireValue(/^[A-Za-z0-9_.-]+$/.test(values.sphinx_theme)
    && /^[A-Za-z0-9_.-]+(?:\[[A-Za-z0-9_,.-]+\])?(?:[<>=!~][A-Za-z0-9_.+<>=!~*,\-]+)?$/.test(values.sphinx_theme_package),
  'invalid Sphinx configuration');
  return {values, raw};
}
function render(contents, bindings) {
  // One pass: never reinterpret a replacement value or a literal GitHub expression.
  const output = contents.replace(/(?<!\$)\{\{([^{}]+)\}\}/g, (match, name) => {
    requireValue(Object.hasOwn(bindings, name), 'unresolved template binding: ' + name);
    return bindings[name];
  });
  requireValue(!/(?<!\$)\{\{/.test(output), 'unresolved template binding');
  return Buffer.from(output);
}
function expected(root, binary, previousDirectory) {
  root = checkedPath(root);
  requireValue(fs.statSync(root).isDirectory(), 'project must be a directory');
  const manifest = read(path.join(root, 'manifest.json'));
  const {values, raw} = configuration(root);
  const result = spawnSync(binary, ['report', 'matrix', '--json'], {cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024});
  requireValue(!result.error && result.status === 0, 'native project identity unavailable: ' + (result.error?.message || result.stderr || result.status));
  const matrix = JSON.parse(result.stdout);
  requireValue(matrix && typeof matrix.project === 'string' && /^[a-z][a-z0-9_]*$/.test(matrix.project)
    && typeof matrix.facade_entry === 'string' && /^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$/.test(matrix.facade_entry)
    && Array.isArray(matrix.artifacts) && matrix.artifacts.some(a => a && a.ref === matrix.facade_entry && typeof a.kind === 'string'),
  'invalid native project identity');
  const inputs = [];
  const stable = () => {
    requireValue(read(path.join(root, 'manifest.json')).equals(manifest), 'project intent changed during installation');
    const file = path.join(root, 'ecosystem.github.vars.json');
    requireValue((exists(file) ? text(file) : null) === raw, 'GitHub configuration changed during installation');
    for (const [input, bytes] of inputs)
      requireValue(read(input).equals(bytes), 'distribution input changed during installation: ' + input);
  };
  stable();
  const bindings = {...values, project_id: matrix.project,
    github_matrix_language: '${{ matrix.language }}', github_coverage_enabled: "${{ steps.coverage.outputs.status == 'passed' }}",
    github_page_url: '${{ steps.deployment.outputs.page_url }}'};
  for (const name of ['ecosystem_bootstrap', 'ecosystem_repository', 'ecosystem_ref', 'ecosystem_source_path'])
    bindings[name] = JSON.stringify(values[name]);
  const from = directory => {
    const input = name => {
      const file = path.join(directory, name), bytes = read(file);
      inputs.push([file, bytes]);
      return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    };
    const output = new Map();
    for (const file of files) {
      if (file === 'setup-ecosystem/action.yml.tpl' && values.ecosystem_setup_action !== localSetup) continue;
      output.set('.github/actions/' + file.replace(/\.tpl$/, ''),
        render(actionContents(file, input('actions/' + file)), bindings));
    }
    for (const name of resources) {
      const target = name === 'SECURITY.md.tpl' ? '.github/SECURITY.md'
        : name === 'renovate.json' ? '.github/renovate.json' : '.github/workflows/' + name.replace(/\.tpl$/, '');
      output.set(target, render(input('resources/github/' + name), bindings));
    }
    return output;
  };
  const output = from(path.resolve(__dirname, '..'));
  const reference = previousDirectory ? checkedPath(previousDirectory) : null;
  if (reference) requireValue(reference !== root && !reference.startsWith(root + path.sep) && !root.startsWith(reference + path.sep),
    'previous distribution must not overlap the managed project');
  // Read trusted, explicitly supplied resource data; never execute the previous installer.
  const previous = reference ? from(reference) : null;
  stable();
  return {root, output, previous, reference, stable, project: matrix.project};
}
function knownGitBase(plan, name) {
  // Diagnostic only. Git tracking never authorizes replacement or fetches objects.
  const result = spawnSync('git', ['--no-lazy-fetch', '--no-optional-locks', '--no-pager', '--no-replace-objects',
    '-c', 'core.fsmonitor=false', 'show', 'HEAD:./' + name], {cwd: plan.root, maxBuffer: 4 * 1024 * 1024, timeout: 5000,
    env: {...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0'}});
  return !result.error && result.status === 0 && [plan.output.get(name), plan.previous?.get(name)]
    .some(bytes => bytes && bytes.equals(result.stdout));
}
function snapshot(file) {
  const info = fs.lstatSync(file), bytes = read(file), after = fs.lstatSync(file);
  requireValue(info.ino === after.ino && info.dev === after.dev && info.mode === after.mode, 'file changed while inspecting: ' + file);
  return {ino: info.ino, dev: info.dev, mode: info.mode, bytes};
}
function unchanged(file, before) {
  const now = snapshot(file);
  requireValue(now.ino === before.ino && now.dev === before.dev && now.mode === before.mode && now.bytes.equals(before.bytes),
    'managed file changed during update: ' + file);
}
function inspect(plan, originals = new Map()) {
  const missing = [], modified = [], preserved = [], matched = [], recognized = [], user_modified = [], unrecognized = [];
  for (const [name, contents] of plan.output) {
    const file = checkedPath(path.join(plan.root, name));
    if (!exists(file)) missing.push(name);
    else {
      const old = snapshot(file);
      if (old.bytes.equals(contents)) matched.push(name);
      else if (name === '.github/SECURITY.md') preserved.push(name);
      else if (plan.previous?.get(name)?.equals(old.bytes)) {
        requireValue(!(old.mode & 0o7000), 'unsafe special permissions: ' + file);
        recognized.push(name);
        originals.set(name, old);
      } else {
        modified.push(name);
        (knownGitBase(plan, name) ? user_modified : unrecognized).push(name);
      }
    }
  }
  return {missing, modified, preserved, matched, recognized, user_modified, unrecognized};
}
function integrate(mode, root, binary, previousDirectory) {
  requireValue(['install', 'check-project'].includes(mode), 'invalid project operation');
  const plan = expected(root, binary, previousDirectory), originals = new Map();
  const before = inspect(plan, originals);
  plan.stable();
  const identity = {project: plan.project, previous: plan.reference};
  if (mode === 'check-project') return {status: before.missing.length || before.modified.length || before.recognized.length ? 'different' : 'current', ...identity, ...before};
  requireValue(!before.modified.length, 'modified or unrecognized integration files; nothing written: '
    + before.modified.map(name => name + (before.user_modified.includes(name) ? ' (user-modified known Git baseline)' : ' (no exact managed-output proof)')).join(', ')
    + '. Review/preserve or explicitly reconcile these files; a comment or Git tracking is not ownership. Use --previous only with a trusted matching distribution.');
  if (!before.missing.length && !before.recognized.length) return {status: 'current', ...identity, created: [], updated: [], ...before};
  const stage = fs.mkdtempSync(path.join(plan.root, '.ecosystem-bot-install-'));
  const stageIdentity = fs.statSync(stage);
  const applied = [], directories = [];
  let cleanup = true;
  try {
    const staged = [...plan.output.keys()].filter(name => before.missing.includes(name) || originals.has(name)).map((name, i) => {
      const file = path.join(stage, String(i));
      fs.writeFileSync(file, plan.output.get(name), {flag: 'wx', mode: 0o644});
      const original = originals.get(name);
      if (original) fs.chmodSync(file, original.mode & 0o777);
      const info = fs.statSync(file);
      return {name, file, ino: info.ino, dev: info.dev, original,
        backup: path.join(stage, i + '.old'), withdrawn: path.join(stage, i + '.installed')};
    });
    for (const item of staged) {
      plan.stable();
      const target = checkedPath(path.join(plan.root, item.name));
      let parent = plan.root;
      for (const part of path.relative(plan.root, path.dirname(target)).split(path.sep)) {
        parent = checkedPath(path.join(parent, part));
        if (!exists(parent)) {
          fs.mkdirSync(parent);
          const info = fs.statSync(parent);
          directories.push({path: parent, ino: info.ino, dev: info.dev});
        }
        requireValue(fs.statSync(parent).isDirectory(), 'integration parent is not a directory');
      }
      item.target = target;
      applied.push(item);
      if (item.original) {
        unchanged(target, item.original);
        fs.renameSync(target, item.backup);
        item.captured = true;
        // A racing writer's bytes are captured, checked and restored on failure, never overwritten.
        unchanged(item.backup, item.original);
      }
      // No rename over a destination: even a racing creation must fail without losing its bytes.
      fs.linkSync(item.file, target);
      item.installed = true;
      fs.unlinkSync(item.file);
    }
    plan.stable();
    for (const item of applied) if (item.captured) unchanged(item.backup, item.original);
    const after = inspect(plan);
    plan.stable();
    requireValue(!after.missing.length && !after.modified.length && !after.recognized.length, 'integration changed during installation');
    return {status: 'installed', ...identity, created: applied.filter(i => !i.original).map(i => i.name),
      updated: applied.filter(i => i.original).map(i => i.name), ...after};
  } catch (error) {
    const failures = [];
    for (const item of applied.reverse()) {
      try {
        // Retain evidence even if a filesystem call reports failure after taking effect.
        if (item.original && exists(item.backup)) item.captured = true;
        checkedPath(item.target);
        if (!item.installed && exists(item.target)) {
          const info = fs.lstatSync(item.target);
          item.installed = info.isFile() && info.ino === item.ino && info.dev === item.dev;
        }
        if (item.installed && exists(item.target)) {
          if (exists(item.file)) {
            const info = fs.lstatSync(checkedPath(item.file));
            requireValue(info.isFile() && info.ino === item.ino && info.dev === item.dev, 'staged file was replaced');
            fs.unlinkSync(item.file); // A reported-after-effect link may still have its private source alias.
          }
          // Capture before deleting too: an editor may replace a public path during rollback.
          try {
            fs.renameSync(item.target, item.withdrawn);
            const stat = fs.lstatSync(item.withdrawn);
            requireValue(stat.isFile() && stat.ino === item.ino && stat.dev === item.dev
              && read(item.withdrawn).equals(plan.output.get(item.name)), 'installed file was replaced');
          } catch (failure) {
            if (exists(item.withdrawn)) {
              fs.linkSync(item.withdrawn, item.target);
              fs.unlinkSync(item.withdrawn);
            }
            throw failure;
          }
          fs.unlinkSync(item.withdrawn);
        }
        if (item.captured) {
          fs.linkSync(item.backup, item.target);
          fs.unlinkSync(item.backup);
        }
      } catch (failure) {
        failures.push(item.name + ': ' + failure.message + (item.captured ? '; previous data at ' + item.backup : '')
          + '; rollback capture, if retained, at ' + item.withdrawn);
      }
    }
    for (const dir of directories.reverse()) {
      try {
        checkedPath(dir.path);
        const info = fs.lstatSync(dir.path);
        requireValue(info.isDirectory() && info.ino === dir.ino && info.dev === dir.dev, 'created directory was replaced');
        fs.rmdirSync(dir.path);
      } catch (failure) { if (!['ENOTEMPTY', 'ENOENT'].includes(failure.code)) failures.push(dir.path + ': ' + failure.message); }
    }
    if (failures.length) {
      cleanup = false;
      throw new Error(error.message + '; incomplete rollback; inspect ' + stage + ': ' + failures.join('; '));
    }
    throw error;
  } finally {
    if (cleanup) {
      const info = fs.lstatSync(stage);
      requireValue(info.isDirectory() && info.ino === stageIdentity.ino && info.dev === stageIdentity.dev,
        'staging directory changed; inspect ' + stage);
      fs.rmSync(stage, {recursive: true});
    }
  }
}
function packageBot(resourceDirectory, destination) {
  const input = checkedPath(resourceDirectory), output = checkedPath(destination);
  requireValue(!exists(output), 'package output must be new');
  // Explicit migration inputs. No Ecosystem checkout paths or native private loaders.
  const entries = resources.map(name => ['resources/github/' + name, read(path.join(input, name))]);
  for (const file of files) entries.push(['actions/' + file, read(path.resolve(__dirname, '../actions', file))]);
  for (const file of ['deploy.cjs', 'project.cjs']) entries.push(['tooling/' + file, read(path.join(__dirname, file))]);
  fs.mkdirSync(output);
  try {
    for (const [name, data] of entries) {
      const target = path.join(output, name);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.writeFileSync(target, data, {flag: 'wx'});
    }
  } catch (error) { fs.rmSync(output, {recursive: true}); throw error; }
  return {status: 'packaged', directory: output, files: entries.map(([name]) => name)};
}
module.exports = {resources, expected, integrate, packageBot, render};
