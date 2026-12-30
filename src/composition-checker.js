import { canonicalize } from './canonicalize.js';
/**
 * Pure, side-effect-free composition & port-compatibility checker.
 * Evaluates a practical JSON Schema subset (required keys, closed objects,
 * array element types, scalars) with a 3-way verdict:
 *   compatible | incompatible | unknown
 */

import { createHash } from 'node:crypto';

export function sha256Hex(value, len = 16) {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex').slice(0, len);
}

export function valueTypeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Runtime validator for the supported schema subset.
 * Returns structured diagnostic items (never includes raw user values).
 */
export function validateValueAgainstSchema(schema, value, path = '') {
  if (!schema || typeof schema !== 'object' || !schema.type || schema.type === 'json') return [];
  if (schema.oneOf || schema.anyOf || schema.allOf) return [];

  const actual = valueTypeOf(value);
  const errors = [];

  if (schema.type === 'integer') {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      errors.push({ path: path || '$', code: 'TYPE_MISMATCH', expectedType: 'integer', actualType: actual });
      return errors;
    }
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push({ path: path || '$', code: 'RANGE_VIOLATION', expectedType: `integer>=${schema.minimum}`, actualType: 'integer' });
    }
    return errors;
  }

  if (schema.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push({ path: path || '$', code: 'TYPE_MISMATCH', expectedType: 'number', actualType: actual });
      return errors;
    }
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push({ path: path || '$', code: 'RANGE_VIOLATION', expectedType: `number>=${schema.minimum}`, actualType: 'number' });
    }
    return errors;
  }

  if (schema.type !== actual) {
    errors.push({ path: path || '$', code: 'TYPE_MISMATCH', expectedType: schema.type, actualType: actual });
    return errors;
  }

  if (schema.type === 'string' && typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
    errors.push({ path: path || '$', code: 'LENGTH_VIOLATION', expectedType: `string(max ${schema.maxLength})`, actualType: 'string' });
  }

  if (schema.type === 'array') {
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      errors.push({ path: path || '$', code: 'LENGTH_VIOLATION', expectedType: `array(max ${schema.maxItems})`, actualType: 'array' });
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        const itemErrors = validateValueAgainstSchema(schema.items, value[i], `${path || '$'}[${i}]`);
        if (itemErrors.length) {
          errors.push(...itemErrors);
          break;
        }
      }
    }
    return errors;
  }

  if (schema.type === 'object') {
    const props = schema.properties ?? {};
    for (const req of schema.required ?? []) {
      if (!Object.hasOwn(value, req)) {
        errors.push({
          path: path ? `${path}.${req}` : req,
          code: 'MISSING_REQUIRED',
          expectedType: schemaTypeLabel(props[req]),
          actualType: 'undefined',
        });
      }
    }
    for (const [k, v] of Object.entries(value)) {
      const childPath = path ? `${path}.${k}` : k;
      if (!Object.hasOwn(props, k)) {
        if (schema.additionalProperties === false) {
          errors.push({
            path: childPath,
            code: 'UNEXPECTED_PROPERTY',
            expectedType: 'none',
            actualType: valueTypeOf(v),
          });
        }
      } else {
        errors.push(...validateValueAgainstSchema(props[k], v, childPath));
      }
    }
  }

  return errors;
}

export function schemaTypeLabel(schema) {
  if (!schema || typeof schema !== 'object' || !schema.type || schema.type === 'json') return 'unknown';
  if (schema.oneOf || schema.anyOf || schema.allOf) return 'unknown';
  if (schema.type === 'array') {
    return `${schemaTypeLabel(schema.items)}[]`;
  }
  if (schema.type === 'object') {
    const keys = Object.keys(schema.properties ?? {});
    return keys.length ? `{${keys.join(',')}}` : 'object';
  }
  return schema.type;
}

export function describeSchemaShape(schema, prefix = '') {
  if (!schema || typeof schema !== 'object' || !schema.type || schema.type === 'json') {
    return prefix ? { [prefix]: 'unknown' } : { value: 'unknown' };
  }
  if (schema.type === 'object' && schema.properties && Object.keys(schema.properties).length > 0) {
    const out = {};
    const reqSet = new Set(schema.required ?? []);
    for (const [k, prop] of Object.entries(schema.properties)) {
      const key = prefix ? `${prefix}.${k}` : k;
      const label = schemaTypeLabel(prop);
      out[key] = reqSet.has(k) ? label : `${label}?`;
    }
    return out;
  }
  return prefix ? { [prefix]: schemaTypeLabel(schema) } : { value: schemaTypeLabel(schema) };
}

function isOpaqueSchema(schema) {
  if (!schema || typeof schema !== 'object') return true;
  if (schema.oneOf || schema.anyOf || schema.allOf) return true;
  if (!schema.type || schema.type === 'json') return true;
  if (schema.type === 'object' && !schema.properties && schema.additionalProperties !== false && !(schema.required?.length)) {
    return true;
  }
  return false;
}

/**
 * 3-way structural compatibility check: sourceSchema -> targetSchema.
 * Returns { status: 'compatible'|'incompatible'|'unknown', missing, unexpected, typeMismatches, unknownFields }.
 */
export function checkSchemaCompatibility(sourceSchema, targetSchema, prefix = '') {
  const missing = [];
  const unexpected = [];
  const typeMismatches = [];
  const unknownFields = [];

  if (isOpaqueSchema(sourceSchema) || isOpaqueSchema(targetSchema)) {
    if (targetSchema?.type === 'object' && targetSchema.required?.length && sourceSchema?.type && sourceSchema.type !== 'object' && sourceSchema.type !== 'json') {
      typeMismatches.push({
        fieldPath: prefix || '$',
        expectedType: 'object',
        actualType: schemaTypeLabel(sourceSchema),
      });
      return { status: 'incompatible', missing, unexpected, typeMismatches, unknownFields };
    }
    if (sourceSchema?.type && targetSchema?.type && sourceSchema.type !== 'json' && targetSchema.type !== 'json' && sourceSchema.type !== targetSchema.type) {
      if (!(sourceSchema.type === 'integer' && targetSchema.type === 'number')) {
        typeMismatches.push({
          fieldPath: prefix || '$',
          expectedType: schemaTypeLabel(targetSchema),
          actualType: schemaTypeLabel(sourceSchema),
        });
        return { status: 'incompatible', missing, unexpected, typeMismatches, unknownFields };
      }
    }
    unknownFields.push(prefix || '$');
    return { status: 'unknown', missing, unexpected, typeMismatches, unknownFields };
  }

  // Scalar and cross-kind checks
  if (sourceSchema.type !== targetSchema.type) {
    if (sourceSchema.type === 'integer' && targetSchema.type === 'number') {
      return { status: 'compatible', missing, unexpected, typeMismatches, unknownFields };
    }
    if (sourceSchema.type === 'number' && targetSchema.type === 'integer') {
      unknownFields.push(prefix || '$');
      return { status: 'unknown', missing, unexpected, typeMismatches, unknownFields };
    }
    typeMismatches.push({
      fieldPath: prefix || '$',
      expectedType: schemaTypeLabel(targetSchema),
      actualType: schemaTypeLabel(sourceSchema),
    });
    return { status: 'incompatible', missing, unexpected, typeMismatches, unknownFields };
  }

  if (sourceSchema.type === 'array') {
    if (!sourceSchema.items || !targetSchema.items) {
      unknownFields.push(`${prefix || '$'}[]`);
      return { status: 'unknown', missing, unexpected, typeMismatches, unknownFields };
    }
    return checkSchemaCompatibility(sourceSchema.items, targetSchema.items, `${prefix || '$'}[]`);
  }

  if (sourceSchema.type !== 'object') {
    return { status: 'compatible', missing, unexpected, typeMismatches, unknownFields };
  }

  const srcProps = sourceSchema.properties ?? {};
  const tgtProps = targetSchema.properties ?? {};
  const srcReq = new Set(sourceSchema.required ?? []);
  const tgtReq = new Set(targetSchema.required ?? []);

  // 1. Every required property of target must be satisfied by source.
  for (const key of tgtReq) {
    const fieldPath = prefix ? `${prefix}.${key}` : key;
    if (Object.hasOwn(srcProps, key)) {
      if (!srcReq.has(key)) {
        unknownFields.push(fieldPath);
      }
      const sub = checkSchemaCompatibility(srcProps[key], tgtProps[key], fieldPath);
      missing.push(...sub.missing);
      unexpected.push(...sub.unexpected);
      typeMismatches.push(...sub.typeMismatches);
      unknownFields.push(...sub.unknownFields);
    } else if (sourceSchema.additionalProperties === false) {
      missing.push(fieldPath);
    } else {
      unknownFields.push(fieldPath);
    }
  }

  // 2. Check properties declared in source against target.
  for (const key of Object.keys(srcProps)) {
    const fieldPath = prefix ? `${prefix}.${key}` : key;
    if (!Object.hasOwn(tgtProps, key)) {
      if (targetSchema.additionalProperties === false) {
        if (srcReq.has(key)) {
          unexpected.push(fieldPath);
        } else {
          unknownFields.push(fieldPath);
        }
      }
    } else if (!tgtReq.has(key)) {
      // Optional in target, declared in source: verify type compatibility.
      const sub = checkSchemaCompatibility(srcProps[key], tgtProps[key], fieldPath);
      missing.push(...sub.missing);
      unexpected.push(...sub.unexpected);
      typeMismatches.push(...sub.typeMismatches);
      unknownFields.push(...sub.unknownFields);
    }
  }

  // 3. If source allows arbitrary extra properties and target is closed, unknown at runtime.
  if (sourceSchema.additionalProperties !== false && targetSchema.additionalProperties === false) {
    unknownFields.push(`${prefix ? `${prefix}.` : ''}*`);
  }

  if (missing.length || unexpected.length || typeMismatches.length) {
    return { status: 'incompatible', missing, unexpected, typeMismatches, unknownFields };
  }
  if (unknownFields.length) {
    return { status: 'unknown', missing, unexpected, typeMismatches, unknownFields };
  }
  return { status: 'compatible', missing, unexpected, typeMismatches, unknownFields };
}

/**
 * Merges two external input schemas when multiple steps consume external `input`.
 */
export function mergeInputSchemas(a, b, prefix = '') {
  if (!a) return { ok: true, schema: structuredClone(b) };
  if (!b) return { ok: true, schema: structuredClone(a) };
  if (isOpaqueSchema(a)) return { ok: true, schema: structuredClone(b) };
  if (isOpaqueSchema(b)) return { ok: true, schema: structuredClone(a) };

  if (a.type !== b.type) {
    if (a.type === 'integer' && b.type === 'number') return { ok: true, schema: structuredClone(a) };
    if (a.type === 'number' && b.type === 'integer') return { ok: true, schema: structuredClone(b) };
    return {
      ok: false,
      fieldPath: prefix || 'input',
      expectedType: schemaTypeLabel(a),
      actualType: schemaTypeLabel(b),
    };
  }

  if (a.type === 'array') {
    const mergedItems = mergeInputSchemas(a.items, b.items, `${prefix || 'input'}[]`);
    if (!mergedItems.ok) return mergedItems;
    return { ok: true, schema: { ...a, ...b, type: 'array', items: mergedItems.schema } };
  }

  if (a.type !== 'object') {
    return { ok: true, schema: { ...a, ...b } };
  }

  const properties = {};
  const aProps = a.properties ?? {};
  const bProps = b.properties ?? {};
  const allKeys = new Set([...Object.keys(aProps), ...Object.keys(bProps)]);
  const required = [...new Set([...(a.required ?? []), ...(b.required ?? [])])];

  for (const key of allKeys) {
    const childPath = prefix ? `${prefix}.${key}` : key;
    if (Object.hasOwn(aProps, key) && Object.hasOwn(bProps, key)) {
      const merged = mergeInputSchemas(aProps[key], bProps[key], childPath);
      if (!merged.ok) return merged;
      properties[key] = merged.schema;
    } else if (Object.hasOwn(aProps, key)) {
      if (b.additionalProperties === false && (a.required ?? []).includes(key)) {
        return { ok: false, fieldPath: childPath, expectedType: 'none', actualType: schemaTypeLabel(aProps[key]) };
      }
      properties[key] = structuredClone(aProps[key]);
    } else {
      if (a.additionalProperties === false && (b.required ?? []).includes(key)) {
        return { ok: false, fieldPath: childPath, expectedType: 'none', actualType: schemaTypeLabel(bProps[key]) };
      }
      properties[key] = structuredClone(bProps[key]);
    }
  }

  return {
    ok: true,
    schema: {
      type: 'object',
      properties,
      ...(required.length ? { required } : {}),
      additionalProperties: a.additionalProperties === false || b.additionalProperties === false ? false : true,
    },
  };
}

/**
 * Converts a JSON Schema object back into DSH defineTool parameter DSL.
 */
export function jsonSchemaToDshParam(schema, isRequired = false) {
  if (!schema || typeof schema !== 'object' || !schema.type || schema.type === 'json') {
    return { type: 'object', additionalProperties: true, ...(isRequired ? { required: true } : {}) };
  }
  const type = schema.type === 'integer' ? 'number' : schema.type;
  const out = { type };
  if (schema.description) out.description = schema.description;
  if (isRequired) out.required = true;
  if (type === 'object') {
    out.additionalProperties = schema.additionalProperties ?? true;
    if (schema.properties) {
      const reqSet = new Set(schema.required ?? []);
      out.properties = {};
      for (const [k, prop] of Object.entries(schema.properties)) {
        out.properties[k] = jsonSchemaToDshParam(prop, reqSet.has(k));
      }
    }
  } else if (type === 'array' && schema.items) {
    out.items = jsonSchemaToDshParam(schema.items, false);
  }
  return out;
}

/**
 * Computes a deterministic composite fingerprint binding:
 * - normalized step topology & hashed staticArgs (never raw staticArgs)
 * - member contract hashes
 * - returnKeys & legacyFullState
 */
export function computeProposalFingerprint({ steps, memberContractHashes = {}, returnKeys = null, legacyFullState = false }) {
  const normalizedSteps = Array.isArray(steps)
    ? steps.map((s) => ({
        tool: s?.tool ?? null,
        inputKey: s?.inputKey ?? null,
        fromKey: s?.inputKey ? (s?.fromKey ?? 'input') : (s?.fromKey ?? null),
        outputKey: s?.outputKey ?? null,
        staticArgsHash: s?.staticArgs && typeof s.staticArgs === 'object' ? sha256Hex(s.staticArgs) : null,
      }))
    : [];
  return sha256Hex({
    steps: normalizedSteps,
    memberContractHashes,
    returnKeys: Array.isArray(returnKeys) ? [...returnKeys] : null,
    legacyFullState: Boolean(legacyFullState),
  });
}

/**
 * Pure, side-effect-free composition checker.
 * Validates step structure, member eligibility, port compatibility, external input contract,
 * returnKeys, permissions, dependency versions, and output schema.
 */
export function checkComposition({
  name = null,
  steps = [],
  returnKeys = null,
  legacyFullState = false,
  registry,
  allowTrustedLocalScripts = false,
}) {
  const baseProposalHash = computeProposalFingerprint({ steps, returnKeys, legacyFullState });
  const fail = (code, fields = {}) => ({
    ok: false,
    stage: 'compose',
    code,
    executed: false,
    proposalHash: fields.proposalHash ?? baseProposalHash,
    ...fields,
  });

  if (!Array.isArray(steps) || steps.length < 2 || steps.length > 16) {
    return fail('INVALID_STEP_COUNT', {
      error: 'Composite tool requires 2 to 16 steps.',
      retryable: true,
    });
  }

  const keys = new Set(['input']);
  const outputSchemas = new Map();
  const wires = [];
  const requiredPermissions = new Set();
  const dependencyVersions = {};
  const memberContractHashes = {};
  let worstSideEffects = 'compute-only';
  let mergedExternalInput = null;
  let hasExternalInputConsumer = false;
  let hasUnknownWire = false;

  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
      return fail('INVALID_STEP', { stepIndex: i, error: `Step #${i} must be an object.`, retryable: true });
    }
    if (typeof s.tool !== 'string' || !s.tool) {
      return fail('INVALID_STEP', { stepIndex: i, fieldPath: 'tool', error: `Step #${i} requires a non-empty tool name.`, retryable: true });
    }
    if (typeof s.outputKey !== 'string' || !s.outputKey) {
      return fail('INVALID_STEP', { stepIndex: i, fieldPath: 'outputKey', error: `Step #${i} requires a non-empty outputKey.`, retryable: true });
    }
    if (keys.has(s.outputKey)) {
      return fail('DUPLICATE_OUTPUT_KEY', {
        stepIndex: i,
        fieldPath: `steps[${i}].outputKey`,
        error: `Duplicate or reserved outputKey '${s.outputKey}'.`,
        retryable: true,
      });
    }
    if (s.inputKey != null && (typeof s.inputKey !== 'string' || !s.inputKey)) {
      return fail('INVALID_STEP', { stepIndex: i, fieldPath: 'inputKey', error: `Step #${i} inputKey must be a non-empty string.`, retryable: true });
    }
    if (s.fromKey != null && !s.inputKey) {
      return fail('INVALID_STEP_BINDING', {
        stepIndex: i,
        fieldPath: 'fromKey',
        error: `Step #${i} specifies fromKey '${s.fromKey}' without inputKey (silent no-op binding).`,
        retryable: true,
      });
    }
    if (s.fromKey != null && (typeof s.fromKey !== 'string' || !s.fromKey)) {
      return fail('INVALID_STEP', { stepIndex: i, fieldPath: 'fromKey', error: `Step #${i} fromKey must be a non-empty string.`, retryable: true });
    }
    if (s.staticArgs != null && (typeof s.staticArgs !== 'object' || Array.isArray(s.staticArgs))) {
      return fail('INVALID_STEP', { stepIndex: i, fieldPath: 'staticArgs', error: `Step #${i} staticArgs must be a plain object.`, retryable: true });
    }
    if (s.inputKey && s.staticArgs && Object.hasOwn(s.staticArgs, s.inputKey)) {
      return fail('STATIC_ARG_CONFLICT', {
        stepIndex: i,
        fieldPath: s.inputKey,
        error: `Step #${i} staticArgs conflicts with dynamic inputKey '${s.inputKey}'.`,
        retryable: true,
      });
    }

    const sourceKey = s.inputKey ? (s.fromKey ?? 'input') : null;
    if (sourceKey && !keys.has(sourceKey)) {
      return fail('DANGLING_FROM_KEY', {
        stepIndex: i,
        fieldPath: 'fromKey',
        error: `Step #${i} references unknown prior key '${sourceKey}'.`,
        retryable: true,
      });
    }

    if (name && s.tool === name) {
      return fail('SELF_REFERENCE', {
        stepIndex: i,
        error: `Composite tool '${name}' cannot reference itself.`,
        retryable: true,
      });
    }

    const member = registry.get(s.tool);
    if (!member) {
      return fail('UNKNOWN_MEMBER', {
        stepIndex: i,
        to: { tool: s.tool },
        error: `Referenced step tool '${s.tool}' not found in registry.`,
        retryable: true,
      });
    }
    if (
      !member.state.installed ||
      member.state.authorized !== true ||
      !member.state.enabled ||
      !member.state.visible ||
      !(
        member.binding === 'optional' ||
        (allowTrustedLocalScripts && ['ephemeral-tool', 'ephemeral-python-tool'].includes(member.kind))
      )
    ) {
      return fail('UNAPPROVED_MEMBER', {
        stepIndex: i,
        to: { tool: s.tool },
        error: `'${s.tool}' is not an approved, active composite member.`,
        retryable: true,
      });
    }

    for (const perm of member.permissions ?? []) requiredPermissions.add(perm);
    if (member.side_effects && member.side_effects !== 'compute-only') {
      worstSideEffects = member.side_effects;
    }
    dependencyVersions[s.tool] = member.version ?? 'unknown';
    memberContractHashes[s.tool] = member.contract_hash ?? null;

    const memberInputs = member.interface?.inputs;
    const memberOutputs = member.interface?.outputs;

    // Validate staticArgs against member input contract
    if (s.staticArgs && memberInputs?.type === 'object') {
      for (const [argKey, argVal] of Object.entries(s.staticArgs)) {
        const propSchema = memberInputs.properties?.[argKey];
        if (!propSchema) {
          if (memberInputs.additionalProperties === false) {
            return fail('INCOMPATIBLE_PORT', {
              stepIndex: i,
              to: { tool: s.tool, requires: describeSchemaShape(memberInputs) },
              missing: [],
              unexpected: [argKey],
              fieldPath: argKey,
              expectedType: 'none',
              actualType: valueTypeOf(argVal),
              retryable: true,
            });
          }
        } else {
          const valErrs = validateValueAgainstSchema(propSchema, argVal, argKey);
          if (valErrs.length) {
            const first = valErrs[0];
            return fail('INCOMPATIBLE_PORT', {
              stepIndex: i,
              to: { tool: s.tool, requires: describeSchemaShape(memberInputs) },
              missing: [],
              unexpected: [],
              fieldPath: first.path,
              expectedType: first.expectedType,
              actualType: first.actualType,
              retryable: true,
            });
          }
        }
      }
    }

    // Check required top-level member input keys not supplied by inputKey or staticArgs
    if (memberInputs?.type === 'object' && Array.isArray(memberInputs.required)) {
      const missingTop = memberInputs.required.filter(
        (reqKey) => reqKey !== s.inputKey && !(s.staticArgs && Object.hasOwn(s.staticArgs, reqKey))
      );
      if (missingTop.length) {
        return fail('INCOMPATIBLE_PORT', {
          stepIndex: i,
          from: sourceKey ? { key: sourceKey, provides: outputSchemas.has(sourceKey) ? describeSchemaShape(outputSchemas.get(sourceKey)) : { value: 'external' } } : null,
          to: { tool: s.tool, requires: describeSchemaShape(memberInputs) },
          missing: missingTop,
          unexpected: [],
          fieldPath: missingTop[0],
          expectedType: schemaTypeLabel(memberInputs.properties?.[missingTop[0]]),
          actualType: 'undefined',
          retryable: true,
        });
      }
    }

    // Check dynamic port wiring
    if (s.inputKey) {
      const targetPort = memberInputs?.properties?.[s.inputKey];
      if (!targetPort && memberInputs?.additionalProperties === false) {
        return fail('INCOMPATIBLE_PORT', {
          stepIndex: i,
          from: { key: sourceKey, provides: outputSchemas.has(sourceKey) ? describeSchemaShape(outputSchemas.get(sourceKey)) : { value: 'external' } },
          to: { tool: s.tool, requires: describeSchemaShape(memberInputs) },
          missing: [],
          unexpected: [s.inputKey],
          fieldPath: s.inputKey,
          expectedType: 'none',
          actualType: 'any',
          retryable: true,
        });
      }

      if (sourceKey === 'input') {
        hasExternalInputConsumer = true;
        const merged = mergeInputSchemas(mergedExternalInput, targetPort ?? { type: 'object', additionalProperties: true }, 'input');
        if (!merged.ok) {
          return fail('INCOMPATIBLE_EXTERNAL_INPUT', {
            stepIndex: i,
            to: { tool: s.tool, requires: describeSchemaShape(targetPort, s.inputKey) },
            fieldPath: merged.fieldPath,
            expectedType: merged.expectedType,
            actualType: merged.actualType,
            retryable: true,
          });
        }
        mergedExternalInput = merged.schema;
        wires.push({
          stepIndex: i,
          fromKey: 'input',
          toTool: s.tool,
          inputKey: s.inputKey,
          status: targetPort ? 'compatible' : 'unknown',
          pendingChecks: targetPort ? [] : [s.inputKey],
        });
        if (!targetPort) hasUnknownWire = true;
      } else {
        const sourceSchema = outputSchemas.get(sourceKey);
        const compat = checkSchemaCompatibility(sourceSchema, targetPort, s.inputKey);
        if (compat.status === 'incompatible') {
          const firstMismatch = compat.typeMismatches[0];
          const primaryField = compat.missing[0] ?? compat.unexpected[0] ?? firstMismatch?.fieldPath ?? s.inputKey;
          const expectedType = firstMismatch?.expectedType
            ?? (compat.missing[0] ? describeSchemaShape(targetPort, s.inputKey)[compat.missing[0]] ?? 'required' : 'none');
          const actualType = firstMismatch?.actualType
            ?? (compat.missing[0] ? 'undefined' : 'unexpected');
          return fail('INCOMPATIBLE_PORT', {
            stepIndex: i,
            from: { key: sourceKey, provides: describeSchemaShape(sourceSchema) },
            to: { tool: s.tool, requires: describeSchemaShape(targetPort, s.inputKey) },
            missing: compat.missing,
            unexpected: compat.unexpected,
            ...(compat.typeMismatches.length ? { typeMismatches: compat.typeMismatches } : {}),
            fieldPath: primaryField,
            expectedType,
            actualType,
            retryable: true,
          });
        }
        if (compat.status === 'unknown') {
          if (member.side_effects !== 'compute-only') {
            return fail('UNVERIFIED_SIDE_EFFECT_PORT', {
              stepIndex: i,
              from: { key: sourceKey, provides: describeSchemaShape(sourceSchema) },
              to: { tool: s.tool, requires: describeSchemaShape(targetPort, s.inputKey) },
              pendingChecks: compat.unknownFields,
              error: `Unknown port compatibility is only permitted for compute-only members, not '${s.tool}'.`,
              retryable: true,
            });
          }
          hasUnknownWire = true;
        }
        wires.push({
          stepIndex: i,
          fromKey: sourceKey,
          toTool: s.tool,
          inputKey: s.inputKey,
          status: compat.status,
          pendingChecks: compat.unknownFields,
        });
      }
    }

    keys.add(s.outputKey);
    outputSchemas.set(s.outputKey, memberOutputs ?? { type: 'object' });
  }

  // Validate returnKeys
  const lastOutputKey = steps[steps.length - 1].outputKey;
  let selectedReturnKeys = [lastOutputKey];
  if (returnKeys != null) {
    if (!Array.isArray(returnKeys) || returnKeys.length === 0 || returnKeys.some((k) => typeof k !== 'string' || !k)) {
      return fail('INVALID_RETURN_KEYS', {
        fieldPath: 'returnKeys',
        error: 'returnKeys must be a non-empty string array.',
        retryable: true,
      });
    }
    const unknownKey = returnKeys.find((k) => !keys.has(k));
    if (unknownKey) {
      return fail('INVALID_RETURN_KEYS', {
        fieldPath: 'returnKeys',
        error: `returnKeys references unknown key '${unknownKey}'.`,
        retryable: true,
      });
    }
    selectedReturnKeys = [...new Set(returnKeys)];
  }

  const externalParameters = hasExternalInputConsumer
    ? { input: jsonSchemaToDshParam(mergedExternalInput, true) }
    : { input: { type: 'object', description: 'Optional initial pipeline input', additionalProperties: true } };

  const externalInputSchema = {
    type: 'object',
    properties: {
      input: hasExternalInputConsumer
        ? mergedExternalInput
        : { type: 'object', additionalProperties: true },
    },
    required: hasExternalInputConsumer ? ['input'] : [],
    additionalProperties: true,
  };

  const outputsProperties = {};
  const finalKeys = legacyFullState ? [...keys] : selectedReturnKeys;
  for (const k of finalKeys) {
    outputsProperties[k] = k === 'input'
      ? (mergedExternalInput ?? { type: 'object', additionalProperties: true })
      : (outputSchemas.get(k) ?? { type: 'object' });
  }
  const outputSchema = {
    type: 'object',
    required: ['outputs', 'stepsExecuted'],
    additionalProperties: false,
    properties: {
      outputs: {
        type: 'object',
        required: finalKeys,
        additionalProperties: false,
        properties: outputsProperties,
      },
      stepsExecuted: {
        type: 'array',
        items: { type: 'object' },
      },
    },
  };

  const proposalHash = computeProposalFingerprint({
    steps,
    memberContractHashes,
    returnKeys: legacyFullState ? null : selectedReturnKeys,
    legacyFullState,
  });

  return {
    ok: true,
    status: hasUnknownWire ? 'unknown' : 'compatible',
    executed: false,
    stage: 'compose',
    externalInputSchema,
    externalParameters,
    outputSchema,
    wires,
    requiredPermissions: requiredPermissions.size > 0 ? [...requiredPermissions] : ['sandbox.compute'],
    worstSideEffects,
    dependencyVersions,
    memberContractHashes,
    selectedReturnKeys,
    proposalHash,
    version: `composite-${proposalHash}`,
  };
}
