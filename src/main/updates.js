'use strict';
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const semver = require('semver');

const REPO = 'h63016401/DiskWarden';
const base = `https://github.com/${REPO}/releases`;

async function releases() {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100`, {
    headers: { Accept:'application/vnd.github+json', 'User-Agent':'DiskWarden' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
  return res.json();
}

function selectRelease(current, list, isolatedChannel=false) {
  const channel = semver.prerelease(current)?.[0];
  let best = null;
  for (const release of list) {
    const v = semver.valid(release.tag_name);
    if (!v || release.draft || release.tag_name !== 'v'+v || !semver.gt(v,best?.version || current)) continue;
    const prerelease = semver.prerelease(v);
    if (Boolean(prerelease) !== release.prerelease || (prerelease && prerelease[0] !== channel)) continue;
    if(isolatedChannel && (prerelease?.[0]!==channel || semver.major(v)!==semver.major(current))) continue;
    const filename = `DiskWarden-Setup-${v}.exe`;
    const asset = name => release.assets?.find(a=>a.name===name && a.state==='uploaded');
    const exe = asset(filename);
    if (!exe) continue;
    const ready = !!asset('latest.yml') && /^sha256:[a-f0-9]{64}$/.test(exe.digest) && exe.size>0;
    best = { version:v, filename, size:exe.size, digest:exe.digest, ready, url:`${base}/tag/v${v}` };
  }
  return best;
}

function createClient(url) {
  const { NsisUpdater } = require('electron-updater');
  return new NsisUpdater({ provider:'generic', url });
}

async function checkFile(file, digest) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if ('sha256:'+hash.digest('hex') !== digest) throw new Error('GitHub asset digest mismatch');
}

function createUpdates({ current, isolatedChannel=false, installed, onStatus, isBusy, list=releases, client=createClient, wait=sleep }) {
  let target, checking, installing;
  let status = { current, newer:false, phase:'idle' };
  const emit = patch => {
    status = { ...status, ...patch };
    onStatus(status);
    return status;
  };

  function check() {
    if (installing) return Promise.resolve(status);
    if (checking) return checking;
    checking = (async () => {
      try {
        target = selectRelease(current, await list(), isolatedChannel);
        return emit({
          latest:target?.version, url:target?.url, newer:!!target, canInstall:installed && !!target?.ready,
          phase:target?'available':'latest', checkedAt:Date.now(), error:false, percent:0,
        });
      } catch {
        target = null;
        return emit({ phase:'error', newer:false, canInstall:false, error:true, checkedAt:Date.now() });
      }
    })().finally(()=>{ checking=null; });
    return checking;
  }

  async function install(version) {
    if (installing || checking || !status.canInstall || !target || version!==target.version) return status;
    installing = true;
    emit({phase:'downloading', percent:0, error:false});
    let failed = false;
    const fail = () => {
      failed = true;
      installing = false;
      return emit({phase:'failed', percent:0});
    };
    try {
      // The renderer supplies only the version the user confirmed. Pin both
      // metadata and installer to that release even if a newer tag appears.
      const updater = client(`${base}/download/v${target.version}/`);
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
      updater.allowPrerelease = !!semver.prerelease(current);
      updater.allowDowngrade = false;
      updater.disableWebInstaller = true;
      updater.disableDifferentialDownload = true;
      updater.on('error', () => {
        failed = true;
        if (status.phase==='restarting') fail();
      });
      updater.on('download-progress', p => {
        if (!failed && status.phase==='downloading') emit({percent:Math.max(0,Math.min(100,Math.floor(p.percent)))});
      });
      const result = await updater.checkForUpdates();
      const info = result?.updateInfo;
      const file = info?.files?.[0];
      if (failed || !result?.isUpdateAvailable || info.version!==target.version || info.packages ||
          info.files?.length!==1 || file.url!==target.filename || file.size!==target.size ||
          info.path!==file.url || !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512) || file.sha512!==info.sha512) {
        throw new Error('Unexpected update metadata');
      }
      // electron-updater checks SHA-512 from latest.yml. Also check the
      // SHA-256 reported by the GitHub API, including cached installers.
      const [download] = await updater.downloadUpdate();
      if (failed || !download) return fail();
      do {
        if (isBusy()) emit({phase:'waiting',percent:100});
        while (isBusy()) await wait(1000);
        emit({phase:'verifying', percent:100});
        await checkFile(download, target.digest);
        if (failed) return fail();
      } while (isBusy());
      emit({phase:'restarting'});
      updater.quitAndInstall(true, true);
      return status;
    } catch {
      return fail();
    }
  }
  return {check, install, status:()=>status};
}

module.exports = { createUpdates, selectRelease };
