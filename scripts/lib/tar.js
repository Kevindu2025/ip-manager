/**
 * Thin wrappers around the system `tar` binary that work on Windows.
 *
 * GNU tar reads `D:\path` as a remote `host:path` and treats backslashes as
 * escapes, so on win32 we pass `--force-local` and forward-slash paths.
 * Shared by the packaging / signing scripts.
 */
const { execFileSync } = require('child_process');
const path = require('path');

const IS_WIN = process.platform === 'win32';

function toPosix(p) {
  return IS_WIN ? String(p).replace(/\\/g, '/') : String(p);
}

function localFlag() {
  return IS_WIN ? ['--force-local'] : [];
}

function list(tgzPath, { verbose = false } = {}) {
  const cwd = path.dirname(path.resolve(tgzPath));
  const name = path.basename(tgzPath);
  return execFileSync('tar', [...localFlag(), verbose ? '-tvzf' : '-tzf', name], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function extract(tgzPath, destDir) {
  const cwd = path.dirname(path.resolve(tgzPath));
  const name = path.basename(tgzPath);
  execFileSync('tar', [...localFlag(), '-xzf', name, '-C', toPosix(path.resolve(destDir))], {
    cwd,
    stdio: 'pipe',
  });
}

function create(tgzPath, cwdDir, members = ['.']) {
  const out = toPosix(path.resolve(tgzPath));
  execFileSync('tar', [...localFlag(), '-czf', out, '-C', toPosix(path.resolve(cwdDir)), ...members], {
    stdio: 'pipe',
  });
}

module.exports = { IS_WIN, create, extract, list, toPosix };
