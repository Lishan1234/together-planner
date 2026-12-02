import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const functionFiles = ['README.md', 'index.js', 'lib/domain.cjs', 'package.json', 'runtime.cjs', 'service.cjs'];
const webFiles = ['activity.js', 'calendar-sports.js', 'cloud-client.js', 'config.js', 'diet.js', 'diet.css', 'fitness.js', 'fitness.css', 'weight.js', 'weight.css', 'todos.js', 'todo-events.js', 'todos.css', 'index.html', 'changelog.html', 'material-wishes.js', 'material-wishes.css', 'planner.css', 'planner.js', 'searchable-select.js', 'searchable-select.css', 'view-model.js', 'weekly-report.js', 'vendor/cloudbase-3.0.1.js', 'vendor/THIRD_PARTY_LICENSES.txt'];

function filesBelow(directory, relative = '') {
  return fs.readdirSync(path.join(directory, relative), { withFileTypes: true }).flatMap(entry => {
    const filename = path.posix.join(relative, entry.name);
    if (entry.isSymbolicLink()) throw new Error('部署目录不能包含符号链接。');
    if (entry.isDirectory()) return filesBelow(directory, filename);
    if (!entry.isFile()) throw new Error('部署目录包含非普通文件。');
    return [filename];
  }).sort();
}

function makeArchive(directory, destination, expectedFiles) {
  const actualFiles = filesBelow(directory);
  if (JSON.stringify(actualFiles) !== JSON.stringify([...expectedFiles].sort())) {
    throw new Error('部署目录的文件与明确允许列表不同；请先检查并重新构建。');
  }
  const temporary = `${destination}.${process.pid}.tmp.zip`;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.rmSync(temporary, { force: true });
  try {
    const packed = spawnSync('/usr/bin/zip', ['-q', '-X', temporary, ...actualFiles], { cwd: directory, encoding: 'utf8' });
    if (packed.status !== 0) throw new Error('压缩失败。');
    const listed = spawnSync('/usr/bin/unzip', ['-Z1', temporary], { encoding: 'utf8' });
    const archiveFiles = listed.stdout.trim().split('\n').sort();
    if (listed.status !== 0 || JSON.stringify(archiveFiles) !== JSON.stringify(actualFiles)) throw new Error('压缩包文件边界验证失败。');
    const integrity = spawnSync('/usr/bin/unzip', ['-tqq', temporary], { encoding: 'utf8' });
    if (integrity.status !== 0) throw new Error('压缩包完整性验证失败。');
    fs.renameSync(temporary, destination);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

makeArchive(path.join(dist, 'cloudfunctions/planner'), path.join(dist, 'cloudfunctions/planner.zip'), functionFiles);
makeArchive(path.join(dist, 'web'), path.join(dist, 'web.zip'), webFiles);
process.stdout.write('部署压缩包已生成并验证：dist/cloudfunctions/planner.zip、dist/web.zip。没有包含本地管理资料，也没有上传云端。\n');
