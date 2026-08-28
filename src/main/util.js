'use strict';
// Shared helpers for running external commands and formatting sizes.

const { execFile } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const IS_WIN = process.platform === 'win32';

/** Run a program and resolve with {code, stdout, stderr} — never rejects on a
 *  non-zero exit, because most of our probes treat failure as "absent". */
function run(file, args, { timeout = 120000, encoding = 'utf8', env } = {}) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout, encoding, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: env || process.env },
      (err, stdout, stderr) => {
        resolve({
          code: err && typeof err.code === 'number' ? err.code : err ? 1 : 0,
          stdout: (stdout || '').toString(),
          stderr: (stderr || '').toString(),
          failed: Boolean(err),
        });
      }
    );
  });
}

/** Run a PowerShell snippet and parse its JSON output.
 *  We force UTF-8 on the PS side so Chinese paths survive the pipe. */
async function psJson(script, { timeout = 120000 } = {}) {
  const wrapped =
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;' +
    '$ProgressPreference="SilentlyContinue";' +
    `$ErrorActionPreference="SilentlyContinue";${script}`;
  const r = await run(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', wrapped],
    { timeout }
  );
  const text = r.stdout.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** docker CLI wrapper. Returns null when Docker is not installed/running. */
async function docker(args, opts = {}) {
  const r = await run('docker', args, { timeout: 60000, ...opts });
  if (r.failed && /not recognized|ENOENT|cannot connect|daemon/i.test(r.stdout + r.stderr)) return null;
  return r;
}

function bytes(n) {
  const v = Number(n) || 0;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let x = Math.abs(v);
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i += 1;
  }
  return `${x.toFixed(x >= 100 || i === 0 ? 0 : x >= 10 ? 1 : 2)} ${units[i]}`;
}

/** Docker prints sizes like "12.4GB", "907.8MB", "0B". */
function parseDockerSize(s) {
  if (!s) return 0;
  const m = String(s).trim().match(/^([\d.]+)\s*([KMGTP]?i?B)$/i);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  const unit = m[2].toUpperCase().replace('I', '');
  const mult = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4, PB: 1024 ** 5 };
  return Math.round(n * (mult[unit] || 1));
}

const expand = (p) =>
  p.replace(/%([^%]+)%/g, (_, k) => process.env[k] || '').replace(/^~(?=[\\/]|$)/, os.homedir());

module.exports = { run, psJson, docker, bytes, parseDockerSize, expand, IS_WIN, path };
