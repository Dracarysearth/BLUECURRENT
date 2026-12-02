import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sdk from '@ammora-protocol/sdk';

// Every named import from '@ammora-protocol/sdk' anywhere under src/ must exist in the
// pinned SDK build. This catches renamed or removed SDK exports before deployment, and it
// stays accurate as the code changes because it reads the real import statements.

const srcDir = fileURLToPath(new URL('../src', import.meta.url));

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(?:js|jsx)$/.test(name) ? [path] : [];
  });
}

function sdkImports(source) {
  const names = [];
  const pattern = /import\s*\{([^}]*)\}\s*from\s*['"]@ammora-protocol\/sdk['"]/g;
  for (const match of source.matchAll(pattern)) {
    for (const part of match[1].replace(/\/\/.*$/gm, '').split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (name) names.push(name);
    }
  }
  return names;
}

test('every SDK import used by the application exists in the installed SDK', () => {
  const missing = [];
  let total = 0;
  for (const file of sourceFiles(srcDir)) {
    for (const name of sdkImports(readFileSync(file, 'utf8'))) {
      total += 1;
      if (!(name in sdk)) missing.push(relative(srcDir, file) + ': ' + name);
    }
  }
  assert.ok(total > 0, 'No SDK imports were found; the import scanner is broken.');
  assert.deepEqual(missing, [], 'Missing SDK exports: ' + missing.join(', '));
});
