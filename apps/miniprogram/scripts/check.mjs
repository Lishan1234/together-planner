import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function walk(directory) { return fs.readdirSync(directory, { withFileTypes: true }).flatMap(item => item.isDirectory() ? walk(path.join(directory, item.name)) : [path.join(directory, item.name)]); }
const files = walk(root);
for (const file of files.filter(item => item.endsWith('.json'))) JSON.parse(fs.readFileSync(file, 'utf8'));
const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
for (const entry of app.pages) for (const extension of ['js', 'json', 'wxml', 'wxss']) assert.ok(fs.existsSync(path.join(root, entry + '.' + extension)), entry + '.' + extension);
for (const tab of app.tabBar.list) {
  assert.ok(app.pages.includes(tab.pagePath), 'Tab must point to a registered page');
  for (const name of ['iconPath', 'selectedIconPath']) {
    const icon = path.resolve(root, tab[name] || '');
    assert.ok(tab[name] && icon.startsWith(root + path.sep) && fs.statSync(icon).isFile(), 'Tab icon must exist inside the mini program: ' + tab[name]);
    assert.ok(fs.statSync(icon).size <= 40 * 1024, 'Tab icon must remain below 40 KB');
  }
}
for (const file of files.filter(item => /\.(js|cjs|mjs)$/.test(item))) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  assert.equal(result.status, 0, path.relative(root, file) + '\n' + result.stderr);
}
for (const file of files.filter(item => item.endsWith('.wxml'))) {
  const javascript = fs.readFileSync(file.replace(/\.wxml$/, '.js'), 'utf8');
  const markup = fs.readFileSync(file, 'utf8');
  for (const match of markup.matchAll(/\b(?:bind|catch)(?::[\w-]+|[\w-]+)="([A-Za-z_$][\w$]*)"/g)) assert.ok(new RegExp('\\b' + match[1] + '\\s*\\(').test(javascript), path.relative(root, file) + ': missing handler ' + match[1]);
}
const config = JSON.parse(fs.readFileSync(path.join(root, 'project.config.json'), 'utf8'));
assert.equal(config.appid, 'wx70180ed7c1d9c64d');
const production = files.filter(item => item.endsWith('.js') && !item.includes(path.sep + 'tests' + path.sep)).map(item => fs.readFileSync(item, 'utf8')).join('\n');
assert.ok(!/wx\.cloud\.database|setWidgetState|data-actor|fakeSeed/.test(production), 'Client must not write shared database directly or impersonate a member');
console.log('PASS: native page/component assets, JSON, JavaScript syntax, WXML handlers, supplied AppID, and RPC-only shared writes.');
