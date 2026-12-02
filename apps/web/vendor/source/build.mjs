import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const destination = path.dirname(here);
process.chdir(here);
const result = await build({
  absWorkingDir: here,
  entryPoints: ['entry.js'], bundle: true, platform: 'browser', format: 'iife',
  target: 'es2020', minify: true, legalComments: 'inline',
  outfile: path.join(destination, 'cloudbase-3.0.1.js'), metafile: true,
});
const packages = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  const parts = input.split('/');
  if (parts[0] === 'node_modules') packages.add(parts.slice(0, parts[1].startsWith('@') ? 3 : 2).join('/'));
}
const notices = ['THIRD-PARTY NOTICES\nCloudBase JavaScript SDK 3.0.1 browser bundle\n\nThis file preserves license/notice texts from packages included in the bundle.\nThe bundle also preserves source legal comments inline.\n'];
const isc = `ISC License (SPDX reference text; the published package declares ISC but does not include a copyright notice)

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
`;
function walk(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap(item => {
    if (item.name === 'node_modules') return [];
    const full = path.join(folder, item.name);
    return item.isDirectory() ? walk(full) : item.isFile() ? [full] : [];
  });
}
for (const folder of [...packages].sort()) {
  const data = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
  const files = walk(folder).filter(file => /^(license|licence|copying|notice)/i.test(path.basename(file))).sort();
  notices.push('\n' + '='.repeat(78) + '\n' + data.name + '@' + data.version + '\nDeclared license: ' + (data.license || 'unspecified') + '\nSource: https://registry.npmjs.org/' + data.name.replace('/', '%2f') + '/' + data.version + '\n');
  for (const file of files) notices.push('\n--- ' + path.relative(folder, file) + ' ---\n' + fs.readFileSync(file, 'utf8') + '\n');
  if (!files.length) {
    if (data.name !== '@cloudbase/database' || data.license !== 'ISC') throw new Error(`Missing license notice: ${data.name}`);
    notices.push('\n' + isc + '\n');
  }
}
fs.writeFileSync(path.join(destination, 'THIRD_PARTY_LICENSES.txt'), notices.join(''));
const expected = JSON.parse(fs.readFileSync(path.join(here, 'SHA256SUMS.json'), 'utf8'));
for (const name of ['cloudbase-3.0.1.js', 'THIRD_PARTY_LICENSES.txt']) {
  const hash = createHash('sha256').update(fs.readFileSync(path.join(destination, name))).digest('hex');
  if (hash !== expected[name]) throw new Error(`Rebuilt ${name} differs: ${hash}`);
  console.log(`${name}: ${hash}`);
}
