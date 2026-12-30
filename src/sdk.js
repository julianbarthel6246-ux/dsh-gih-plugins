/**
 * GIH-DSH Developer SDK (Part 15).
 * Provides capability contract validation, DSH plugin scaffold generation,
 * and host/contract compatibility checks for third-party DSH plugin authors.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeContractHash } from './capability-registry.js';
import { inputContract } from './local-tools.js';

export function validateCapabilityContract(toolDef) {
  const errors = [];
  const warnings = [];
  if (!toolDef || typeof toolDef !== 'object') {
    return { ok: false, errors: ['Tool definition must be an object'], warnings };
  }
  if (typeof toolDef.name !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(toolDef.name)) {
    errors.push('name must match ^[a-z][a-z0-9_]{1,63}$');
  }
  if (!toolDef.description || typeof toolDef.description !== 'string' || toolDef.description.length < 8) {
    errors.push('description must be a clear string (>= 8 chars)');
  }
  if (typeof toolDef.execute !== 'function') {
    errors.push('execute must be an async/sync function');
  }
  if (!toolDef.parameters || typeof toolDef.parameters !== 'object') {
    errors.push('parameters object is required');
  }
  if (!toolDef.outputSchema || typeof toolDef.outputSchema !== 'object') {
    warnings.push('outputSchema omitted; strongly recommended for typed Capability Algebra composition');
  }
  if (!Array.isArray(toolDef.examples) || toolDef.examples.length === 0) {
    warnings.push('examples[] omitted; adding at least 1 example improves L2 progressive capability learning');
  }

  let contractHash = null;
  if (errors.length === 0) {
    const normalized = {
      id: toolDef.name,
      version: toolDef.version ?? '1.0.0',
      source: toolDef.source ?? 'custom-plugin',
      purpose: toolDef.description,
      interface: {
        inputs: inputContract(toolDef.parameters),
        outputs: toolDef.outputSchema ?? { type: 'object' },
      },
      runtimeConstraints: toolDef.runtimeConstraints ?? [],
      permissions: toolDef.permissions ?? [],
    };
    contractHash = computeContractHash(normalized);
  }
  return { ok: errors.length === 0, contractHash, errors, warnings };
}

export function checkHostCompatibility(pkgJson, targetDshVersion = '0.4.0-rc.2') {
  const issues = [];
  if (!pkgJson?.name) issues.push('package.json missing name');
  if (pkgJson?.type !== 'module') issues.push('DSH plugins must use ESM ("type": "module")');
  const dshEngine = pkgJson?.engines?.dsh;
  if (!dshEngine) {
    issues.push('package.json missing engines.dsh declaration');
  } else {
    const escaped = targetDshVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const boundary = new RegExp(`(^|[^0-9A-Za-z.-])${escaped}([^0-9A-Za-z.-]|$)`);
    if (dshEngine.trim() !== targetDshVersion && !boundary.test(dshEngine)) {
      issues.push(`engines.dsh (${dshEngine}) may not match target DSH ${targetDshVersion}`);
    }
  }
  if (!pkgJson?.dsh?.bundle?.patch && !pkgJson?.main) {
    issues.push('missing dsh.bundle.patch or main entrypoint');
  }
  return { compatible: issues.length === 0, targetDshVersion, issues };
}

export function generatePluginScaffold({ name, targetDir, description = 'Custom GIH-DSH pure-compute capability plugin' }) {
  if (!/^[a-z][a-z0-9-]{1,48}$/.test(name)) {
    throw new Error('Plugin name must match ^[a-z][a-z0-9-]{1,48}$');
  }
  const safeToolName = name.replace(/-/g, '_') + '_run';
  const dir = join(targetDir, name);
  mkdirSync(join(dir, 'src'), { recursive: true });

  const pkg = {
    name: `@gih-plugin/${name}`,
    version: '0.1.0',
    description,
    license: 'MIT',
    type: 'module',
    main: './src/index.js',
    engines: { node: '^24.22.3 || >=26.13.1', dsh: '0.3.0-rc.5 || 0.4.0-rc.2' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  };
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');

  writeFileSync(
    join(dir, 'cordis.patch.yml'),
    `plugins:\n  - name: ./src/index.js\n    config:\n      enabled: true\n`
  );

  writeFileSync(
    join(dir, 'src', 'index.js'),
    `import { registerLocalProvider } from '@gih-dsh/bundle';\n\nexport const name = ${JSON.stringify(name)};\nexport const inject = ['tools'];\n\nexport const capabilityDef = {\n  name: ${JSON.stringify(safeToolName)},\n  version: '0.1.0',\n  domain: '自定义能力',\n  description: ${JSON.stringify(description)},\n  parameters: {\n    input: {\n      type: 'object',\n      required: true,\n      additionalProperties: false,\n      properties: { text: { type: 'string', required: true } },\n    },\n  },\n  outputSchema: {\n    type: 'object',\n    required: ['length', 'upper'],\n    additionalProperties: false,\n    properties: {\n      length: { type: 'integer', minimum: 0 },\n      upper: { type: 'string' },\n    },\n  },\n  runtimeConstraints: ['pure compute; no I/O'],\n  examples: [{ input: { text: 'hello' } }],\n  async execute({ input }) {\n    const text = String(input?.text ?? '');\n    return { length: text.length, upper: text.toUpperCase() };\n  },\n};\n\nexport function apply(ctx) {\n  const dispose = registerLocalProvider(ctx, capabilityDef);\n  ctx.effect(() => dispose);\n}\n`
  );

  return { ok: true, dir, toolName: safeToolName, files: ['package.json', 'cordis.patch.yml', 'src/index.js'] };
}
