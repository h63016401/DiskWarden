// The catalogues must have the same keys, or one language shows English (or a
// raw key) where the other shows copy. verify:i18n catches that only for
// strings on screen at the time; this checks every key, offline, in a second.
//
// It also checks that each key's placeholders match across languages: a
// translation that drops {size} silently shows a sentence with no number.

const { CATALOGUES } = require('../src/shared/i18n');

const langs = Object.keys(CATALOGUES);
const base = CATALOGUES.en;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (!cond) fail += 1;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
};

const placeholders = (s) => [...String(s).matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort().join(',');

for (const lang of langs) {
  if (lang === 'en') continue;
  const table = CATALOGUES[lang];
  const missing = Object.keys(base).filter((k) => !(k in table));
  const extra = Object.keys(table).filter((k) => !(k in base));
  check(`${lang}: every English key is translated`, missing.length === 0, missing.slice(0, 8).join(', '));
  check(`${lang}: no keys without an English counterpart`, extra.length === 0, extra.slice(0, 8).join(', '));

  const badVars = Object.keys(base).filter((k) => k in table && placeholders(base[k]) !== placeholders(table[k]));
  check(`${lang}: placeholders match English`, badVars.length === 0, badVars.slice(0, 8).join(', '));

  const empty = Object.keys(table).filter((k) => !String(table[k]).trim());
  check(`${lang}: no empty strings`, empty.length === 0, empty.slice(0, 8).join(', '));
}

console.log(`\n${Object.keys(base).length} keys · ${langs.length} languages`);
if (fail) {
  console.log('FAILED');
  process.exit(1);
}
console.log('catalogue OK');
