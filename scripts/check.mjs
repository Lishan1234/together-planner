import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (entry.name.startsWith('.') || ['node_modules', 'dist'].includes(entry.name)) return [];
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}
function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, `${args.join(' ')}\n${result.stderr || result.stdout}`);
  return result.stdout;
}
const files = walk(root);
for (const file of files.filter(file => file.endsWith('.json'))) JSON.parse(fs.readFileSync(file, 'utf8'));
for (const file of files.filter(file => /\.(?:js|mjs|cjs)$/.test(file) && !file.includes(`${path.sep}apps${path.sep}miniprogram${path.sep}`))) run(['--check', file]);
process.stdout.write(run(['apps/miniprogram/scripts/check.mjs']));

const index = fs.readFileSync(path.join(root, 'apps/web/index.html'), 'utf8');
for (const match of index.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)) {
  if (/^(?:https?:|data:|#)/.test(match[1])) continue;
  const local = path.resolve(root, 'apps/web', match[1]);
  assert.ok(local.startsWith(path.join(root, 'apps/web') + path.sep), 'Web asset path must stay in public web directory');
  assert.ok(fs.existsSync(local), `Missing web asset ${match[1]}`);
}
const clientSources = ['planner.js', 'cloud-client.js', 'view-model.js'].map(file => fs.readFileSync(path.join(root, 'apps/web', file), 'utf8')).join('\n');
assert.ok(!/setWidgetState|\bdata-actor\b|\bwx\.cloud\.database\b/.test(clientSources), 'Production web client must use authenticated shared service');
const functionPackage = JSON.parse(fs.readFileSync(path.join(root, 'cloudfunctions/planner/package.json'), 'utf8'));
assert.equal(functionPackage.dependencies['@cloudbase/node-sdk'], '3.18.1');
assert.equal(functionPackage.dependencies['wx-server-sdk'], '3.0.1');
assert.ok(fs.existsSync(path.join(root, 'packages/domain/index.cjs')), 'Shared business model must exist before packaging');

const context = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(root, 'apps/web/config.js'), 'utf8'), context, { timeout: 1000 });
const webConfig = context.window.PLANNER_CONFIG;
const miniConfig = require(path.join(root, 'apps/miniprogram/config.js'));
assert.ok(webConfig && typeof webConfig === 'object', 'Web public configuration must exist');
if (webConfig.envId && miniConfig.cloudEnv) assert.equal(webConfig.envId, miniConfig.cloudEnv, 'Web and mini program must use one shared environment');
assert.equal(webConfig.functionName, 'planner');
assert.equal(miniConfig.functionName, 'planner');
if (process.argv.includes('--configured')) {
  assert.ok(webConfig.envId && webConfig.region && webConfig.publishableKey && miniConfig.cloudEnv, 'Fill in both public environment configurations and the actual region before deployment');
}
process.stdout.write('PASS: web asset references, source syntax, JSON, shared function packaging and public configuration consistency.\n');
const missing=[];
if(!webConfig.envId || !miniConfig.cloudEnv)missing.push('云环境 ID');
if(!webConfig.region)missing.push('实际所属地域');
if(!webConfig.publishableKey)missing.push('网页公开客户端 Key');
if(missing.length)process.stdout.write(`待配置：${missing.join(' / ')}；检查通过不代表已经上线。\n`);
