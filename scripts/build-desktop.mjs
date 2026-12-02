import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
let output;
let startURL = 'https://cloudbase-6gpof2vod07c2f48-1378679147.tcloudbaseapp.com/together/';
for (let index = 0; index < args.length; index++) {
  if (args[index] === '--output' && args[index + 1]) output = path.resolve(args[++index]);
  else if (args[index] === '--url' && args[index + 1]) startURL = args[++index];
  else throw new Error('用法：node scripts/build-desktop.mjs [--output /绝对路径/Todo浮窗.app] [--url https://…]');
}
const parsedURL = new URL(startURL);
if (!['http:', 'https:'].includes(parsedURL.protocol) || parsedURL.username || parsedURL.password) throw new Error('--url 需要是不带用户名密码的 HTTP(S) 地址。');
const demo = ['127.0.0.1', 'localhost', '[::1]'].includes(parsedURL.hostname);
const bundleID = demo ? 'com.togetherplanner.todofloat.demo' : 'com.togetherplanner.todofloat';
const urlScheme = demo ? 'togethertodo-demo' : 'togethertodo';
const appName = demo ? '待办浮窗演示' : '待办浮窗';
output ??= path.join(root, 'outputs', demo ? 'Todo浮窗-演示.app' : 'Todo浮窗-线上.app');
const escapeXML = text => text.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]);
if (process.platform !== 'darwin') throw new Error('桌面浮窗需要在 macOS 上构建。');
if (!output.endsWith('.app')) throw new Error('输出路径需要以 .app 结尾。');
if (fs.existsSync(output) && !fs.existsSync(path.join(output, 'Contents', 'MacOS', 'TodoFloat'))) {
  throw new Error('输出位置已有其他文件，请选择新的 .app 路径。');
}
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'together-todo-desktop-'));
const bundle = path.join(staging, 'Todo浮窗.app');
const contents = path.join(bundle, 'Contents');
const executable = path.join(contents, 'MacOS', 'TodoFloat');
const armMachine = spawnSync('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8' });
const targetArch = armMachine.status===0 && armMachine.stdout.trim()==='1' ? 'arm64' : 'x86_64';
try {
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true });
  const compiled = spawnSync('xcrun', ['swiftc', '-O', '-target', `${targetArch}-apple-macos13.0`,
    '-parse-as-library', '-framework', 'AppKit', '-framework', 'WebKit', '-module-cache-path', path.join(os.tmpdir(), 'together-todo-swift-module-cache'),
    path.join(root, 'apps', 'desktop', 'TodoFloat.swift'), '-o', executable], { encoding: 'utf8', timeout: 120000 });
  if (compiled.error || compiled.status !== 0) throw new Error(compiled.error?.message || compiled.stderr || 'Swift 编译失败。');
  fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>TodoFloat</string>
<key>CFBundleIdentifier</key><string>${bundleID}</string>
<key>CFBundleName</key><string>${appName}</string>
<key>CFBundleDisplayName</key><string>${appName}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0.1</string>
<key>CFBundleVersion</key><string>2</string>
<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLName</key><string>${bundleID}</string><key>CFBundleTypeRole</key><string>Viewer</string><key>CFBundleURLSchemes</key><array><string>${urlScheme}</string></array></dict></array>
<key>TodoFloatStartURL</key><string>${escapeXML(startURL)}</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>LSUIElement</key><true/>
<key>NSHighResolutionCapable</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
`);
  const signed = spawnSync('codesign', ['--force', '--sign', '-', bundle], { encoding: 'utf8', timeout: 30000 });
  if (signed.error || signed.status !== 0) throw new Error(signed.error?.message || signed.stderr || '本地签名失败。');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  if (fs.existsSync(output)) fs.rmSync(output, { recursive: true });
  fs.cpSync(bundle, output, { recursive: true });
  console.log(`已构建：${output}\n默认地址：${startURL}\n此脚本未启动程序、未安装或上传任何内容。`);
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
