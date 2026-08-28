// Update the release body from a markdown file.
// Doing this through a file (not a shell string) avoids bash eating the
// backticks in the markdown code spans — which silently blanked every
// `code` fragment and the SHA256 line on the first attempt.
const fs = require('fs');
const { execFileSync } = require('child_process');

const tmp = process.env.LOCALAPPDATA + '\\Temp\\';
const sha = fs.readFileSync(tmp + 'dw_sha.txt', 'utf8').trim();
const body = fs.readFileSync(tmp + 'dw_release.md', 'utf8').replace('__SHA__', sha);

if (body.includes('__SHA__') || !/[0-9a-f]{64}/.test(body)) {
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

(async () => {
  const r = await fetch(
    'https://api.github.com/repos/h63016401/DiskWarden/releases/378617066',
    {
      method: 'PATCH',
      headers: {
        Authorization: `token ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/vnd.github+json',
      },
      body: JSON.stringify({ body }),
    }
  );
  const j = await r.json();
  if (!r.ok) {
    console.error('FAILED', r.status, j.message);
    process.exit(1);
  }
  // Verify the round-trip: read back what GitHub actually stored. The read can
  // briefly serve a cached copy right after a write, so retry rather than
  // reporting a false failure.
  let check = null;
  let okSha = false;
  let okCode = false;
  let okLang = false;
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, i === 0 ? 1500 : 3000));
    check = await (
      await fetch('https://api.github.com/repos/h63016401/DiskWarden/releases/378617066', {
        headers: { 'Cache-Control': 'no-cache' },
      })
    ).json();
    okSha = check.body.includes(sha);
    okCode = check.body.includes('`docker system df`');
    okLang = check.body.includes('Display language');
    if (okSha && okCode && okLang) break;
  }
  console.log('release updated :', check.html_url);
  console.log('  SHA256 present:', okSha);
  console.log('  code spans ok :', okCode);
  console.log('  language section:', okLang);
  process.exit(okSha && okCode && okLang ? 0 : 1);
})();
