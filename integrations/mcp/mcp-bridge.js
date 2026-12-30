/**
 * MCP Integration Bridge (WP1 — External Services & Capability Ecosystem).
 * Generates DSH-compatible MCP configuration bundles, detects tool-schema drift
 * via SHA-256 hash pinning, and loads curated domain MCP stack presets.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonicalize(value[k])])
    );
  }
  return value;
}

function yamlSingleQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

export class McpBridge {
  constructor() {
    this.pinnedHashes = new Map(); // serverName -> sha256
  }

  /**
   * Computes a deterministic SHA-256 fingerprint of an MCP server's tool list
   * to detect unexpected `listChanged` modifications (including annotations & outputSchema).
   */
  fingerprintToolList(serverName, tools = []) {
    const canonical = JSON.stringify(
      [...tools]
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map((t) => ({
          name: t.name,
          description: t.description ?? '',
          inputSchema: canonicalize(t.inputSchema ?? {}),
          ...(t.outputSchema ? { outputSchema: canonicalize(t.outputSchema) } : {}),
          ...(t.annotations ? { annotations: canonicalize(t.annotations) } : {}),
        }))
    );
    const hash = createHash('sha256').update(canonical).digest('hex');
    const prev = this.pinnedHashes.get(serverName);
    const drifted = prev !== undefined && prev !== hash;
    if (prev === undefined) {
      this.pinnedHashes.set(serverName, hash);
    }
    return { serverName, hash, drifted, previousHash: prev ?? null };
  }

  repin(serverName, newHash) {
    this.pinnedHashes.set(serverName, newHash);
  }

  /**
   * Generates a DSH-compatible configuration-only MCP bundle manifest
   * (`package.json` + `cordis.patch.yml`) for a stdio or Streamable HTTP MCP server.
   */
  generateDshMcpBundle({
    serverId,
    transport = 'stdio',
    command = '',
    args = [],
    url = '',
    envKeys = [],
    description = '',
  }) {
    if (!KEBAB_RE.test(serverId ?? '')) {
      throw new Error('serverId must be kebab-case (^[a-z0-9]+(?:-[a-z0-9]+)*$).');
    }
    if (transport !== 'stdio' && transport !== 'streamable-http') {
      throw new Error(`Unsupported MCP transport '${transport}'. Expected 'stdio' or 'streamable-http'.`);
    }
    const pkgName = `dsh-mcp-${serverId}`;
    const serverConfig =
      transport === 'stdio'
        ? { transport: 'stdio', command, args, envKeys }
        : { transport: 'streamable-http', url, envKeys };

    const packageJson = {
      name: pkgName,
      version: '0.1.0',
      description: description || `DSH MCP bundle for ${serverId}`,
      type: 'module',
      dsh: {
        bundle: {
          patch: './cordis.patch.yml',
        },
      },
    };

    const cordisPatchYml = [
      '- insert:',
      `  - id: mcp-${serverId}`,
      `    name: '@deepseek-ai/dsh-mcp-client'`,
      '    config:',
      `      serverName: ${yamlSingleQuote(serverId)}`,
      `      transport: ${yamlSingleQuote(serverConfig.transport)}`,
      ...(transport === 'stdio'
        ? [`      command: ${yamlSingleQuote(command)}`, `      args: ${JSON.stringify(args)}`]
        : [`      url: ${yamlSingleQuote(url)}`]),
      ...(envKeys.length > 0 ? [`      envKeys: ${JSON.stringify(envKeys)}`] : []),
    ].join('\n');

    return { pkgName, packageJson, cordisPatchYml, serverConfig };
  }

  loadPresetsFile(filePath) {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  }
}
