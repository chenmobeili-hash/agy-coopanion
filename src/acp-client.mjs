import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

/**
 * JSON-RPC 2.0 over NDJSON stdio client for `agy acp`.
 */
export class AcpClient extends EventEmitter {
  /**
   * @param {object} [options]
   * @param {string} [options.agyPath]
   * @param {string[]} [options.extraFlags]
   */
  constructor(options = {}) {
    super();
    this.agyPath = options.agyPath || process.env.AGY_PATH || 'agy';
    this.extraFlags = Array.isArray(options.extraFlags) ? [...options.extraFlags] : [];
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stdoutBuffer = '';
    this.stderrTail = '';
    this.disposed = false;
  }

  /**
   * Start the `agy acp` child process.
   * Tries direct spawn first (`shell: false`), falling back to `agy.exe` or `shell: true` on ENOENT on Windows.
   */
  async start() {
    if (this.proc) return;
    const args = ['acp', ...this.extraFlags];
    this.proc = await this.#spawnAgy(args);

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', chunk => this.#onStdout(chunk));

    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', chunk => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
      this.emit('stderr', chunk);
    });

    this.proc.on('error', error => {
      this.#rejectAllPending(error);
      if (!this.disposed) this.emit('error', error);
    });

    this.proc.on('exit', (code, signal) => {
      const err = new Error(`agy acp exited (code=${code}, signal=${signal})${this.stderrTail ? `: ${this.stderrTail.trim()}` : ''}`);
      this.#rejectAllPending(err);
      this.proc = null;
      this.emit('exit', { code, signal, stderr: this.stderrTail });
    });
  }

  async #spawnAgy(args) {
    const candidates = [this.agyPath];
    if (process.platform === 'win32' && this.agyPath === 'agy') {
      candidates.push('agy.exe');
    }

    let lastError;
    for (const cmd of candidates) {
      try {
        return await this.#trySpawn(cmd, args, false);
      } catch (err) {
        lastError = err;
        if (err?.code !== 'ENOENT') throw err;
      }
    }

    if (process.platform === 'win32') {
      return await this.#trySpawn(this.agyPath, args, true);
    }
    throw lastError;
  }

  #trySpawn(cmd, args, useShell) {
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: useShell,
        windowsHide: true,
      });
      const onError = err => {
        child.off('spawn', onSpawn);
        reject(err);
      };
      const onSpawn = () => {
        child.off('error', onError);
        resolve(child);
      };
      child.once('error', onError);
      child.once('spawn', onSpawn);
    });
  }

  #onStdout(chunk) {
    this.stdoutBuffer += chunk;
    let idx;
    while ((idx = this.stdoutBuffer.indexOf('\n')) !== -1) {
      const line = this.stdoutBuffer.slice(0, idx).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        this.emit('stderr', `[acp-client] non-JSON line: ${line.slice(0, 200)}\n`);
        continue;
      }
      this.#dispatchMessage(msg);
    }
  }

  #dispatchMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    // Server-initiated request (has both id and method)
    if (msg.id !== undefined && typeof msg.method === 'string') {
      const respond = result => this.#write({ jsonrpc: '2.0', id: msg.id, result });
      const reject = (code, message, data) =>
        this.#write({ jsonrpc: '2.0', id: msg.id, error: { code, message, ...(data !== undefined ? { data } : {}) } });

      if (this.listenerCount('request') > 0) {
        this.emit('request', { id: msg.id, method: msg.method, params: msg.params, respond, reject });
      } else {
        // Safe default so server-initiated requests never hang
        if (msg.method === 'session/request_permission') {
          const rejectOpt = msg.params?.options?.find(o => o.kind === 'reject_once') ?? msg.params?.options?.[0];
          respond(
            rejectOpt
              ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
              : { outcome: { outcome: 'cancelled' } },
          );
        } else {
          reject(-32601, `Unhandled client request: ${msg.method}`);
        }
      }
      return;
    }

    // Response to our request
    if (msg.id !== undefined && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) {
        const err = new Error(msg.error.message || `ACP error (${msg.error.code})`);
        err.code = msg.error.code;
        err.data = msg.error.data;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Notification
    if (typeof msg.method === 'string') {
      if (msg.method === 'session/update') {
        this.emit('update', msg.params);
      } else {
        this.emit('notification', msg);
      }
    }
  }

  #write(payload) {
    if (!this.proc?.stdin?.writable) {
      throw new Error('agy acp stdin is not writable');
    }
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  request(method, params) {
    if (this.disposed || !this.proc) {
      return Promise.reject(new Error('AcpClient is not running'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      try {
        this.#write({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  notify(method, params) {
    if (this.disposed || !this.proc) return;
    this.#write({ jsonrpc: '2.0', method, params });
  }

  #rejectAllPending(err) {
    for (const [, entry] of this.pending) {
      entry.reject(err);
    }
    this.pending.clear();
  }

  async initialize() {
    await this.start();
    return this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
    });
  }

  newSession(cwd, mcpServers = []) {
    return this.request('session/new', { cwd, mcpServers });
  }

  listSessions() {
    return this.request('session/list', {});
  }

  async resumeSession(sessionId, cwd) {
    try {
      return await this.request('session/resume', { sessionId, cwd, mcpServers: [] });
    } catch {
      return await this.request('session/load', { sessionId, cwd, mcpServers: [] });
    }
  }

  setConfigOption(sessionId, configId, value) {
    return this.request('session/set_config_option', { sessionId, configId, value });
  }

  prompt(sessionId, text) {
    return this.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text }],
    });
  }

  cancel(sessionId) {
    this.notify('session/cancel', { sessionId });
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const child = this.proc;
    this.#rejectAllPending(new Error('AcpClient disposed'));
    if (!child) return;

    await new Promise(resolve => {
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
        resolve();
      }, 2000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        child.stdin?.end();
        child.kill();
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
    this.proc = null;
  }
}
