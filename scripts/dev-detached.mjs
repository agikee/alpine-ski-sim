import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backend = process.argv[3] === 'backend';
const PORT = backend ? 5191 : 5189;
const URL = backend ? `http://127.0.0.1:${PORT}/api/report-auth` : `http://localhost:${PORT}/`;
const PID_FILE = `/tmp/alpine-ski-${PORT}.pid`;
const LOG_FILE = `/tmp/alpine-ski-${PORT}.log`;
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VITE_BIN = path.join(PROJECT_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const args = backend ? ['--env-file-if-exists=server/.env', path.join(PROJECT_ROOT, 'server/feedback-service.mjs')] : [VITE_BIN, '--port', String(PORT), '--strictPort'];
const EXEC_ARGS = ` ${args.join(' ')}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readPidFile() {
  try {
    const raw = fs.readFileSync(PID_FILE, 'utf8').trim();
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function getPortPids() {
  try {
    const out = execFileSync('lsof', [`-tiTCP:${PORT}`, '-sTCP:LISTEN'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out
      .split(/\s+/)
      .map((line) => Number.parseInt(line.trim(), 10))
      .filter((pid) => Number.isInteger(pid) && pid > 0);
  } catch {
    return [];
  }
}

function checkHttpReady() {
  return new Promise((resolve) => {
    const req = http.get(URL, { timeout: 1000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => {
      resolve(false);
    });
  });
}

function isWorkspaceServer(pid) {
  if (!isPidAlive(pid)) return false;
  try {
    const command = execFileSync('ps', ['-ww', '-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return command.endsWith(EXEC_ARGS) && path.basename(command.slice(0, -EXEC_ARGS.length)) === 'node';
  } catch {
    return false;
  }
}

function removePidFileIfCurrent(pid) {
  if (fs.existsSync(PID_FILE) && readPidFile() === pid) fs.unlinkSync(PID_FILE);
}

async function stopServer() {
  const filePid = readPidFile();
  const targets = [...new Set([filePid, ...getPortPids()])].filter(isWorkspaceServer);
  for (const pid of targets) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  const deadline = Date.now() + 3000;
  while (targets.some(isWorkspaceServer) && Date.now() < deadline) await sleep(150);
  if (targets.some(isWorkspaceServer)) {
    console.error(`Alpine server did not stop on port ${PORT}.`);
    return 1;
  }
  removePidFileIfCurrent(filePid);
  console.log(targets.length > 0
    ? `Stopped Alpine server on port ${PORT}.`
    : `No Alpine server from this workspace is running on port ${PORT}.`);
  return 0;
}

function printLogTail(lines = 25) {
  try {
    const content = fs.readFileSync(LOG_FILE, 'utf8');
    const tail = content.trim().split('\n').slice(-lines).join('\n');
    if (tail) console.error(tail);
  } catch {
    // ignore missing log
  }
}

async function startServer() {
  const portPids = getPortPids();
  if (portPids.length > 0 || await checkHttpReady()) {
    const serverPid = portPids.find(isWorkspaceServer);
    if (serverPid && await checkHttpReady()) {
      fs.writeFileSync(PID_FILE, `${serverPid}\n`, 'utf8');
      console.log(`Detached Alpine server already running (PID ${serverPid}) at ${URL}`);
      return 0;
    }
    console.error(`Port ${PORT} is occupied or the Alpine server is still starting.`);
    return 1;
  }

  const logFd = fs.openSync(LOG_FILE, 'a');
  const child = spawn(process.execPath, args, {
    cwd: PROJECT_ROOT,
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: backend ? { ...process.env, ALPINE_FEEDBACK_PORT: String(PORT), ALPINE_FEEDBACK_HOST: '127.0.0.1' } : process.env,
  });
  child.on('error', (error) => console.error(error.message));
  child.unref();
  fs.closeSync(logFd);

  const deadline = Date.now() + 6000;
  while (Date.now() < deadline && isPidAlive(child.pid)) {
    if (getPortPids().includes(child.pid) && await checkHttpReady()) {
      fs.writeFileSync(PID_FILE, `${child.pid}\n`, 'utf8');
      console.log(`Started detached Alpine server (PID ${child.pid}) at ${URL} (log: ${LOG_FILE})`);
      return 0;
    }
    await sleep(150);
  }
  if (isWorkspaceServer(child.pid)) child.kill('SIGTERM');

  console.error(`Failed to start detached Alpine server on port ${PORT}. Recent log output:`);
  printLogTail();
  return 1;
}

async function statusServer(backendStatus) {
  const filePid = readPidFile();
  const filePidAlive = filePid !== null && isPidAlive(filePid);
  const portPids = getPortPids();
  const serverPids = portPids.filter(isWorkspaceServer);
  const ready = serverPids.length > 0 && await checkHttpReady();

  console.log(
    JSON.stringify(
      {
        url: URL,
        pidFile: PID_FILE,
        filePid,
        filePidAlive,
        portPids,
        serverPids,
        httpReady: Boolean(ready && (!backendStatus || backendStatus.httpReady)),
        logFile: LOG_FILE,
        ...(backendStatus && { backend: backendStatus }),
      },
      null,
      2,
    ),
  );

  return ready && (!backendStatus || backendStatus.httpReady) ? 0 : 1;
}

async function main() {
  const command = process.argv[2] ?? 'start';
  if (!backend && command === 'status') {
    const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'status', 'backend'], { encoding: 'utf8' });
    const api = result.stdout?.trim() ? JSON.parse(result.stdout) : { httpReady: false };
    process.exitCode = await statusServer(api);
    return;
  }
  if (!backend && ['start', 'restart', 'stop'].includes(command)) {
    // Both detached processes use the same ownership and health checks.
    try {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), command, 'backend'], { stdio: 'inherit' });
    } catch {
      if (command !== 'stop') { process.exitCode = 1; return; }
      process.exitCode = 1;
    }
  }
  switch (command) {
    case 'start':
      process.exitCode = await startServer();
      break;
    case 'stop':
      process.exitCode = await stopServer() || process.exitCode;
      break;
    case 'restart':
      process.exitCode = await stopServer() || await startServer();
      break;
    case 'status':
      process.exitCode = await statusServer();
      break;
    default:
      console.error(`Unknown command: ${command}. Expected start | stop | restart | status.`);
      process.exitCode = 1;
  }
}

await main();
