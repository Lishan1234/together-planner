import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const check = spawnSync(process.execPath, ['scripts/check.mjs'], { cwd: root, stdio: 'inherit' });
if (check.status !== 0) process.exit(check.status || 1);

const output = path.join(root, 'dist');
const staging = path.join(root, `.dist-staging-${process.pid}`);
const allowedAssets = new Set(['.js', '.json', '.txt', '.wxml', '.wxss', '.html', '.css', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico', '.woff', '.woff2']);
const publicVendorFiles = new Set(['cloudbase-3.0.1.js', 'THIRD_PARTY_LICENSES.txt']);
function copyAssets(source, destination) {
  fs.mkdirSync(destination, { recursive: true });
  for (const item of fs.readdirSync(source, { withFileTypes: true })) {
    if (item.name.startsWith('.') || ['tests', 'scripts', 'node_modules', 'project.private.config.json'].includes(item.name)) continue;
    if (source === path.join(root, 'apps/web/vendor') && !publicVendorFiles.has(item.name)) continue;
    const from = path.join(source, item.name);
    const to = path.join(destination, item.name);
    if (item.isDirectory()) copyAssets(from, to);
    else if (allowedAssets.has(path.extname(item.name))) fs.copyFileSync(from, to);
  }
}
try {
  fs.rmSync(staging, { recursive: true, force: true });
  copyAssets(path.join(root, 'apps/web'), path.join(staging, 'web'));
  // Every release points at its exact assets, even while older copies remain
  // cached in a browser or CDN. Keep source paths simple for local checks.
  const webIndex=path.join(staging, 'web/index.html');
  fs.writeFileSync(webIndex,fs.readFileSync(webIndex,'utf8').replace(/\b(src|href)="([^"?#]+)"/g,(match,attribute,asset)=>{
    if (/^(?:https?:|data:|#)/.test(asset))return match;
    const bytes=fs.readFileSync(path.join(staging,'web',asset));
    const version=createHash('sha256').update(bytes).digest('hex').slice(0,16);
    return `${attribute}="${asset}?v=${version}"`;
  }));
  copyAssets(path.join(root, 'apps/miniprogram'), path.join(staging, 'miniprogram'));
  const projectPath = path.join(staging, 'miniprogram/project.config.json');
  const project = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
  project.miniprogramRoot = './';
  project.cloudfunctionRoot = '../cloudfunctions/';
  fs.writeFileSync(projectPath, JSON.stringify(project, null, 2) + '\n');

  const functionOut = path.join(staging, 'cloudfunctions/planner');
  fs.mkdirSync(path.join(functionOut, 'lib'), { recursive: true });
  for (const filename of ['index.js', 'service.cjs', 'runtime.cjs', 'package.json', 'README.md']) fs.copyFileSync(path.join(root, 'cloudfunctions/planner', filename), path.join(functionOut, filename));
  fs.copyFileSync(path.join(root, 'packages/domain/index.cjs'), path.join(functionOut, 'lib/domain.cjs'));
  fs.writeFileSync(path.join(staging, 'DEPLOYMENT.txt'), '这是待部署源码包，不表示已经上线。\n网页：web/\n微信开发者工具导入：miniprogram/\n共享云函数：cloudfunctions/planner/（上传时云端安装依赖）\n请按照根 README 配置云环境、两名成员和 ADMINONLY 数据库权限。\n不要将整个 dist 上传为公开网站；网页托管只上传 web/。\n');
  fs.rmSync(output, { recursive: true, force: true });
  fs.renameSync(staging, output);
  process.stdout.write('构建完成：dist/web、dist/miniprogram、dist/cloudfunctions/planner。没有上传或修改云端资源。\n');
} catch (error) {
  fs.rmSync(staging, { recursive: true, force: true });
  throw error;
}
