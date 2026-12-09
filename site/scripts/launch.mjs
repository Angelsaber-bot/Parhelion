import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { fork, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { APP_ID, projectId } from './http.mjs';
import { terminalText } from './terminal-language.mjs';

export const DEFAULT_PORT = 4173;
export function portsFrom(value = String(DEFAULT_PORT)) {
  if (!/^\d+$/.test(value)) throw new Error(terminalText('端口必须是 1024 至 65535 之间的整数。', 'The port must be an integer between 1024 and 65535.'));
  const first = Number(value);
  if (first < 1024 ||
    first > 65535) throw new Error(terminalText('端口必须是 1024 至 65535 之间的整数。', 'The port must be an integer between 1024 and 65535.'));
  return Array.from({ length: Math.min(20, 65536 - first) }, (_, i) => first + i);
}
export function probe(port) {
  return new Promise((resolve) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: '/__parhelion/health', timeout: 350 }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; if (text.length > 4096) req.destroy(); });
      res.on('end',
        () => {
          try {
            resolve(res.statusCode === 200 ? JSON.parse(text) : null);
          } catch {
            resolve(null);
          }
        });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}
export function openBrowser(url) {
  if (process.env.PARHELION_NO_OPEN === '1') return;
  if (process.platform !== 'darwin') {
    console.log(terminalText(`在浏览器中打开 ${url}`, `Open ${url} in your browser.`));
    return;
  }
  const open = spawn('/usr/bin/open', [url], { stdio: 'ignore' });
  open.once('error',
    () => console.log(terminalText(`未能打开浏览器，请手动访问 ${url}`, `Could not open the browser. Visit ${url}`)));
  open.once('exit',
    (code) => {
      if (code) console.log(terminalText(`未能打开浏览器，请手动访问 ${url}`, `Could not open the browser. Visit ${url}`));
    });
}
function startChild(root, port) {
  const child = fork(path.join(root, 'dist', 'server.cjs'), [root, String(port)], {
    cwd: root, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); fn(value); };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish(reject, new Error(terminalText('本地服务器启动超时。', 'The local server timed out during startup.')));
    },
      20000);
    child.on('error', (e) => finish(reject, e));
    child.on('message', (message) => {
      if (message?.event === 'ready') finish(resolve, { child, port });
      if (message?.event === 'error') {
        const error = Object.assign(new Error(message.message), { code: message.code });
        finish(reject, error);
      }
    });
    child.once('exit',
      (code,
        signal) => finish(reject,
          Object.assign(new Error(terminalText(`服务器已退出（${signal ??
            code}）。`, `The server exited (${signal ??
            code}).`)),
            { code: code === 20 ? 'EADDRINUSE' : 'START_ERROR' })));
  });
}
export async function launch({
  root = fileURLToPath(new URL('..', import.meta.url)),
  ports = portsFrom(process.env.PARHELION_PORT),
  browser = true } = {}) {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error(terminalText('请安装 22 或更高版本的运行环境：https://nodejs.org',
    'Install Node.js 22 or newer from https://nodejs.org.'));
  root = await fs.realpath(root);
  const arenaGuard = path.join(root, '..', 'arena-game/scripts/local-install.mjs');
  let hasArenaGuard = false; try { await fs.access(arenaGuard); hasArenaGuard = true; } catch { }
  if (hasArenaGuard) {
    const {
      pathToFileURL } = await import('node:url');
    const {
      ensureLocalArena } = await import(pathToFileURL(arenaGuard).href);
    await ensureLocalArena(root);
  }
  let build;
  try {
    build = JSON.parse(await fs.readFile(path.join(root, 'dist/build.json'), 'utf8'));
    for (const file of ['dist/server.cjs',
      'dist/public/index.html',
      'dist/public/arena/index.html',
      'dist/public/world/index.html']) await fs.access(path.join(root, file));
  } catch {
    throw new Error(terminalText('预构建网站文件缺失，请先在网站目录执行构建命令：npm run build',
      'The website build is missing. Run npm run build in the site directory.'));
  }
  const id = projectId(root);
  async function record(port, pid) {
    const state = { app: APP_ID, projectId: id, buildId: build.buildId, port, pid };
    const temporary = path.join(root, `.parhelion-launch-${process.pid}-${Math.random().toString(16).slice(2)}.tmp`);
    try {
      await fs.writeFile(temporary, JSON.stringify(state) + '\n', { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, path.join(root, '.parhelion-launch.json'));
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => { });
      throw new Error(terminalText('无法保存启动状态。请将游戏移到可写入的文件夹后重试。',
        'Cannot save launcher state. Move the game to a writable folder and try again.'),
        { cause: error });
    }
  }
  const isOurs = (health) => health?.app === APP_ID &&
    health.projectId === id &&
    health.buildId === build.buildId &&
    health.ready === true;
  const found = await Promise.all(ports.map(async (port) => ({ port, health: await probe(port) })));
  const reused = found.find(({ health }) => isOurs(health));
  if (found.some(({
    health }) => health?.app === APP_ID &&
    health.projectId === id &&
    health.buildId !== build.buildId)) console.log(terminalText('旧版本仍在运行。请关闭旧终端，使用下面的新地址。',
      'An older build is running. Close its terminal and use the new address below.'));
  if (reused) {
    const url = `http://127.0.0.1:${reused.port}/`;
    console.log(terminalText(`幻日已启动：${url}`, `Parhelion is already running at ${url}`));
    if (browser) openBrowser(url);
    return { url, port: reused.port, reused: true, child: null };
  }
  for (const port of ports) {
    try {
      const { child } = await startChild(root, port);
      const health = await probe(port);
      if (!isOurs(health)) {
        child.kill('SIGTERM');
        throw new Error(terminalText('服务器启动检查失败。', 'The server failed its startup check.'));
      }
      try { await record(port, child.pid); } catch (error) { child.kill('SIGTERM'); throw error; }
      child.once('exit', async () => {
        try {
          const stateFile = path.join(root, '.parhelion-launch.json');
          const current = JSON.parse(await fs.readFile(stateFile, 'utf8'));
          if (current.pid === child.pid) await fs.rm(stateFile, { force: true });
        } catch {
          /* Already removed or replaced. */
        }
      });
      const url = `http://127.0.0.1:${port}/`;
      console.log(terminalText(`幻日已启动：${url}\n关闭本窗口即可停止本地服务。`,
        `Parhelion is running at ${url}\nClose this window to stop the local server.`));
      if (browser) openBrowser(url);
      return { url, port, reused: false, child };
    } catch (e) {
      if (e.code !== 'EADDRINUSE') throw e;
      // Concurrent double-click: the other instance may have just won this port.
      const health = await probe(port);
      if (isOurs(health)) {
        const url = `http://127.0.0.1:${port}/`;
        console.log(terminalText(`幻日已启动：${url}`, `Parhelion is already running at ${url}`));
        if (browser) openBrowser(url);
        return { url, port, reused: true, child: null };
      }
      console.log(terminalText(`端口 ${port} 已占用，正在尝试下一端口。`, `Port ${port} is in use. Trying the next port.`));
    }
  }
  throw new Error(terminalText(`端口 ${ports[0]} 至 ${ports.at(-1)} 均已占用。`,
    `Ports ${ports[0]}–${ports.at(-1)} are all in use.`));
}

async function main() {
  const result = await launch();
  if (!result.child) return;
  const child = result.child;
  let stopping = false;
  const stop = () => { stopping = true; child.kill('SIGTERM'); };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, stop);
  const code = await new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  if (!stopping &&
    code !== 0) throw new Error(terminalText(`本地服务器意外退出（${code}）。请重新启动。`,
      `The local server exited unexpectedly (${code}). Restart the game.`));
}
if (process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => {
    console.error(terminalText(`启动失败：${e.message}`, `Launch failed: ${e.message}`));
    process.exitCode = 1;
  });
