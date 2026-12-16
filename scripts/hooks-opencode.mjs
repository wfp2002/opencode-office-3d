#!/usr/bin/env node
// Agent Office 3D — install / uninstall / inspect the OpenCode plugin.
//
//   node scripts/hooks-opencode.mjs install   [--scope user|project] [--project <dir>] [--yes] [--dry-run]
//   node scripts/hooks-opencode.mjs uninstall [--scope user|project] [--project <dir>] [--yes] [--purge]
//   node scripts/hooks-opencode.mjs status
//
// Safety: explains exactly what changes, asks for consent (or --yes), backs up
// every file before writing, and only ever touches plugin entries carrying our marker.
// It never modifies model, auth, permissions, env or any other setting.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  binDir,
  backupsDir,
  configPath,
  dataDir,
  effectivePort,
  ensureConfig,
  readConfig,
} from './lib/paths.mjs';
import {
  AGENT_OFFICE_PLUGIN_ID,
  PLUGIN_FILE_NAME,
  SettingsError,
  addAgentOfficePlugin,
  backupFile,
  buildPluginConfig,
  countAgentOfficePlugins,
  findInstallation,
  purgeDataDir,
  readInstallations,
  readSettings,
  recordInstallation,
  removeAgentOfficePlugins,
  removeInstallation,
  samePath,
  settingsFileFor,
  userSettingsFile,
  writeSettingsAtomic,
} from './lib/opencode-settings.mjs';
import { ask, banner, c, choose, cmd, confirm, fail, hint, info, isInteractive, log, ok, warn } from './lib/ui.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_SOURCE = path.resolve(HERE, '..', 'integrations', 'opencode', 'plugin.ts');
/** Minimum OpenCode version with plugin support. */
export const MIN_OPENCODE_VERSION = '1.0.0';

export class UserAbort extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'UserAbort';
    this.exitCode = exitCode;
  }
}

export function installedPluginPath() {
  return path.join(binDir(), PLUGIN_FILE_NAME);
}

function describeScope(scope) {
  if (scope === 'user') return `${c.bold('user')} ${c.yellow('— applies to ALL your OpenCode projects')}`;
  if (scope === 'project') return `${c.bold('project')} — only OpenCode sessions started in this project`;
  return `${c.bold('custom file')}`;
}

function friendlyWriteError(err, file) {
  if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
    return new SettingsError(
      `Permission denied writing ${file}. Nothing was changed. ` +
        'Close any program that may lock the file, check its permissions, then try again.',
      { code: 'PERMISSION', file, cause: err },
    );
  }
  return err;
}

async function getConsent({ yes, question, defaultYes = false }) {
  if (yes) return true;
  if (!isInteractive()) {
    throw new UserAbort(
      'No changes were made: this terminal is not interactive, so consent cannot be asked. ' +
        'Re-run with --yes to confirm (e.g. "npm run hooks:opencode:install -- --scope project --yes").',
    );
  }
  return confirm(question, defaultYes);
}

function scopeOf({ scope, settingsFile }) {
  return settingsFile ? 'custom' : scope;
}

/** Ask the user where to install when no scope was given (interactive only). */
export async function promptForScope({ project } = {}) {
  const projectDir = path.resolve(project || process.cwd());
  const idx = await choose('Where should Agent Office 3D listen to OpenCode?', [
    {
      label: `All projects ${c.yellow('(user settings — affects EVERY OpenCode session)')}`,
      hint: userSettingsFile(),
    },
    { label: 'One project (recommended to start)', hint: `asks for the folder; default: ${projectDir}` },
    { label: 'Cancel' },
  ], 1);
  if (idx === 0) return { scope: 'user' };
  if (idx === 2) return null;
  const answer = await ask(`Project folder ${c.dim(`[${projectDir}]`)}:`);
  return { scope: 'project', project: answer ? path.resolve(answer) : projectDir };
}

function assertProjectDir(project) {
  const dir = path.resolve(project || process.cwd());
  let st;
  try {
    st = fs.statSync(dir);
  } catch {
    throw new SettingsError(`Project folder not found: ${dir}`, { code: 'NO_PROJECT' });
  }
  if (!st.isDirectory()) throw new SettingsError(`Not a folder: ${dir}`, { code: 'NO_PROJECT' });
  return dir;
}

/* --------------------------------- install --------------------------------- */

/**
 * Install the plugin into one settings file.
 * @param {{ scope?: 'user'|'project', project?: string, settingsFile?: string,
 *           yes?: boolean, dryRun?: boolean, checkOpenCode?: boolean }} opts
 * @returns {Promise<{ status: 'installed'|'unchanged'|'dry-run'|'cancelled', settingsFile: string, backup?: string }>}
 */
export async function installPlugin(opts) {
  const { scope, settingsFile, yes = false, dryRun = false, checkOpenCode = true } = opts;
  if (!settingsFile && scope !== 'user' && scope !== 'project') {
    throw new SettingsError('Choose where to install: --scope user, --scope project or --settings-file <path>.', {
      code: 'BAD_SCOPE',
    });
  }
  const project = scope === 'project' && !settingsFile ? assertProjectDir(opts.project) : undefined;
  const target = settingsFileFor({ scope, project, settingsFile });
  const kind = scopeOf({ scope, settingsFile });

  const current = readSettings(target); // throws a friendly SettingsError on invalid JSON
  const existed = fs.existsSync(target);
  const pluginPath = installedPluginPath();
  const cfg = readConfig();
  const pluginConfig = buildPluginConfig(pluginPath, {
    token: cfg?.token,
    port: effectivePort(cfg),
    shareFileNames: cfg?.shareFileNames === true,
    debug: false,
  });

  const next = addAgentOfficePlugin(current, pluginConfig);

  if (dryRun) {
    log();
    info(`Dry run — nothing will be written. Target: ${c.bold(target)}`);
    log(JSON.stringify({ plugins: next.plugins }, null, 2));
    return { status: 'dry-run', settingsFile: target };
  }

  if (!fs.existsSync(PLUGIN_SOURCE)) {
    throw new SettingsError(`Plugin source not found at ${PLUGIN_SOURCE}. Is the repository complete?`, { code: 'NO_PLUGIN' });
  }

  const unchanged = existed && JSON.stringify(current) === JSON.stringify(next);
  log();
  log(c.bold('OpenCode plugin installation'));
  info(`Scope:   ${describeScope(kind)}`);
  info(`File:    ${c.bold(target)} ${existed ? '' : c.dim('(will be created)')}`);
  info(`Adds:    plugin "${AGENT_OFFICE_PLUGIN_ID}"`);
  info(`Source:  ${c.cyan(pluginPath)}`);
  hint('The plugin subscribes to OpenCode events and sends sanitized metadata');
  hint('to the local Agent Office service on 127.0.0.1. Silently does nothing if it is off.');
  info('Keeps:   every other setting and plugin (model, permissions, env, your own plugins...).');
  info(`Backup:  the current file is copied to ${backupsDir()} first.`);
  if (kind === 'user') warn('User scope: the plugin will run for ALL projects where you use OpenCode.');
  if (unchanged) info('The plugin is already installed and up to date in this file.');
  log();

  const accepted = await getConsent({
    yes,
    question: unchanged ? 'Refresh the plugin anyway?' : `Apply these changes to ${path.basename(target)}?`,
  });
  if (!accepted) {
    info('Cancelled. Nothing was changed.');
    return { status: 'cancelled', settingsFile: target };
  }

  ensureConfig();
  fs.mkdirSync(binDir(), { recursive: true });
  fs.copyFileSync(PLUGIN_SOURCE, pluginPath);
  ok(`Plugin installed: ${pluginPath}`);

  // The consent prompt may have waited for minutes: OpenCode (or the user) may have
  // changed the file meanwhile. Re-read it right before writing so those changes are kept.
  const fresh = readSettings(target);
  const freshExisted = fs.existsSync(target);
  const freshNext = addAgentOfficePlugin(fresh, pluginConfig);
  const freshUnchanged = freshExisted && JSON.stringify(fresh) === JSON.stringify(freshNext);

  let backup;
  if (!freshUnchanged) {
    backup = backupFile(target);
    ok(`Backup saved: ${backup}`);
    try {
      writeSettingsAtomic(target, freshNext);
    } catch (err) {
      throw friendlyWriteError(err, target);
    }
    ok(`Plugin added to ${target}`);
  }
  recordInstallation({ settingsFile: target, scope: kind, createdFile: !freshExisted });

  if (checkOpenCode) reportOpenCode();
  return { status: freshUnchanged ? 'unchanged' : 'installed', settingsFile: target, backup };
}

/* -------------------------------- uninstall -------------------------------- */

function uniquePaths(paths) {
  const out = [];
  for (const p of paths) if (!out.some((q) => samePath(p, q))) out.push(path.resolve(p));
  return out;
}

/** Settings files to inspect for uninstall. */
export function uninstallTargets({ scope, project, settingsFile } = {}) {
  if (settingsFile) return [path.resolve(settingsFile)];
  if (scope === 'user') return [userSettingsFile()];
  if (scope === 'project') {
    const dir = path.resolve(project || process.cwd());
    return [settingsFileFor({ scope: 'project', project: dir })];
  }
  return uniquePaths([...readInstallations().map((e) => e.settingsFile), userSettingsFile()]);
}

/**
 * Remove Agent Office plugin.
 * @returns {Promise<{ removedFrom: string[], errors: { file: string, message: string }[], status: string }>}
 */
export async function uninstallPlugin(opts = {}) {
  const { yes = false, purge = false, purgeData = false, dryRun = false } = opts;
  const targets = uninstallTargets(opts);
  const plan = [];
  const errors = [];
  const stale = [];

  for (const file of targets) {
    try {
      const settings = readSettings(file);
      const n = countAgentOfficePlugins(settings);
      if (n > 0) plan.push({ file, count: n });
      else if (findInstallation(file)) stale.push(file); // recorded, but no plugins left
    } catch (err) {
      errors.push({ file, message: err instanceof Error ? err.message : String(err) });
    }
  }

  if (plan.length === 0) {
    info('No Agent Office 3D plugins found in:');
    for (const f of targets) hint(f);
  } else {
    log();
    log(c.bold('Removing Agent Office 3D plugin'));
    for (const p of plan) info(`${c.bold(p.file)} ${c.dim(`(${p.count} plugin entries)`)}`);
    hint('Only entries with id "agent-office-3d" are removed; everything else stays as is.');
    hint(`Each file is backed up to ${backupsDir()} first.`);
    log();
  }

  if (dryRun) {
    for (const f of stale) hint(`Would forget the stale install record for ${f} (no plugins left there).`);
    return { removedFrom: [], errors, status: 'dry-run' };
  }

  for (const f of stale) removeInstallation(f);

  const removedFrom = [];
  if (plan.length > 0) {
    const accepted = await getConsent({ yes, question: 'Remove the Agent Office 3D plugin from these files?' });
    if (!accepted) {
      info('Cancelled. Nothing was changed.');
      return { removedFrom, errors, status: 'cancelled' };
    }
    for (const p of plan) {
      try {
        // Re-read after the consent prompt so concurrent edits are kept instead of overwritten.
        const next = removeAgentOfficePlugins(readSettings(p.file));
        const record = findInstallation(p.file);
        const backup = backupFile(p.file);
        if (record?.createdFile && Object.keys(next).length === 0) {
          fs.unlinkSync(p.file); // we created it and it only held our plugin
        } else {
          writeSettingsAtomic(p.file, next);
        }
        removeInstallation(p.file);
        removedFrom.push(p.file);
        ok(`Removed from ${p.file} ${c.dim(`(backup: ${backup})`)}`);
      } catch (err) {
        const e = friendlyWriteError(err, p.file);
        errors.push({ file: p.file, message: e instanceof Error ? e.message : String(err) });
      }
    }
  }

  for (const e of errors) fail(e.message);

  const remaining = readInstallations();
  if ((purge || purgeData) && remaining.length === 0) {
    try {
      fs.rmSync(installedPluginPath(), { force: true });
      ok('Removed the copied plugin.');
    } catch {}
  } else if (purge && remaining.length > 0) {
    warn('Kept the plugin: some settings files still reference it.');
  }

  if (purgeData) {
    if (remaining.length > 0 || errors.length > 0) {
      warn(`Kept ${dataDir()} because some plugins could not be removed.`);
    } else {
      const accepted = await getConsent({ yes, question: `Delete ${dataDir()} (config, token, backups)?` });
      if (accepted) purgeDataReport();
    }
  }

  return { removedFrom, errors, status: errors.length ? 'partial' : 'ok' };
}

/**
 * Delete only the files Agent Office 3D created in the data folder, then the folder if
 * empty (never a blind recursive delete: AGENT_OFFICE_HOME may be a shared folder).
 */
export function purgeDataReport() {
  const r = purgeDataDir();
  if (r.removedDir) {
    ok(`Deleted ${r.dir}`);
  } else if (r.kept.length > 0) {
    ok(`Deleted the Agent Office 3D files in ${r.dir}`);
    warn(`Kept the folder itself: it also holds other files (${r.kept.slice(0, 5).join(', ')}${r.kept.length > 5 ? ', ...' : ''}).`);
  }
  return r;
}

/* ---------------------------------- status --------------------------------- */

async function probeService(port) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: controller.signal });
    let body = null;
    try {
      body = await res.json();
    } catch {}
    return { up: res.ok, status: res.status, body };
  } catch {
    return { up: false };
  } finally {
    clearTimeout(timer);
  }
}

function detectOpenCode() {
  if (process.env.AGENT_OFFICE_SKIP_OPENCODE_CHECK === '1') return { found: false, skipped: true };
  try {
    const r = spawnSync('opencode --version', { shell: true, encoding: 'utf8', timeout: 20000, windowsHide: true });
    if (r.status !== 0 || !r.stdout) return { found: false };
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(r.stdout);
    if (!m) return { found: true };
    const version = `${m[1]}.${m[2]}.${m[3]}`;
    return { found: true, version, supported: compareVersions(version, MIN_OPENCODE_VERSION) >= 0 };
  } catch {
    return { found: false };
  }
}

function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

function reportOpenCode(result = detectOpenCode()) {
  if (result.skipped) return result;
  if (!result.found) {
    warn('OpenCode was not found on PATH ("opencode --version" failed).');
    hint('Install it from https://opencode.ai — the plugin will start working once it runs.');
  } else if (!result.version) {
    warn('OpenCode is installed but its version could not be read.');
  } else if (!result.supported) {
    warn(`OpenCode ${result.version} detected. Agent Office 3D needs >= ${MIN_OPENCODE_VERSION} (plugin support).`);
    hint(`Update it with ${cmd('opencode update')}.`);
  } else {
    ok(`OpenCode ${result.version} detected.`);
  }
  return result;
}

export async function showStatus({ checkOpenCode = true } = {}) {
  const cfg = readConfig();
  const port = effectivePort(cfg);
  log();
  log(c.bold('Agent Office 3D — OpenCode status'));
  info(`Data folder: ${dataDir()}`);
  if (cfg) ok(`Config: ${configPath()} ${c.dim(`(port ${port}; token present, not shown)`)}`);
  else warn(`Config: ${configPath()} not found — run ${cmd('npm run setup')}`);
  const pluginPath = installedPluginPath();
  if (fs.existsSync(pluginPath)) ok(`Plugin: ${pluginPath}`);
  else info(`Plugin: not installed (${pluginPath})`);

  const files = uniquePaths([
    ...readInstallations().map((e) => e.settingsFile),
    userSettingsFile(),
    settingsFileFor({ scope: 'project', shared: false }),
    settingsFileFor({ scope: 'project', shared: true }),
  ]);
  log();
  log(c.bold('OpenCode settings'));
  let installedCount = 0;
  for (const f of files) {
    const record = findInstallation(f);
    try {
      const n = countAgentOfficePlugins(readSettings(f));
      if (n > 0) {
        installedCount++;
        ok(`${f} ${c.dim(`— ${n} plugin entries${record ? `, ${record.scope} scope` : ''}`)}`);
      } else if (record) {
        warn(`${f} — recorded as installed but no plugins found (edited manually?)`);
      } else {
        hint(`${f} — not installed`);
      }
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  }
  if (installedCount === 0) hint(`Install with ${cmd('npm run hooks:opencode:install')}`);

  log();
  log(c.bold('Local service'));
  const probe = await probeService(port);
  if (probe.up) {
    const version = probe.body && typeof probe.body.version === 'string' ? ` v${probe.body.version}` : '';
    ok(`Running${version} at http://127.0.0.1:${port}`);
  } else if (probe.status) {
    warn(`Something answered on port ${port} with HTTP ${probe.status} — is it Agent Office 3D?`);
  } else {
    info(`Not running on port ${port}. Start it with ${cmd('npm start')}`);
  }

  if (checkOpenCode) {
    log();
    log(c.bold('OpenCode'));
    reportOpenCode();
  }
  return { installedCount, serviceUp: probe.up };
}

/* ----------------------------------- CLI ----------------------------------- */

const USAGE = `Usage:
  npm run hooks:opencode:install   -- [options]     (node scripts/hooks-opencode.mjs install)
  npm run hooks:opencode:uninstall -- [options]     (node scripts/hooks-opencode.mjs uninstall)
  npm run hooks:opencode:status                     (node scripts/hooks-opencode.mjs status)

Options:
  --scope user|project    user = ALL projects (~/.opencode.json);
                          project = one project (.opencode.json)
  --project <dir>         project folder for --scope project (default: current folder)
  --settings-file <path>  explicit settings file (advanced)
  --yes, -y               do not ask for confirmation
  --dry-run               show the resulting plugins block, write nothing
  --purge                 (uninstall) also delete the copied plugin
  --purge-data            (uninstall) also delete Agent Office files in the data folder
                          (config, token, backups); other files there are kept
  --help, -h              show this help`;

export function parseCli(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      scope: { type: 'string' },
      project: { type: 'string' },
      'settings-file': { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      'dry-run': { type: 'boolean', default: false },
      purge: { type: 'boolean', default: false },
      'purge-data': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.scope !== undefined && values.scope !== 'user' && values.scope !== 'project') {
    throw new SettingsError(`Invalid --scope "${values.scope}". Use "user" or "project".`, { code: 'BAD_SCOPE' });
  }
  if (values.project !== undefined && values.scope === undefined) values.scope = 'project';
  return {
    command: positionals[0],
    scope: values.scope,
    project: values.project,
    settingsFile: values['settings-file'],
    yes: values.yes,
    dryRun: values['dry-run'],
    purge: values.purge,
    purgeData: values['purge-data'],
    help: values.help,
  };
}

async function main(argv) {
  let args;
  try {
    args = parseCli(argv);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
    log(USAGE);
    return 1;
  }
  if (args.help || !args.command) {
    log(USAGE);
    return args.help ? 0 : 1;
  }

  try {
    switch (args.command) {
      case 'install': {
        banner('OpenCode plugin', 'Connects OpenCode to your local Agent Office.');
        let target = { scope: args.scope, project: args.project };
        if (!args.settingsFile && !args.scope) {
          if (!isInteractive()) {
            throw new UserAbort(
              'No changes were made. Choose a scope explicitly: --scope project (this project only) ' +
                'or --scope user (ALL projects), plus --yes in non-interactive terminals.',
            );
          }
          const picked = await promptForScope({ project: args.project });
          if (!picked) {
            info('Cancelled. Nothing was changed.');
            return 0;
          }
          target = picked;
        }
        const r = await installPlugin({ ...args, ...target });
        if (r.status === 'installed' || r.status === 'unchanged') {
          log();
          ok(c.bold('Done.'));
          hint(`1. Start the office:        ${cmd('npm start')}  ->  http://127.0.0.1:${effectivePort(readConfig())}`);
          hint('2. Start a NEW OpenCode session (running sessions keep their old plugins).');
          hint(`3. Check anytime with:      ${cmd('npm run hooks:opencode:status')}`);
        }
        return 0;
      }
      case 'uninstall': {
        banner('Remove OpenCode plugin');
        const r = await uninstallPlugin(args);
        return r.errors.length > 0 ? 1 : 0;
      }
      case 'status':
        await showStatus();
        return 0;
      default:
        fail(`Unknown command "${args.command}".`);
        log(USAGE);
        return 1;
    }
  } catch (err) {
    if (err instanceof UserAbort) {
      fail(err.message);
      return err.exitCode;
    }
    if (err instanceof SettingsError) {
      fail(err.message);
      return 1;
    }
    fail(`Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

function isMainModule() {
  try {
    if (!process.argv[1]) return false;
    const self = fs.realpathSync(fileURLToPath(import.meta.url));
    const entry = fs.realpathSync(path.resolve(process.argv[1]));
    return process.platform === 'win32' ? self.toLowerCase() === entry.toLowerCase() : self === entry;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}