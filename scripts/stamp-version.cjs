const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const SW_PATH = path.join(PUBLIC_DIR, 'sw.js');
const INDEX_PATH = path.join(PUBLIC_DIR, 'index.html');

const TEXT_EXTS = new Set(['.html', '.js', '.mjs', '.cjs', '.css', '.json', '.svg', '.txt', '.md']);
const SW_RE = /(const\s+CACHE_NAME\s*=\s*['"])makeup-calendar-[a-zA-Z0-9._-]+(['"];)/;
const INDEX_RE = /(<meta\s+name="app-version"\s+content=")makeup-calendar-[a-zA-Z0-9._-]+(")/;

function collectFiles(dir, baseDir = dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(full, baseDir));
    } else if (entry.isFile()) {
      files.push(path.relative(baseDir, full).replace(/\\/g, '/'));
    }
  }
  return files.sort();
}

function readNormalized(fullPath, relPath) {
  const ext = path.extname(relPath).toLowerCase();
  if (!TEXT_EXTS.has(ext)) {
    return fs.readFileSync(fullPath);
  }
  let text = fs.readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n');
  if (relPath === 'sw.js') {
    text = text.replace(SW_RE, '$1__VERSION__$2');
  } else if (relPath === 'index.html') {
    text = text.replace(INDEX_RE, '$1__VERSION__$2');
  }
  return Buffer.from(text, 'utf8');
}

function computePwaVersion() {
  const hash = crypto.createHash('sha256');
  const files = collectFiles(PUBLIC_DIR);
  for (const rel of files) {
    const full = path.join(PUBLIC_DIR, rel);
    hash.update(rel + '\0');
    hash.update(readNormalized(full, rel));
    hash.update('\0');
  }
  return 'makeup-calendar-' + hash.digest('hex').slice(0, 8);
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const expected = computePwaVersion();

  const swRaw = fs.readFileSync(SW_PATH, 'utf8');
  const indexRaw = fs.readFileSync(INDEX_PATH, 'utf8');

  const swMatch = swRaw.match(/const\s+CACHE_NAME\s*=\s*['"](makeup-calendar-[a-zA-Z0-9._-]+)['"];/);
  const indexMatch = indexRaw.match(/<meta\s+name="app-version"\s+content="(makeup-calendar-[a-zA-Z0-9._-]+)"/);

  if (!swMatch || !indexMatch) {
    console.error('Could not find version token in public/sw.js or public/index.html.');
    process.exit(1);
  }

  if (checkOnly) {
    const errors = [];
    if (swMatch[1] !== indexMatch[1]) {
      errors.push(`Mismatch between sw.js (${swMatch[1]}) and index.html (${indexMatch[1]}).`);
    }
    if (swMatch[1] !== expected) {
      errors.push(`Stale version (${swMatch[1]}), expected ${expected}. Run "node scripts/stamp-version.cjs".`);
    }
    if (errors.length) {
      console.error(errors.join('\n'));
      process.exit(1);
    }
    console.log(`PWA version OK: ${expected}`);
    return;
  }

  const nextSw = swRaw.replace(SW_RE, `$1${expected}$2`);
  const nextIndex = indexRaw.replace(INDEX_RE, `$1${expected}$2`);
  if (nextSw !== swRaw) fs.writeFileSync(SW_PATH, nextSw, 'utf8');
  if (nextIndex !== indexRaw) fs.writeFileSync(INDEX_PATH, nextIndex, 'utf8');
  console.log(`Stamped PWA version: ${expected}`);
}

main();
