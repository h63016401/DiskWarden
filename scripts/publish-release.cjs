// Publish or update a GitHub release from a markdown body file.
//
// Passing the markdown as a shell string ate every backtick on the first
// attempt — the SHA256 block and all the code spans were published blank — so
// the body always travels through a file.
//
// Usage: node scripts/publish-release.cjs <tag> <body-file> <installer>

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const [, , TAG, BODY_FILE, INSTALLER] = process.argv;
if (!TAG || !BODY_FILE || !INSTALLER) {
  console.error('usage: node scripts/publish-release.cjs <tag> <body-file> <installer>');
  process.exit(2);
}

const REPO = 'h63016401/DiskWarden';
const API = `https://api.github.com/repos/${REPO}`;

if (!fs.existsSync(INSTALLER)) {
  console.error(`installer not found: ${INSTALLER}`);
  process.exit(1);
}

const crypto = require('crypto');
const sha = crypto.createHash('sha256').update(fs.readFileSync(INSTALLER)).digest('hex');
const body = fs.readFileSync(BODY_FILE, 'utf8').replace('__SHA__', sha);

if (body.includes('__SHA__') || !body.includes(sha)) {
  console.error('SHA substitution failed');
  process.exit(1);
}

const token = execFileSync('git', ['credential', 'fill'], {
  input: 'protocol=https\nhost=github.com\n\n',
  encoding: 'utf8',
})
  .split('\n')
  .find((l) => l.startsWith('password='))
  .slice('password='.length);

const H = {
  Authorization: `token ${token}`,
  Accept: 'application/vnd.github+json',
  'User-Agent': 'diskwarden-release',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // Find an existing release for this tag, or create one.
  let rel = null;
  const found = await fetch(`${API}/releases/tags/${TAG}`, { headers: H });
  if (found.ok) {
    rel = await found.json();
    console.log(`updating existing release ${TAG} (id ${rel.id})`);
    const upd = await fetch(`${API}/releases/${rel.id}`, {
      method: 'PATCH',
      headers: { ...H, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body, name: `DiskWarden ${TAG.replace(/^v/, '')}` }),
    });
    if (!upd.ok) {
      console.error('PATCH failed', upd.status, (await upd.json()).message);
      process.exit(1);
    }
    rel = await upd.json();
  } else {
    console.log(`creating release ${TAG}`);
    const made = await fetch(`${API}/releases`, {
      method: 'POST',
      headers: { ...H, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag_name: TAG,
        name: `DiskWarden ${TAG.replace(/^v/, '')}`,
        body,
        draft: false,
        prerelease: false,
      }),
    });
    if (!made.ok) {
      console.error('POST failed', made.status, (await made.json()).message);
      process.exit(1);
    }
    rel = await made.json();
  }

  // Replace the asset, so re-running never leaves two copies.
  const name = path.basename(INSTALLER);
  for (const a of rel.assets || []) {
    if (a.name === name) {
      await fetch(`${API}/releases/assets/${a.id}`, { method: 'DELETE', headers: H });
      console.log(`removed previous asset ${a.id}`);
    }
  }

  const bin = fs.readFileSync(INSTALLER);
  const up = await fetch(
    `https://uploads.github.com/repos/${REPO}/releases/${rel.id}/assets?name=${encodeURIComponent(name)}`,
    { method: 'POST', headers: { ...H, 'Content-Type': 'application/octet-stream' }, body: bin }
  );
  if (!up.ok) {
    console.error('upload failed', up.status, (await up.json()).message);
    process.exit(1);
  }
  const asset = await up.json();
  console.log(`uploaded ${asset.name} ${(asset.size / 1048576).toFixed(1)} MB (${asset.state})`);

  // Read back what GitHub actually stored. It can serve a cached copy for a
  // moment after a write, so retry rather than reporting a false failure.
  let ok = false;
  let check = null;
  for (let i = 0; i < 6; i += 1) {
    await sleep(i === 0 ? 1500 : 3000);
    check = await (await fetch(`${API}/releases/${rel.id}`, { headers: { ...H, 'Cache-Control': 'no-cache' } })).json();
    const hasSha = (check.body || '').includes(sha);
    const hasAsset = (check.assets || []).some((a) => a.name === name && a.state === 'uploaded');
    const hasCode = (check.body || '').includes('`');
    ok = hasSha && hasAsset && hasCode;
    if (ok) break;
  }

  console.log(`\nrelease : ${check.html_url}`);
  console.log(`  tag         : ${check.tag_name}`);
  console.log(`  asset       : ${(check.assets || []).map((a) => a.name).join(', ') || '(none)'}`);
  console.log(`  SHA256      : ${sha}`);
  console.log(`  body intact : ${ok ? 'yes' : 'NO'}`);
  process.exit(ok ? 0 : 1);
})();
