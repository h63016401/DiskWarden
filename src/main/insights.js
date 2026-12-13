'use strict';

const fs = require('node:fs');
const { WIN_TARGETS } = require('./scanner');

const DAY = 86400000;
const GB = 1024 ** 3;
const MB = 1024 ** 2;
const INTERVAL = 15 * 60000;

// Only these public names can reach the history file or a native notification.
// Project labels and user-defined model folder names stay in the current scan.
const sources = new Map([
  ...['Cursor', 'Windsurf', 'Codex', 'Claude Code', 'Gemini CLI', 'Antigravity',
    'Ollama', 'LM Studio', 'Hugging Face', 'ComfyUI', 'Stable Diffusion'].map(tool => [tool, 'ai']),
  ['docker.buildcache', 'docker'],
  ...WIN_TARGETS.map(item => [item.id, item.group || 'windows']),
]);

function recommendations(items, now = Date.now()) {
  const results = [];
  for (const item of items) {
    if (item.group !== 'tools' || item.kind !== 'cache' || item.risk !== 'safe' ||
        !['Cursor', 'Windsurf'].includes(item.tool) || item.partial ||
        !Number.isSafeInteger(item.reclaimable) || item.reclaimable > item.size ||
        !Number.isFinite(item.modified) || item.modified <= 0) continue;
    // A recent write anywhere in the cache is a reason to hold off. A stale
    // mtime is only a ranking hint, never evidence that a tool is not in use.
    const days = Math.floor((now - item.modified) / DAY);
    if (days < 1 || item.reclaimable < (days >= 7 ? 10 : 100) * MB) continue;
    results.push({ id: item.id, days, bytes: item.reclaimable });
  }
  return results.sort((a, b) => b.bytes - a.bytes || b.days - a.days);
}

function threshold(value) {
  return Number.isFinite(value) && value >= 0.1 && value <= 1000 ? Math.round(value * 10) / 10 : 2;
}

function standardUsage(items,stats) {
  const usage=Object.fromEntries(items.filter(i => !i.partial && sources.get(i.id) === i.group)
    .map(i => [i.id, i.size]));
  if (stats?.buildCacheReclaimable!==undefined) usage['docker.buildcache']=stats.buildCache;
  return usage;
}

function validValues(channel, raw) {
  return Object.fromEntries(Object.entries(raw || {}).filter(([name, size]) =>
    sources.has(name) && (sources.get(name) === 'ai') === (channel === 'ai') &&
    Number.isSafeInteger(size) && size >= 0));
}

// Each channel samples independently. Keep the first measurement in each
// 15-minute interval and the most recent scan, even on repeated manual scans.
function createMonitor({ file, now = Date.now, settings, notify, changed }) {
  let initial;
  try { if (file) initial = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first use */ }
  const history = { standard: [], ai: [] };
  const sent = new Map();
  const recent = at => Number.isFinite(at) && at <= now() && now() - at <= DAY;
  for (const [channel, rows] of Object.entries(history)) {
    const prior = initial?.[channel];
    if (!Array.isArray(prior)) continue;
    for (const row of prior.slice(-100)) {
      if (recent(row?.at)) rows.push({ at: row.at, values: validValues(channel, row.values) });
    }
  }
  for (const [key, at] of Object.entries(initial?.sent || {})) {
    if (sources.has(key) && recent(at)) sent.set(key, at);
  }

  let writes = Promise.resolve();
  function save() {
    if (!file) return writes;
    const payload = JSON.stringify({ ...history, sent: Object.fromEntries(sent) });
    writes = writes.then(async () => {
      await fs.promises.writeFile(file + '.tmp', payload);
      await fs.promises.rename(file + '.tmp', file);
    }).catch(() => { /* a locked profile must not block the scanner */ });
    return writes;
  }

  function report() {
    const limit = threshold(settings().notifyGrowthGB) * GB;
    const increases = [];
    let compared = 0;
    for (const rows of Object.values(history)) {
      const last = rows.at(-1);
      if (!last || !recent(last.at)) continue;
      for (const [name, size] of Object.entries(last.values)) {
        const first = rows.find(r => recent(r.at) && r.at < last.at && Object.hasOwn(r.values, name));
        if (!first) continue;
        compared++;
        const delta = size - first.values[name];
        if (delta > 0) increases.push({
          name, group: sources.get(name), size, delta, from: first.at, at: last.at, alert: delta >= limit,
        });
      }
    }
    increases.sort((a, b) => b.delta - a.delta);
    return { increases, limit, compared };
  }

  function publish(channel) {
    const result = report();
    const alerts = result.increases.filter(i => i.alert && (i.group === 'ai') === (channel === 'ai') &&
      !recent(sent.get(i.name)));
    try {
      if (alerts.length && settings().notificationsEnabled && notify?.(alerts)) {
        for (const item of alerts) sent.set(item.name, now());
      }
    } catch { /* Native notification failures must not invalidate a scan. */ }
    changed?.(result);
    return save();
  }

  function record(channel, values) {
    const at = now();
    for (const id of Object.keys(history)) history[id] = history[id].filter(row => recent(row.at));
    for (const [name, last] of sent) if (!recent(last)) sent.delete(name);
    const rows = history[channel];
    const prev = rows.at(-2);
    if (prev && rows.at(-1).at - prev.at < INTERVAL) rows.pop();
    rows.push({ at, values: validValues(channel, values) });
    history[channel] = rows.slice(-100);
    return publish(channel);
  }

  function resetAI() {
    history.ai = [];
    changed?.(report());
    return save();
  }

  return { record, report, resetAI };
}

module.exports = { createMonitor, recommendations, standardUsage, threshold };
