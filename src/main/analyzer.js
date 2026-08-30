'use strict';
// Disk usage analyser.
//
// One walk, three products: a size tree for the sunburst, the largest files,
// and size-collision groups that duplicate detection can refine. Walking a
// tree is the expensive part (measured ~29k files/s on this machine, so a
// full C: is 1.5-2.5 minutes) and doing it three times for three features
// would be three times the cost for the same bytes.
//
// Everything here is read-only. Deleting is cleaner.js's job.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

// Directories that are never worth walking: reparse points into other volumes,
// and system state that is either locked or meaningless to a size report.
const SKIP_DIRS = new Set([
  'System Volume Information',
  '$Recycle.Bin',
  '$RECYCLE.BIN',
  'Config.Msi',
  'Recovery',
  'DumpStack.log.tmp',
]);

const SKIP_FULL = [
  /^[A-Z]:\\Windows\\CSC$/i,
  /^[A-Z]:\\Windows\\ServiceProfiles/i,
  /\\AppData\\Local\\Application Data$/i, // legacy junction loop
  /\\AppData\\Local\\History$/i,
];

function shouldSkip(full, name) {
  if (SKIP_DIRS.has(name)) return true;
  return SKIP_FULL.some((re) => re.test(full));
}

/** Cancellation token shared with the caller. */
class Cancel {
  constructor() {
    this.cancelled = false;
  }
  cancel() {
    this.cancelled = true;
  }
}

/**
 * Walk a tree, collecting a size tree plus the largest files.
 *
 * @param {string} root       directory to walk
 * @param {object} opts
 * @param {number} opts.depth      tree depth to keep (deeper dirs still counted,
 *                                 just folded into their ancestor)
 * @param {number} opts.topFiles   how many large files to track
 * @param {Cancel} opts.cancel     cancellation token
 * @param {function} opts.onProgress called with {files, dirs, bytes, current}
 */
async function analyze(root, opts = {}) {
  const depth = opts.depth ?? 4;
  const topN = opts.topFiles ?? 200;
  const cancel = opts.cancel || new Cancel();
  const onProgress = opts.onProgress;

  // Electron patches fs so a .asar archive behaves like a directory — and in
  // that mode stat() reports its size as ZERO. Measured: app.asar came back as
  // 0 bytes with the shim and 167,458 without it. Every Electron app on the
  // user's disk (VS Code, Slack, Discord…) ships one, so leaving the shim on
  // silently under-reports all of them. noAsar turns archives back into the
  // ordinary files they are on disk, which is what a size report wants.
  const hadNoAsar = process.noAsar;
  process.noAsar = true;

  const started = Date.now();
  let files = 0;
  let dirs = 0;
  let bytes = 0;
  let lastTick = 0;

  // Min-heap would be tidier; for 200 entries a sorted splice is simpler and
  // the comparison cost is nothing next to the I/O.
  const largest = [];
  let smallestKept = 0;

  // size -> [paths]; the cheap half of duplicate detection. Files with a unique
  // size cannot be duplicates, so only collisions ever need hashing.
  const bySize = new Map();

  const makeNode = (name, full) => ({
    name,
    path: full,
    size: 0,
    files: 0,
    children: [],
  });

  const rootNode = makeNode(path.basename(root) || root, root);

  async function walk(dir, node, level) {
    if (cancel.cancelled) return;

    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return; // permission denied, vanished, locked
    }
    dirs += 1;

    for (const e of entries) {
      if (cancel.cancelled) return;
      const full = path.join(dir, e.name);

      if (e.isSymbolicLink()) continue; // never follow: junction loops are real

      if (e.isDirectory()) {
        if (shouldSkip(full, e.name)) continue;
        // Below the kept depth we still need the bytes, so walk into a
        // throwaway node and fold its total into the parent.
        const keep = level < depth;
        const child = makeNode(e.name, full);
        await walk(full, child, level + 1);
        node.size += child.size;
        node.files += child.files;
        if (keep && child.size > 0) node.children.push(child);
      } else if (e.isFile()) {
        let st;
        try {
          st = await fsp.stat(full);
        } catch {
          continue;
        }
        const sz = st.size;
        node.size += sz;
        node.files += 1;
        files += 1;
        bytes += sz;

        if (sz > smallestKept || largest.length < topN) {
          const rec = { path: full, size: sz, mtime: st.mtimeMs };
          const at = largest.findIndex((x) => x.size < sz);
          if (at === -1) largest.push(rec);
          else largest.splice(at, 0, rec);
          if (largest.length > topN) largest.pop();
          smallestKept = largest.length ? largest[largest.length - 1].size : 0;
        }

        // Only track sizes worth de-duplicating; tiny files dominate the map
        // and are never worth reclaiming.
        if (sz >= 1048576) {
          const list = bySize.get(sz);
          if (list) list.push(full);
          else bySize.set(sz, [full]);
        }

        const now = Date.now();
        if (onProgress && now - lastTick > 120) {
          lastTick = now;
          onProgress({ files, dirs, bytes, current: dir });
        }
      }
    }
  }

  try {
    await walk(root, rootNode, 0);
  } finally {
    // Restore, or the rest of the app loses its ability to read from inside
    // its own archive.
    process.noAsar = hadNoAsar;
  }

  // Sort every level once, at the end, largest first.
  const sortTree = (n) => {
    n.children.sort((a, b) => b.size - a.size);
    n.children.forEach(sortTree);
  };
  sortTree(rootNode);

  return {
    root: rootNode,
    largest: largest.slice(0, topN),
    sizeGroups: [...bySize.entries()].filter(([, v]) => v.length > 1),
    stats: { files, dirs, bytes, ms: Date.now() - started, cancelled: cancel.cancelled },
  };
}

/**
 * Turn size collisions into confirmed duplicate groups.
 *
 * Hashing every candidate end-to-end is the obvious approach and the wrong
 * one: two 4 GB files that differ in their first block cost 8 GB of reads to
 * separate. Hash a 64 KB head first, and only files that still agree get the
 * full read.
 */
async function findDuplicates(sizeGroups, opts = {}) {
  const cancel = opts.cancel || new Cancel();
  const onProgress = opts.onProgress;
  const maxGroups = opts.maxGroups ?? 400;

  // Same reason as in analyze(): read archives as the files they are, not as
  // the directories Electron pretends they are.
  const hadNoAsar = process.noAsar;
  process.noAsar = true;

  const hashPart = (file, bytesToRead) =>
    new Promise((resolve) => {
      const h = crypto.createHash('sha1');
      const s = fs.createReadStream(file, { start: 0, end: bytesToRead - 1 });
      s.on('data', (d) => h.update(d));
      s.on('end', () => resolve(h.digest('hex')));
      s.on('error', () => resolve(null));
    });

  const hashFull = (file) =>
    new Promise((resolve) => {
      const h = crypto.createHash('sha1');
      const s = fs.createReadStream(file);
      s.on('data', (d) => h.update(d));
      s.on('end', () => resolve(h.digest('hex')));
      s.on('error', () => resolve(null));
    });

  // Biggest first: that is where the reclaimable space is.
  const candidates = sizeGroups
    .slice()
    .sort((a, b) => b[0] * (b[1].length - 1) - a[0] * (a[1].length - 1))
    .slice(0, maxGroups);

  const groups = [];
  let done = 0;

  try {
    for (const [size, paths] of candidates) {
      if (cancel.cancelled) break;

      // Stage 1: 64 KB head.
      const byHead = new Map();
      for (const p of paths) {
        if (cancel.cancelled) break;
        const h = await hashPart(p, Math.min(65536, size));
        if (!h) continue;
        const l = byHead.get(h);
        if (l) l.push(p);
        else byHead.set(h, [p]);
      }

      // Stage 2: full hash, only for files that survived stage 1.
      for (const [, sameHead] of byHead) {
        if (sameHead.length < 2) continue;
        if (cancel.cancelled) break;

        // A head match on a file that fits inside the head IS a full match.
        if (size <= 65536) {
          groups.push({ size, paths: sameHead, wasted: size * (sameHead.length - 1) });
          continue;
        }
        const byFull = new Map();
        for (const p of sameHead) {
          const h = await hashFull(p);
          if (!h) continue;
          const l = byFull.get(h);
          if (l) l.push(p);
          else byFull.set(h, [p]);
        }
        for (const [, same] of byFull) {
          if (same.length > 1) {
            groups.push({ size, paths: same, wasted: size * (same.length - 1) });
          }
        }
      }

      done += 1;
      onProgress?.({ done, total: candidates.length });
    }
  } finally {
    process.noAsar = hadNoAsar;
  }

  groups.sort((a, b) => b.wasted - a.wasted);
  return {
    groups,
    wasted: groups.reduce((a, b) => a + b.wasted, 0),
    cancelled: cancel.cancelled,
  };
}

/** Drives available to analyse. */
async function listDrives() {
  const out = [];
  for (let c = 67; c <= 90; c += 1) {
    const letter = String.fromCharCode(c);
    const root = `${letter}:\\`;
    try {
      await fsp.access(root);
      out.push(root);
    } catch { /* not present */ }
  }
  return out;
}

module.exports = { analyze, findDuplicates, listDrives, Cancel };
