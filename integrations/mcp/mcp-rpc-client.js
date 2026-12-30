/**
 * MCP JSON-RPC 2.0 Client (zero external dependencies, Node >= 18.20 ESM).
 * Supports:
 *   - stdio transport (child_process.spawn + newline-delimited JSON-RPC)
 *   - Streamable HTTP transport (fetch + JSON-RPC + Mcp-Session-Id + SSE parsing)
 *   - mock transport ('mock') for deterministic offline testing
 *   - Optional McpBridge SHA-256 tool-list drift pinning
 */

import { spawn } from 'node:child_process';
import { McpBridge } from './mcp-bridge.js';

export const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || !value) {
    throw new TypeError(`${label} must be a non-empty string.`);
  }
}

export class McpRpcClient {
  constructor({
    serverName = 'mcp-server',
    transport = 'mock',
    command = '',
    args = [],
    env = undefined,
    cwd = undefined,
    url = '',
    headers = {},
    timeoutMs, requestTimeoutMs = timeoutMs ?? 30000,
    protocolVersion = DEFAULT_PROTOCOL_VERSION,
    mcpBridge, bridge = mcpBridge ?? new McpBridge(),
    mockTools = [],
    mockHandlers = {},
    mockServerInfo = { name: 'mock-mcp-server', version: '1.0.0' },
    fetchImpl = globalThis.fetch,
  } = {}) {
    if (!['stdio', 'streamable-http', 'mock'].includes(transport)) {
      throw new Error(`Unsupported MCP transport: '${transport}'`);
    }
    if (transport === 'streamable-http' && typeof fetchImpl !== 'function') {
      throw new TypeError('streamable-http transport requires a fetch implementation.');
    }
    this.serverName = serverName;
    this.transport = transport;
    this.command = command;
    this.args = args;
    this.env = env;
    this.cwd = cwd;
    this.url = url;
    this.headers = { ...headers };
    if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0) throw new RangeError('Invalid request timeout');
    this.requestTimeoutMs = requestTimeoutMs;
    this._approvedTools = null;
    this._checking = false;
    this.protocolVersion = protocolVersion;
    this.bridge = bridge;
    this.mockTools = [...mockTools];
    this.mockHandlers = mockHandlers;
    this.mockServerInfo = mockServerInfo;
    this.fetchImpl = fetchImpl;

    this._nextId = 1;
    this._closed = false;
    this._initialized = false;
    this._sessionId = null;
    this.serverCapabilities = null;
    this.serverInfo = null;

    this._proc = null;
    this._stdoutBuffer = '';
    this._stderrBuffer = '';
    this._pending = new Map(); // id -> { resolve, reject, timer }
  }

  buildRequest(method, params = undefined) {
    assertNonEmptyString(method, 'JSON-RPC method');
    return {
      jsonrpc: '2.0',
      id: this._nextId++,
      method,
      ...(params !== undefined && { params }),
    };
  }

  buildNotification(method, params = undefined) {
    assertNonEmptyString(method, 'JSON-RPC notification method');
    return {
      jsonrpc: '2.0',
      method,
      ...(params !== undefined && { params }),
    };
  }

  parseResponse(raw, expectedId = undefined) {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object' || parsed.jsonrpc !== '2.0') {
      throw new Error('Invalid JSON-RPC 2.0 response: missing jsonrpc="2.0"');
    }
    const hasResult = Object.hasOwn(parsed, 'result');
    const hasError = Object.hasOwn(parsed, 'error') && parsed.error !== undefined;
    if (!hasResult && !hasError) {
      throw new Error('Invalid JSON-RPC 2.0 response: must contain either "result" or "error".');
    }
    if (expectedId !== undefined && parsed.id !== expectedId) {
      throw new Error(`JSON-RPC response id mismatch: expected ${expectedId}, got ${parsed.id}.`);
    }
    if (hasError) {
      const err = new Error(parsed.error.message || 'MCP JSON-RPC error');
      err.code = parsed.error.code;
      err.data = parsed.error.data;
      err.rpcId = parsed.id;
      throw err;
    }
    return {
      jsonrpc: '2.0',
      id: parsed.id,
      result: parsed.result,
    };
  }

  _ensureStdioProcess() {
    if (this._proc) return;
    if (!this.command) {
      throw new Error('stdio transport requires a command.');
    }
    const proc = spawn(this.command, this.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      // The client receives only variables the operator explicitly supplied plus the process path.
      env: { PATH: process.env.PATH, ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}), ...this.env },
      cwd: this.cwd,
    });
    this._proc = proc;

    proc.stdin.on('error', (err) => {
      this._rejectAllPending(new Error(`MCP stdio stdin error: ${err.message}`));
    });

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      this._stdoutBuffer += chunk;
      let idx;
      while ((idx = this._stdoutBuffer.indexOf('\n')) !== -1) {
        const line = this._stdoutBuffer.slice(0, idx).trim();
        this._stdoutBuffer = this._stdoutBuffer.slice(idx + 1);
        if (line) this._handleStdioLine(line);
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      this._stderrBuffer += chunk;
      if (this._stderrBuffer.length > 16384) {
        this._stderrBuffer = this._stderrBuffer.slice(-16384);
      }
    });

    proc.on('error', (err) => {
      if (this._proc === proc) this._proc = null;
      this._rejectAllPending(new Error(`MCP stdio process error: ${err.message}`));
    });

    proc.on('close', (code, signal) => {
      if (this._stdoutBuffer.trim()) {
        this._handleStdioLine(this._stdoutBuffer.trim());
      }
      this._stdoutBuffer = '';
      this._stderrBuffer = '';
      if (this._proc === proc) this._proc = null;
      this._rejectAllPending(
        new Error(`MCP stdio process exited (code=${code}, signal=${signal || 'none'})`),
      );
    });
  }

  _handleStdioLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return; // ignore non-JSON diagnostic lines on stdout
    }
    if (!message || typeof message !== 'object' || message.id === undefined || message.id === null) {
      return; // server notification
    }
    const pending = this._pending.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this._pending.delete(message.id);
    try {
      pending.resolve(this.parseResponse(message, message.id));
    } catch (err) {
      pending.reject(err);
    }
  }

  _rejectAllPending(error) {
    for (const [id, pending] of this._pending.entries()) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this._pending.delete(id);
    }
  }

  _buildHttpHeaders() {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...this.headers,
    };
    if (this._sessionId) {
      headers['Mcp-Session-Id'] = this._sessionId;
    }
    return headers;
  }

  async sendRequest(method, params = undefined) {
    if (this._closed) {
      throw new Error(`McpRpcClient '${this.serverName}' is closed.`);
    }
    const frame = this.buildRequest(method, params);

    if (this.transport === 'mock') return this._sendMock(frame);
    if (this.transport === 'stdio') return this._sendStdio(frame);
    return this._sendHttp(frame);
  }

  async sendNotification(method, params = undefined) {
    if (this._closed) return;
    const frame = this.buildNotification(method, params);

    if (this.transport === 'mock') return;
    if (this.transport === 'stdio') {
      this._ensureStdioProcess();
      this._proc.stdin.write(`${JSON.stringify(frame)}\n`);
      return;
    }
    if (!this.url) throw new Error('streamable-http transport requires a url.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      const response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: this._buildHttpHeaders(),
        body: JSON.stringify(frame),
        signal: controller.signal,
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`MCP HTTP ${response.status} for notification '${method}': ${text.slice(0, 240)}`);
      }
      await response.body?.cancel?.();
    } finally {
      clearTimeout(timer);
    }
  }

  _sendStdio(frame) {
    this._ensureStdioProcess();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(frame.id);
        reject(new Error(`MCP stdio timeout after ${this.requestTimeoutMs}ms for '${frame.method}'`));
      }, this.requestTimeoutMs);
      this._pending.set(frame.id, { resolve, reject, timer });
      try {
        this._proc.stdin.write(`${JSON.stringify(frame)}\n`);
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(frame.id);
        reject(err);
      }
    });
  }

  _parseSseResponse(bodyText, frame) {
    const blocks = bodyText.split(/\r?\n\r?\n/);
    let lastValid = null;
    for (const block of blocks) {
      const dataLines = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) continue;
      const payload = dataLines.join('\n').trim();
      if (!payload || payload === '[DONE]') continue;
      let parsed;
      try { parsed = JSON.parse(payload); } catch { continue; }
      if (parsed && typeof parsed === 'object' && parsed.id === frame.id) {
        return this.parseResponse(parsed, frame.id);
      }
    }
    throw new Error(`MCP SSE stream returned no matching JSON-RPC payload for '${frame.method}'.`);
  }

  async _sendHttp(frame) {
    if (!this.url) {
      throw new Error('streamable-http transport requires a url.');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      const response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: this._buildHttpHeaders(),
        body: JSON.stringify(frame),
        signal: controller.signal,
      });

      const sessionHeader = response.headers.get('mcp-session-id');
      if (sessionHeader) {
        this._sessionId = sessionHeader;
      }

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`MCP HTTP ${response.status} for '${frame.method}': ${text.slice(0, 240)}`);
      }

      const contentType = response.headers.get('content-type') ?? '';
      const bodyText = await response.text();
      if (contentType.includes('text/event-stream')) {
        return this._parseSseResponse(bodyText, frame);
      }
      return this.parseResponse(bodyText, frame.id);
    } finally {
      clearTimeout(timer);
    }
  }

  async _sendMock(frame) {
    const { id, method, params = {} } = frame;
    if (method === 'initialize') {
      return this.parseResponse(
        {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: this.protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: this.mockServerInfo,
          },
        },
        id,
      );
    }
    if (method === 'tools/list') {
      return this.parseResponse(
        {
          jsonrpc: '2.0',
          id,
          result: { tools: this.mockTools.map((t) => ({ ...t })) },
        },
        id,
      );
    }
    if (method === 'tools/call') {
      const toolName = params.name;
      const toolArgs = params.arguments ?? {};
      const fn =
        typeof this.mockHandlers === 'function'
          ? (a) => this.mockHandlers(toolName, a)
          : this.mockHandlers?.[toolName];

      if (typeof fn !== 'function') {
        return this.parseResponse(
          {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Mock tool not found: '${toolName}'` },
          },
          id,
        );
      }

      const out = await fn(toolArgs);
      const result =
        out && typeof out === 'object' && Array.isArray(out.content)
          ? out
          : {
              content: [
                {
                  type: 'text',
                  text: typeof out === 'string' ? out : out === undefined ? 'null' : JSON.stringify(out),
                },
              ],
            };
      return this.parseResponse({ jsonrpc: '2.0', id, result }, id);
    }
    return this.parseResponse(
      {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unsupported mock method: '${method}'` },
      },
      id,
    );
  }

  async initialize(clientInfo = { name: 'gih-dsh', version: '2.2.0' }) {
    const res = await this.sendRequest('initialize', {
      protocolVersion: this.protocolVersion,
      capabilities: {
        roots: { listChanged: false },
      },
      clientInfo,
    });
    this.serverCapabilities = res.result?.capabilities ?? {};
    this.serverInfo = res.result?.serverInfo ?? null;
    this._initialized = true;
    await this.sendNotification('notifications/initialized');
    return res.result;
  }

  async listTools({ cursor = undefined, checkDrift = true } = {}) {
    if (this._checking) throw new Error('A catalog refresh is already in progress');
    this._checking = true;
    if (checkDrift) this._approvedTools = null;
    try {
      const tools = [], cursors = new Set(), names = new Set();
      let nextCursor = cursor;
      if (checkDrift && cursor !== undefined) throw new Error('Checked listings must start with the first page');
      do {
        if (cursors.size >= 100 || cursors.has(nextCursor)) throw new Error('Invalid or excessive MCP pagination');
        cursors.add(nextCursor);
        const res = await this.sendRequest('tools/list', nextCursor ? { cursor: nextCursor } : undefined);
        if (!Array.isArray(res.result?.tools)) throw new Error('Invalid tools/list response');
        for (const tool of res.result.tools) {
          assertNonEmptyString(tool?.name, 'Tool name');
          if (names.has(tool.name)) throw new Error('Duplicate MCP tool name');
          names.add(tool.name);
          tools.push(tool);
        }
        nextCursor = res.result.nextCursor ?? null;
        if (nextCursor !== null) assertNonEmptyString(nextCursor, 'MCP cursor');
      } while (nextCursor !== null && checkDrift);
      if (!checkDrift) return { tools, nextCursor, drift: null };
      this.bridge ??= new McpBridge();
      const drift = this.bridge.fingerprintToolList(this.serverName, tools);
      if (!drift.drifted) this._approvedTools = names;
      return { tools, nextCursor, drift };
    } finally {
      this._checking = false;
    }
  }

  async callTool(name, args = {}) {
    assertNonEmptyString(name, 'Tool name');
    if (!this._approvedTools?.has(name)) throw new Error('Tool has no accepted catalog entry. Review drift and run listTools() first.');
    const res = await this.sendRequest('tools/call', {
      name,
      arguments: args,
    });
    return res.result;
  }

  async close() {
    if (this._closed) return;
    this._closed = true;
    this._rejectAllPending(new Error(`McpRpcClient '${this.serverName}' closed.`));

    if (this.transport === 'stdio' && this._proc) {
      const proc = this._proc;
      this._proc = null;
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(killTimer);
          proc.off('close', finish);
          resolve();
        };
        const killTimer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} finish(); }, 1000);
        killTimer.unref();
        proc.once('close', finish);
        proc.stdin.end();
        proc.kill('SIGTERM');
      });
    }

    if (this.transport === 'streamable-http' && this._sessionId && this.url) {
      const sessionId = this._sessionId;
      this._sessionId = null;
      try {
        const res = await this.fetchImpl(this.url, {
          method: 'DELETE',
          headers: {
            ...this.headers,
            'Mcp-Session-Id': sessionId,
          },
        });
        await res.body?.cancel?.();
      } catch {
        // best-effort HTTP session teardown during close()
      }
    }
  }

  getStatus() {
    return {
      serverName: this.serverName,
      transport: this.transport,
      initialized: this._initialized,
      closed: this._closed,
      sessionId: this._sessionId,
      serverInfo: this.serverInfo,
      pendingCount: this._pending.size,
    };
  }
}
