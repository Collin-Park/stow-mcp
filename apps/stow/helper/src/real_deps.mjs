// @ts-check
// The only file that touches `process`, node:net, node:tls and node:fs (api-link-v1 section 6.1).
// It also reads `install-lines.json` and `src/tools.json` with the real fs.

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import { readFileSync, realpathSync } from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { C } from './constants.mjs';

/** @typedef {import('./cli.mjs').Deps} Deps */

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPAWN_MAX_BYTES = 1024 * 1024;
const ROUTE_PROBE_PORT = 9;

/** @param {string} file @returns {any} */
const readJson = (file) => JSON.parse(readFileSync(path.join(PACKAGE_ROOT, file), 'utf8'));

/**
 * Which local address the OS would use to reach the probe address: a UDP "connect" sends nothing (spec 2.4 step 1).
 * @returns {Promise<string | null>}
 */
function routeAddress() {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    let settled = false;
    /** @param {string | null} value */
    const done = (value) => {
      if (settled) return;
      settled = true;
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve(value);
    };
    socket.on('error', () => done(null));
    try {
      socket.connect(ROUTE_PROBE_PORT, C.routeProbeAddress, () => {
        try {
          done(socket.address().address);
        } catch {
          done(null);
        }
      });
    } catch {
      done(null);
    }
  });
}

/** Never a shell: the program is started by its path with an argument list. @type {Deps['spawn']} */
const spawn = (file, args, opts = {}) => new Promise((resolve) => {
  execFile(file, args, { env: opts.env, cwd: opts.cwd, windowsHide: true, maxBuffer: SPAWN_MAX_BYTES, encoding: 'utf8' }, (error, stdout, stderr) => {
    const exit = error !== null && typeof error === 'object' && 'code' in error ? error.code : 0;
    resolve({ code: typeof exit === 'number' ? exit : error === null ? 0 : null, stdout: String(stdout), stderr: String(stderr) });
  });
});

/** The script that is running, with links resolved: a start through the npx link names the package file itself. @returns {string} */
function scriptPath() {
  const argv1 = process.argv[1] ?? '';
  try {
    return realpathSync(argv1);
  } catch {
    return path.resolve(argv1);
  }
}

/**
 * @returns {Deps}
 */
export function realDeps() {
  return {
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    isTTY: process.stdin.isTTY === true && process.stdout.isTTY === true,
    env: process.env,
    cwd: process.cwd(),
    homedir: os.homedir(),
    platform: /** @type {'darwin' | 'linux' | 'win32'} */ (process.platform),
    clock: {
      now: () => Date.now(),
      setTimer: (ms, cb) => {
        const timer = setTimeout(cb, ms);
        return { cancel: () => clearTimeout(timer) };
      },
    },
    randomBytes: (n) => randomBytes(n),
    net: { createServer: net.createServer, connect: net.connect, networkInterfaces: os.networkInterfaces, routeAddress },
    tls: { connect: tls.connect, createServer: tls.createServer, createSecureContext: tls.createSecureContext, TLSSocket: tls.TLSSocket },
    fs: fsp,
    spawn,
    hostname: os.hostname(),
    execPath: process.execPath,
    scriptPath: scriptPath(),
    nodeVersion: process.versions.node,
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    packageRoot: PACKAGE_ROOT,
    installLines: readJson('install-lines.json'),
    toolsJson: readJson('src/tools.json'),
    onSignal: (signal, cb) => {
      process.on(signal, cb);
      return () => { process.off(signal, cb); };
    },
  };
}
