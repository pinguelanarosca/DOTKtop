'use strict';

/**
 * DOTKtop — Ponte direta entre o shell incorporado e native/dotktop-call-monitor.py.
 *
 * - Inicia dotktop-call-monitor.py --native-messaging (framing binário 4 bytes LE)
 *   SEM exigir extensão Chrome instalada no modo principal autônomo.
 * - Respeita o mutex único fcntl.flock: se um host externo (extensão Chrome) já for
 *   dono (exit 24), permanece conectado somente ao socket call-monitor.sock sem
 *   apagar ou roubar a posse.
 * - Usa buffering em bytes para decodificação UTF-8 segura no socket Unix.
 */

const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const fs = require('fs');

const MAX_FRAME_BYTES = 1024 * 1024;

function encodeNativeFrame(obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf-8');
  if (payload.length === 0 || payload.length > MAX_FRAME_BYTES) {
    throw new Error(`native_frame_size_invalid:${payload.length}`);
  }
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  return Buffer.concat([header, payload]);
}

function createNativeFrameDecoder(onMessage) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (len === 0 || len > MAX_FRAME_BYTES) {
        buf = Buffer.alloc(0);
        return;
      }
      if (buf.length < 4 + len) {
        return;
      }
      const slice = buf.subarray(4, 4 + len);
      buf = buf.subarray(4 + len);
      try {
        onMessage(JSON.parse(slice.toString('utf-8')));
      } catch {
        // Ignora frame malformado sem derrubar o monitor
      }
    }
  };
}

class MonitorBridge extends EventEmitter {
  constructor(options = {}) {
    super();
    this.monitorScript = options.monitorScript || path.resolve(__dirname, '..', 'dotktop-call-monitor.py');
    this.stateDir = options.stateDir || path.join(process.env.XDG_STATE_HOME || path.join(process.env.HOME || '', '.local', 'state'), 'dotktop');
    this.configPath = options.configPath || path.join(process.env.XDG_CONFIG_HOME || path.join(process.env.HOME || '', '.config'), 'dotktop', 'config.json');
    this.sockPath = path.join(this.stateDir, 'call-monitor.sock');
    this.child = null;
    this.socket = null;
    this.socketBuf = Buffer.alloc(0);
    this.reconnectTimer = null;
    this.stopping = false;
    this.ownsHost = false;
    this.externalHostActive = false;
    this.pendingAckWaiters = [];
  }

  start() {
    this.stopping = false;
    this._spawnMonitorHost();
    this._connectSocket();
  }

  _buildEnv() {
    return {
      ...process.env,
      XDG_STATE_HOME: path.dirname(this.stateDir),
      XDG_CONFIG_HOME: path.dirname(this.configPath),
    };
  }

  _spawnMonitorHost() {
    if (this.stopping || !fs.existsSync(this.monitorScript)) return;
    const child = spawn('python3', [this.monitorScript, '--native-messaging'], {
      env: this._buildEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    this.ownsHost = true;
    this.externalHostActive = false;

    const decode = createNativeFrameDecoder((msg) => {
      if (msg && msg.cmd === 'attempt_reconnect') {
        this.emit('command', msg);
      } else if (msg && msg.snapshot && typeof msg.snapshot === 'object') {
        this.emit('state', msg.snapshot);
      } else if (msg && typeof msg.state === 'string' && Object.prototype.hasOwnProperty.call(msg, 'alertBanner')) {
        this.emit('state', msg);
      }
      if (msg && typeof msg.ok === 'boolean') {
        this.emit('host-ack', msg);
      }
    });

    child.stdout.on('data', decode);
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf-8').trim();
      if (text) this.emit('host-log', text);
    });
    child.on('exit', (code) => {
      if (this.child === child) this.child = null;
      this.ownsHost = false;
      if (code === 24) {
        // Outro host (ex.: extensão Chrome opt-in) já detém call-monitor-host.lock
        this.externalHostActive = true;
        this.emit('external-host', { code: 24 });
        return;
      }
      if (!this.stopping) {
        this.emit('host-exit', { code });
      }
    });
    child.on('error', (err) => {
      this.ownsHost = false;
      this.emit('host-error', err);
    });
  }

  sendEvent(eventPayload) {
    if (!eventPayload || typeof eventPayload !== 'object') return false;
    if (this.child && this.child.stdin && !this.child.stdin.destroyed && this.ownsHost) {
      try {
        this.child.stdin.write(encodeNativeFrame(eventPayload));
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  _connectSocket() {
    if (this.stopping) return;
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
    if (!fs.existsSync(this.sockPath)) {
      this._scheduleSocketReconnect();
      return;
    }
    const sock = net.createConnection(this.sockPath);
    this.socket = sock;
    this.socketBuf = Buffer.alloc(0);

    sock.on('data', (chunk) => {
      this.socketBuf = this.socketBuf.length ? Buffer.concat([this.socketBuf, chunk]) : Buffer.from(chunk);
      let idx;
      while ((idx = this.socketBuf.indexOf(0x0a)) !== -1) {
        const lineBuf = this.socketBuf.subarray(0, idx);
        this.socketBuf = this.socketBuf.subarray(idx + 1);
        const line = lineBuf.toString('utf-8').trim();
        if (!line) continue;
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        if (parsed && typeof parsed.ack === 'string') {
          this._resolveAckWaiters(parsed);
          if (parsed.snapshot) this.emit('state', parsed.snapshot);
        } else if (parsed && typeof parsed.state === 'string') {
          this.emit('state', parsed);
        }
      }
    });

    sock.on('error', () => {
      // Silenciado aqui; evento close agenda reconexão limpa
    });

    sock.on('close', () => {
      if (this.socket === sock) this.socket = null;
      this._flushPendingAckWaiters(false, null);
      if (!this.stopping) this._scheduleSocketReconnect();
    });
  }

  _scheduleSocketReconnect() {
    if (this.reconnectTimer || this.stopping) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._connectSocket();
    }, 350);
  }

  _resolveAckWaiters(msg) {
    const remaining = [];
    for (const waiter of this.pendingAckWaiters) {
      if (waiter.cmd === msg.ack) {
        clearTimeout(waiter.timer);
        waiter.resolve({ ok: msg.ok === true, snapshot: msg.snapshot || null });
      } else {
        remaining.push(waiter);
      }
    }
    this.pendingAckWaiters = remaining;
  }

  _flushPendingAckWaiters(ok, snapshot) {
    const list = this.pendingAckWaiters;
    this.pendingAckWaiters = [];
    for (const waiter of list) {
      clearTimeout(waiter.timer);
      waiter.resolve({ ok, snapshot });
    }
  }

  sendCommand(cmdName, timeoutMs = 1500) {
    if (!cmdName || typeof cmdName !== 'string') {
      return Promise.resolve({ ok: false, snapshot: null });
    }
    return new Promise((resolve) => {
      if (!fs.existsSync(this.sockPath)) {
        resolve({ ok: false, snapshot: null });
        return;
      }
      const client = net.createConnection(this.sockPath);
      let settled = false;
      let buf = Buffer.alloc(0);

      const finish = (ok, snapshot) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        client.destroy();
        resolve({ ok, snapshot });
      };

      const timer = setTimeout(() => finish(false, null), timeoutMs);

      client.on('connect', () => {
        try {
          client.write(Buffer.from(JSON.stringify({ cmd: cmdName }) + '\n', 'utf-8'));
        } catch {
          finish(false, null);
        }
      });

      client.on('data', (chunk) => {
        buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
        let idx;
        while ((idx = buf.indexOf(0x0a)) !== -1) {
          const line = buf.subarray(0, idx).toString('utf-8').trim();
          buf = buf.subarray(idx + 1);
          if (!line) continue;
          try {
            const parsed = JSON.parse(line);
            if (parsed.ack === cmdName) {
              finish(parsed.ok === true, parsed.snapshot || null);
              return;
            }
          } catch {
            // continua aguardando ACK
          }
        }
      });

      client.on('error', () => finish(false, null));
      client.on('close', () => finish(false, null));
    });
  }

  async stop() {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this._flushPendingAckWaiters(false, null);
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
    const child = this.child;
    this.child = null;
    if (child) {
      await new Promise((resolve) => {
        const force = setTimeout(() => {
          try {
            child.kill('SIGTERM');
          } catch {
            // ignora
          }
          resolve();
        }, 2000);
        child.once('exit', () => {
          clearTimeout(force);
          resolve();
        });
        try {
          if (child.stdin && !child.stdin.destroyed) {
            child.stdin.end();
          } else {
            child.kill('SIGTERM');
          }
        } catch {
          clearTimeout(force);
          resolve();
        }
      });
    }
  }
}

module.exports = {
  encodeNativeFrame,
  createNativeFrameDecoder,
  MonitorBridge,
};
