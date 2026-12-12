import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// Keep the write-enabled job independent of npm dependencies and build scripts.
export function metadata(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(version);
  if (!match || match[4]?.split('.').some(id => /^0\d+$/.test(id))) {
    throw new Error(`Invalid installer version: ${version}`);
  }
  const core = match.slice(1, 4).map(Number);
  if (core.some(n => n > 65535)) throw new Error('Version exceeds Windows file version range');
  return {
    version, core, tag: `v${version}`, prerelease: Boolean(match[4]),
    filename: `DiskWarden-Setup-${version}.exe`,
  };
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function verifyAssets(meta, dir) {
  const name = meta.filename;
  const sum = sha256(readFileSync(`${dir}/${name}`));
  const checksum = readFileSync(`${dir}/${name}.sha256`);
  if (checksum.toString('utf8').trimEnd() !== `${sum}  ${name}`) {
    throw new Error('Installer checksum mismatch');
  }
  return {
    [name]: sum, [name + '.sha256']: sha256(checksum),
    [name + '.blockmap']: sha256(readFileSync(`${dir}/${name}.blockmap`)),
    'latest.yml': sha256(readFileSync(`${dir}/latest.yml`)),
  };
}

export async function decide(meta, sha, get) {
  if ((await get('commits/main')).sha !== sha) return 'Skipped a superseded main build';
  const existing = await get('releases/tags/' + meta.tag, true);
  if (existing?.draft) throw new Error(`Review the existing draft for ${meta.tag} before retrying`);
  if (existing) return `${meta.tag} is already published. Existing assets were preserved.`;

  const tag = await get('git/ref/tags/' + meta.tag, true);
  if (tag && (await get('commits/refs/tags/' + meta.tag)).sha !== sha) {
    throw new Error(`${meta.tag} points to another commit`);
  }
  const latest = await get('releases/latest', true);
  if (latest) {
    const stable = metadata(latest.tag_name.replace(/^v/, ''));
    const index = meta.core.findIndex((n, i) => n !== stable.core[i]);
    if (index < 0 || meta.core[index] < stable.core[index]) {
      throw new Error(`${meta.tag} must be newer than ${latest.tag_name}`);
    }
  }
  return null;
}

export function releaseArgs(meta, repo, sha, hash) {
  const file = new URL(`./notes/${meta.tag}.md`, import.meta.url);
  const notes = existsSync(file) ? readFileSync(file, 'utf8').trim() : 'Windows x64 · NSIS';
  return [
    'release', 'create', meta.tag, '--repo', repo, '--target', sha,
    '--title', `DiskWarden ${meta.version}`, '--generate-notes',
    '--notes', `${notes}\n\nSHA-256 (${meta.filename})\n\n    ${hash}`,
    ...(meta.prerelease ? ['--prerelease', '--latest=false'] : ['--latest']),
    `release/${meta.filename}`, `release/${meta.filename}.sha256`,
    `release/${meta.filename}.blockmap`, 'release/latest.yml',
  ];
}

async function publish() {
  const { GH_TOKEN, GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_REF, GITHUB_STEP_SUMMARY } = process.env;
  if (!GH_TOKEN || !GITHUB_REPOSITORY || !GITHUB_SHA || GITHUB_REF !== 'refs/heads/main') {
    throw new Error('Only a GitHub Actions build from main may publish');
  }
  const meta = metadata(JSON.parse(readFileSync('package.json', 'utf8')).version);
  const expected = verifyAssets(meta, 'release');
  const report = message => {
    console.log(message);
    if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, message + '\n');
  };
  const get = async (path, optional = false) => {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/${path}`, {
      headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(30000),
    });
    if (optional && res.status === 404) return null;
    if (!res.ok) throw new Error(`GET ${path} returned HTTP ${res.status}`);
    return res.json();
  };
  const skip = await decide(meta, GITHUB_SHA, get);
  if (skip) return report(skip);
  execFileSync('gh', releaseArgs(meta, GITHUB_REPOSITORY, GITHUB_SHA, expected[meta.filename]), { stdio: 'inherit' });

  // Confirm what GitHub stored, allowing for propagation of the new release.
  for (let attempt = 0; attempt < 6; attempt++) {
    const release = await get('releases/tags/' + meta.tag, true);
    if (release && !release.draft && release.prerelease === meta.prerelease &&
        Object.entries(expected).every(([name, hash]) => release.assets.some(a =>
          a.name === name && a.state === 'uploaded' && a.digest === 'sha256:' + hash)) &&
        (await get('commits/' + meta.tag, true))?.sha === GITHUB_SHA) {
      return report(`Published and verified [${meta.tag}](${release.html_url}) · SHA-256 ${expected[meta.filename]}`);
    }
    await delay(3000);
  }
  throw new Error('Could not verify the published tag, release channel and asset digests');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await publish();
