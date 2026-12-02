import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'apps/miniprogram');
const installation = process.env.WECHAT_DEVTOOLS_PATH || '/Applications/wechatwebdevtools.app';
const compilers = path.join(installation, 'Contents/Resources/app.asar.unpacked/node_modules/wcc-exec');
for (const name of ['wcc', 'wcsc']) {
  if (!fs.existsSync(path.join(compilers, name))) throw new Error('未找到微信官方 ' + name + ' 编译器。请安装微信开发者工具，或设置 WECHAT_DEVTOOLS_PATH 为安装目录。');
}
function walk(directory) { return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(path.join(directory, entry.name)) : [path.relative(source, path.join(directory, entry.name))]); }
const files = walk(source);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'together-native-'));
try {
  for (const [name, extension, output] of [['wcc', '.wxml', 'templates.js'], ['wcsc', '.wxss', 'styles.js']]) {
    const selected = files.filter(file => file.endsWith(extension));
    const target = path.join(temporary, output);
    const result = spawnSync(path.join(compilers, name), ['-o', target, ...selected], { cwd: source, encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
    if (result.error || result.status !== 0 || !fs.existsSync(target) || !fs.statSync(target).size) throw new Error(name + ' 编译失败：\n' + (result.error?.message || result.stderr || result.stdout));
    process.stdout.write('PASS: 微信官方 ' + name + ' 编译 ' + selected.length + ' 个 ' + extension + ' 文件。\n');
  }
  process.stdout.write('以上为原生模板与样式编译；不代表已启动模拟器、已登录微信或已完成真机联调。\n');
} finally { fs.rmSync(temporary, { recursive: true, force: true }); }
