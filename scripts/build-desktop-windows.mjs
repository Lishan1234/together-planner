import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const usage = '用法：node scripts/build-desktop-windows.mjs [--arch x64|arm64] [--output /绝对路径/浮窗.zip]';
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(usage);
  process.exit(0);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const machines = new Map([['x64', 0x8664], ['arm64', 0xaa64]]);
const project = path.join(root, 'apps', 'desktop', 'windows', 'TodoFloat.Windows.csproj');
const instructions = path.join(root, 'apps', 'desktop', 'Windows-使用说明.txt');
const archiveTool = process.platform === 'win32'
  ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  : process.platform === 'darwin' ? '/usr/bin/tar' : 'bsdtar';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${path.basename(command)} 执行失败。${result.stderr?.trim() ?? ''}`);
  }
  return result.stdout;
}

function filesBelow(directory, relative = '') {
  return fs.readdirSync(path.join(directory, relative), { withFileTypes: true }).flatMap(entry => {
    const filename = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) return filesBelow(directory, filename);
    if (!entry.isFile()) throw new Error(`发布目录含非普通文件：${filename}`);
    return [filename];
  }).sort();
}

function verifyArchitecture(filename, architecture) {
  const bytes = fs.readFileSync(filename);
  const offset = bytes.length >= 64 ? bytes.readUInt32LE(0x3c) : -1;
  if (offset < 64 || offset + 6 > bytes.length || bytes.readUInt16LE(0) !== 0x5a4d ||
      bytes.readUInt32LE(offset) !== 0x4550 || bytes.readUInt16LE(offset + 4) !== machines.get(architecture)) {
    throw new Error(`${path.basename(filename)} 不是 Windows ${architecture} 程序。`);
  }
}

function copyRuntimeNotices(build, publish, architecture) {
  const { packageFolders } = JSON.parse(fs.readFileSync(
    path.join(build, 'obj', 'TodoFloat.Windows', 'project.assets.json'), 'utf8'));
  const { libraries } = JSON.parse(fs.readFileSync(path.join(publish, 'TodoFloat.deps.json'), 'utf8'));
  const packs = [
    [`Microsoft.NETCore.App.Runtime.win-${architecture}`, {
      'LICENSE.TXT': 'DotNet-LICENSE.txt',
      'THIRD-PARTY-NOTICES.TXT': 'DotNet-THIRD-PARTY-NOTICES.txt',
    }],
    [`Microsoft.WindowsDesktop.App.Runtime.win-${architecture}`, {
      LICENSE: 'WindowsDesktop-LICENSE.txt',
    }],
  ];
  for (const [pack, notices] of packs) {
    const library = Object.keys(libraries).find(name => name.startsWith(`runtimepack.${pack}/`));
    const relativeDirectory = library?.slice('runtimepack.'.length).toLowerCase();
    const directory = relativeDirectory && Object.keys(packageFolders)
      .map(folder => path.join(folder, relativeDirectory)).find(folder => fs.existsSync(folder));
    if (!directory) throw new Error(`找不到 ${pack} 的分发许可文件。`);
    for (const [source, destination] of Object.entries(notices)) {
      fs.copyFileSync(path.join(directory, source), path.join(publish, destination));
    }
  }
}

let temporary;
let archiveTemporary;
try {
  let architecture = 'x64';
  let output;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const value = args[++index];
    if (arg === '--arch' && machines.has(value)) architecture = value;
    else if (arg === '--output' && value?.toLowerCase().endsWith('.zip')) output = path.resolve(value);
    else throw new Error(usage);
  }

  const folderName = `TodoFloat-Windows-${architecture}`;
  output ??= path.join(root, 'outputs', `${folderName}.zip`);
  for (const file of [project, instructions]) {
    if (!fs.existsSync(file)) throw new Error(`缺少 Windows 浮窗构建所需文件：${file}`);
  }
  const dotnet = spawnSync('dotnet', ['--list-sdks'], { encoding: 'utf8' });
  if (dotnet.status !== 0 || !/^10\./m.test(dotnet.stdout)) {
    throw new Error('构建需要 .NET 10 SDK，请安装后确保 dotnet 在 PATH 中。');
  }

  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'together-todo-windows-'));
  const publish = path.join(temporary, folderName);
  const build = path.join(temporary, 'build');
  run('dotnet', [
    'publish', project, '-c', 'Release', '-r', `win-${architecture}`, '--self-contained', 'true',
    '-p:EnableWindowsTargeting=true', '-p:DebugType=None', '-p:DebugSymbols=false',
    '--artifacts-path', build, '--output', publish,
  ], { cwd: root, stdio: 'inherit', timeout: 480_000 });

  fs.copyFileSync(instructions, path.join(publish, '使用说明.txt'));
  copyRuntimeNotices(build, publish, architecture);
  const files = filesBelow(publish);
  const requiredFiles = ['TodoFloat.exe', 'coreclr.dll', 'Microsoft.Web.WebView2.Core.dll',
    'Microsoft.Web.WebView2.WinForms.dll', 'WebView2-LICENSE.txt', 'WebView2-NOTICE.txt'];
  for (const required of requiredFiles) {
    if (!files.includes(required)) throw new Error(`发布目录缺少 ${required}。`);
  }
  verifyArchitecture(path.join(publish, 'TodoFloat.exe'), architecture);
  const loader = files.find(file => file === 'WebView2Loader.dll') ??
    files.find(file => file === `runtimes/win-${architecture}/native/WebView2Loader.dll`);
  if (!loader) throw new Error('发布目录缺少对应架构的 WebView2Loader.dll。');
  verifyArchitecture(path.join(publish, loader), architecture);

  fs.mkdirSync(path.dirname(output), { recursive: true });
  archiveTemporary = fs.mkdtempSync(path.join(path.dirname(output), '.todo-float-'));
  const archive = path.join(archiveTemporary, 'package.zip');
  run(archiveTool, ['-a', '-cf', archive, '-C', temporary, folderName], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  const archived = run(archiveTool, ['-tf', archive]).trim().split(/\r?\n/)
    .filter(entry => !entry.endsWith('/')).sort();
  const expected = files.map(file => `${folderName}/${file}`);
  if (JSON.stringify(archived) !== JSON.stringify(expected)) throw new Error('ZIP 中的文件与发布目录不一致。');
  run(archiveTool, ['-xOf', archive], { stdio: ['ignore', 'ignore', 'pipe'] });
  fs.renameSync(archive, output);
  console.log(`已构建并验证 ZIP：${output}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  for (const directory of [archiveTemporary, temporary]) {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
}
