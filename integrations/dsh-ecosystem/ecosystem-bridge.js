/**
 * DSH Ecosystem Bridge.
 * - Parses and validates `dsh.bundle` manifests (`package.json`)
 * - Generates `cordis.patch.yml` snippets for community plugins (`dsh-market` / `awesome-dsh-plugin`)
 * - Discovers local Agent Skills (`skills/*\/SKILL.md`) with frontmatter validation
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const YAML_RESERVED_RE = /^(?:true|false|null|~|yes|no|on|off|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|\.inf|-\.inf|\.nan)$/i;
const YAML_UNSAFE_PLAIN_RE = /[:#{}\[\],&*!|>'"%@`]|^\s|\s$|^[-?]\s/;
const YAML_CONTROL_RE = /[\r\n\t\x00-\x1f]/;

function sanitizeId(raw) {
  return (
    raw
      .toLowerCase()
      .replace(/^@/, '')
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'plugin'
  );
}

function formatYamlKey(key) {
  if (key === '' || YAML_CONTROL_RE.test(key)) return JSON.stringify(key);
  if (YAML_UNSAFE_PLAIN_RE.test(key) || YAML_RESERVED_RE.test(key)) {
    return `'${key.replace(/'/g, "''")}'`;
  }
  return key;
}

function formatYamlValue(val, indent = 0) {
  const pad = ' '.repeat(indent);
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  if (typeof val === 'string') {
    if (YAML_CONTROL_RE.test(val)) return JSON.stringify(val);
    if (val === '' || YAML_UNSAFE_PLAIN_RE.test(val) || YAML_RESERVED_RE.test(val)) {
      return `'${val.replace(/'/g, "''")}'`;
    }
    return val;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return '[]';
    return `\n${val
      .map((item) => {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const entries = Object.entries(item);
          if (entries.length === 0) return `${pad}  - {}`;
          const [first, ...rest] = entries;
          const head = `${pad}  - ${formatYamlKey(first[0])}: ${formatYamlValue(first[1], indent + 4)}`;
          const tail = rest.map(
            ([k, v]) => `${pad}    ${formatYamlKey(k)}: ${formatYamlValue(v, indent + 4)}`
          );
          return [head, ...tail].join('\n');
        }
        return `${pad}  - ${formatYamlValue(item, indent + 2)}`;
      })
      .join('\n')}`;
  }
  const entries = Object.entries(val);
  if (entries.length === 0) return '{}';
  return `\n${entries
    .map(([k, v]) => `${pad}  ${formatYamlKey(k)}: ${formatYamlValue(v, indent + 2)}`)
    .join('\n')}`;
}

function parseFrontmatterScalar(raw) {
  const val = raw.trim();
  if (val === 'true') return true;
  if (val === 'false') return false;
  if (val.length >= 2 && val.startsWith("'") && val.endsWith("'")) {
    return val.slice(1, -1).replace(/''/g, "'");
  }
  if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
    return val.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  return val;
}

export class DshEcosystemBridge {
  validateBundleManifest(manifestInput) {
    let manifest = manifestInput;
    if (typeof manifestInput === 'string') {
      const trimmed = manifestInput.trim();
      manifest = trimmed.startsWith('{')
        ? JSON.parse(trimmed)
        : JSON.parse(readFileSync(manifestInput, 'utf8'));
    }

    const errors = [];
    const warnings = [];

    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      return { valid: false, errors: ['Manifest must be a JSON object.'], warnings, normalized: null };
    }

    if (!manifest.name || typeof manifest.name !== 'string') {
      errors.push('Missing required string field: name');
    }
    if (!manifest.version || typeof manifest.version !== 'string') {
      errors.push('Missing required string field: version');
    }
    if (manifest.type !== 'module') {
      warnings.push('Recommended: "type": "module" for DSH ESM bundles.');
    }

    const bundle = manifest.dsh?.bundle;
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
      errors.push('Missing required field: dsh.bundle');
    } else if (!bundle.patch || typeof bundle.patch !== 'string') {
      errors.push('Missing required field: dsh.bundle.patch');
    } else if (!bundle.patch.endsWith('.yml') && !bundle.patch.endsWith('.yaml')) {
      warnings.push(`dsh.bundle.patch ('${bundle.patch}') should be a .yml or .yaml file.`);
    }

    if (!manifest.engines?.dsh) {
      warnings.push('Recommended: engines.dsh range (e.g., ">=0.4.0 <0.5.0").');
    }

    const normalized = {
      name: manifest.name || null,
      version: manifest.version || null,
      type: manifest.type || 'commonjs',
      patch: bundle?.patch || null,
      client: manifest.dsh?.client || null,
      engines: manifest.engines || {},
      peerDependencies: Object.keys(manifest.peerDependencies || {}),
    };

    return {
      valid: errors.length === 0,
      errors,
      warnings,
      normalized,
    };
  }

  generatePluginPatch(plugins, { action = 'insert', header = '' } = {}) {
    const list = [plugins].flat();
    if (list.length === 0) {
      throw new Error('At least one plugin descriptor is required.');
    }
    if (!['insert', 'replace'].includes(action)) {
      throw new Error(`Unsupported patch action '${action}'. Use 'insert' or 'replace'.`);
    }

    const lines = [];
    if (header) {
      for (const line of header.split(/\r?\n/)) {
        lines.push(`# ${line}`);
      }
      lines.push('');
    }
    lines.push(`- ${action}:`);

    for (const plugin of list) {
      if (!plugin?.name) {
        throw new Error('Each plugin descriptor must include a package `name`.');
      }
      const id = sanitizeId(plugin.id || plugin.name);
      lines.push(`  - id: ${id}`);
      lines.push(`    name: ${formatYamlValue(plugin.name)}`);
      if (plugin.config && typeof plugin.config === 'object' && Object.keys(plugin.config).length > 0) {
        lines.push('    config:');
        for (const [k, v] of Object.entries(plugin.config)) {
          const rendered = formatYamlValue(v, 6);
          const safeKey = formatYamlKey(k);
          lines.push(rendered.startsWith('\n') ? `      ${safeKey}:${rendered}` : `      ${safeKey}: ${rendered}`);
        }
      }
    }

    return `${lines.join('\n')}\n`;
  }

  parseSkillFrontmatter(markdown) {
    const text = markdown.replace(/^\uFEFF/, '');
    const match = text.match(/^---\r?\n([\s\S]*?)(?:\r?\n)?---\r?\n?/);
    if (!match) {
      return { frontmatter: null, body: text, error: 'Missing YAML frontmatter delimited by ---.' };
    }

    const frontmatter = {};
    let currentNestedKey = null;

    for (const rawLine of match[1].split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;

      const listMatch = rawLine.match(/^\s*-\s+(.*)$/);
      if (listMatch && currentNestedKey) {
        if (!Array.isArray(frontmatter[currentNestedKey])) {
          frontmatter[currentNestedKey] = [];
        }
        frontmatter[currentNestedKey].push(parseFrontmatterScalar(listMatch[1]));
        continue;
      }

      const isIndented = /^\s+/.test(rawLine);
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;

      const key = line.slice(0, colonIdx).trim();
      const rawVal = line.slice(colonIdx + 1);
      const val = parseFrontmatterScalar(rawVal);

      if (isIndented && currentNestedKey) {
        frontmatter[currentNestedKey][key] = val;
      } else if (rawVal.trim() === '') {
        frontmatter[key] = {};
        currentNestedKey = key;
      } else {
        frontmatter[key] = val;
        currentNestedKey = null;
      }
    }

    return {
      frontmatter,
      body: text.slice(match[0].length).trim(),
      error: null,
    };
  }

  discoverLocalSkills(skillsDir) {
    if (!skillsDir || !existsSync(skillsDir)) {
      return { skills: [], invalid: [], total: 0 };
    }

    const entries = readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    const skills = [];
    const invalid = [];

    for (const entry of entries) {
      const skillFile = join(skillsDir, entry, 'SKILL.md');
      if (!existsSync(skillFile)) continue;

      const content = readFileSync(skillFile, 'utf8');
      const { frontmatter, body, error } = this.parseSkillFrontmatter(content);
      const errors = [];

      if (error) {
        errors.push(error);
      } else {
        if (!frontmatter.name || typeof frontmatter.name !== 'string') {
          errors.push('Missing required frontmatter field: name');
        }
        if (!frontmatter.description || typeof frontmatter.description !== 'string') {
          errors.push('Missing required frontmatter field: description');
        }
      }

      if (errors.length > 0) {
        invalid.push({ directory: entry, filePath: skillFile, errors });
      } else {
        const userInv = frontmatter['user-invocable'];
        const disableInv = frontmatter['disable-model-invocation'];
        skills.push({
          directory: entry,
          filePath: skillFile,
          name: frontmatter.name,
          description: frontmatter.description,
          whenToUse: frontmatter.whenToUse || null,
          userInvocable: userInv === undefined ? true : userInv === true,
          disableModelInvocation: disableInv === true,
          metadata: frontmatter.metadata || {},
          bodyLength: body.length,
        });
      }
    }

    return {
      skills,
      invalid,
      total: skills.length + invalid.length,
    };
  }
}
