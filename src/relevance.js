/**
 * General-purpose bilingual retrieval relevance, qualification gating, and
 * match explanation for GIH-DSH v3.3.
 *
 * Design principles:
 * - Zero hardcoded test queries, capability ID blacklists, or task-word routers.
 * - Normalization is used for matching only; raw IDs, hashes, paths, and display
 *   text are never rewritten.
 * - Compound Chinese queries must not qualify on stray single-character overlap alone.
 * - Format-only hits (e.g. matching "SVG" while the semantic/action intent did not match)
 *   are transparently labeled `format_only` with `partial` quality.
 */

const CJK_RUN_RE = /[\u4e00-\u9fff]+/g;
const WORD_RE = /[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?/g;

/**
 * Auditable set of domain-neutral Chinese generic modifier bigrams.
 * When a compound Chinese query contains substantive bigrams alongside generic
 * modifiers (e.g. "配色方案" -> substantive "配色" + generic "方案"), matching ONLY
 * a generic modifier is insufficient to qualify a document.
 */
export const GENERIC_CJK_MODIFIERS = new Set([
  '方案', '工具', '系统', '方法', '功能', '管理', '处理', '分析',
  '服务', '能力', '数据', '模型', '问题', '模式', '平台', '接口',
  '支持', '应用', '脚本', '内容', '信息', '使用', '任务', '设计',
  '开发', '测试', '检查', '计算', '生成', '转换', '查询', '插件',
]);

/**
 * Common data/markup/media format tokens that identify a container format rather
 * than a behavioral capability on their own when combined with unmatched intent.
 */
export const FORMAT_TOKENS = new Set([
  'svg', 'html', 'css', 'json', 'csv', 'xml', 'yaml', 'yml',
  'md', 'markdown', 'pdf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'txt',
]);

/**
 * Additional common source/script extensions recognized when downweighting
 * incidental filenames inside multi-word natural-language queries.
 */
export const EXTRA_FILE_EXTENSIONS = new Set([
  'js', 'ts', 'mjs', 'cjs', 'jsx', 'tsx', 'py', 'go', 'rs', 'java',
  'rb', 'php', 'sh', 'bat', 'ps1',
]);

/**
 * Generic output/entry filename stems that should not dominate capability
 * ranking when embedded inside a sentence query (e.g. "输出为 index.html").
 * Exact single-token lookups (e.g. "index.html") are unaffected.
 */
export const GENERIC_FILENAME_STEMS = new Set([
  'index', 'main', 'app', 'out', 'output', 'file', 'demo', 'page',
  'report', 'chart', 'test', 'data', 'src', 'dist', 'build',
]);

const FILENAME_TOKEN_RE = /^([a-z0-9_-]+)\.([a-z0-9]{1,6})$/;

/**
 * Small, auditable bilingual domain synonym dictionary for query expansion.
 * Purely domain-level lexical equivalents (never test-specific or ID-specific).
 */
export const LEXICAL_ALIASES = Object.freeze({
  统计: ['stats', 'statistics', 'mean', 'average'],
  平均值: ['mean', 'average', 'stats'],
  大纲: ['outline', 'headings', 'toc'],
  拓扑: ['topology', 'graph', 'dag'],
  图拓扑: ['graph', 'topology', 'dag'],
  分词: ['tokenize', 'tokenizer', 'tokens'],
  换算: ['convert', 'conversion', 'unit'],
  单位换算: ['unit', 'convert'],
  浏览器: ['browser', 'playwright', 'chromium'],
  截图: ['screenshot', 'capture', 'browser'],
  差异: ['diff', 'compare'],
  对比: ['diff', 'compare'],
  配色: ['palette', 'color', 'theme'],
  动效: ['animation', 'motion', 'keyframe', 'transition'],
  动画: ['animation', 'motion', 'keyframe'],
  插画: ['illustration', 'artwork', 'drawing'],
});

export function normalizeQueryText(query = '') {
  if (typeof query !== 'string') return '';
  return query.trim().replace(/\s+/g, ' ');
}

/**
 * Analyze a raw query into structured lexical units for qualification and explanation.
 */
export function analyzeQuery(rawQuery = '') {
  const normalized = normalizeQueryText(rawQuery);
  const lower = normalized.toLowerCase();

  const rawLatinMatches = lower.match(WORD_RE) ?? [];
  const rawCjkMatches = lower.match(CJK_RUN_RE) ?? [];
  const isSentenceQuery = rawLatinMatches.length > 1 || (rawCjkMatches.length > 0 && rawLatinMatches.length > 0);

  const latinTokens = [];
  const latinSubtokens = [];
  const downweightedFilenames = [];
  for (const w of rawLatinMatches) {
    const fnMatch = isSentenceQuery ? FILENAME_TOKEN_RE.exec(w) : null;
    if (fnMatch && (FORMAT_TOKENS.has(fnMatch[2]) || EXTRA_FILE_EXTENSIONS.has(fnMatch[2]))) {
      const [, stem, ext] = fnMatch;
      downweightedFilenames.push(w);
      if (FORMAT_TOKENS.has(ext)) {
        latinTokens.push(ext);
      }
      if (!GENERIC_FILENAME_STEMS.has(stem) && stem.length >= 2) {
        latinSubtokens.push(stem);
      }
      continue;
    }
    latinTokens.push(w);
    if (/[._-]/.test(w)) {
      for (const part of w.split(/[._-]+/)) {
        if (part.length >= 2) latinSubtokens.push(part);
      }
    }
  }

  const cjkCompounds = [];
  const cjkSingles = [];
  const allCjkBigrams = [];
  const substantiveCjkBigrams = [];
  const genericCjkBigrams = [];

  for (const run of rawCjkMatches) {
    if (run.length === 1) {
      cjkSingles.push(run);
    } else {
      cjkCompounds.push(run);
      for (let i = 0; i + 1 < run.length; i++) {
        const bg = run.slice(i, i + 2);
        allCjkBigrams.push(bg);
        if (GENERIC_CJK_MODIFIERS.has(bg)) {
          genericCjkBigrams.push(bg);
        } else {
          substantiveCjkBigrams.push(bg);
        }
      }
    }
  }

  // Expand auditable lexical aliases for substantive CJK compounds/bigrams.
  const expandedAliases = new Set();
  for (const term of [...cjkCompounds, ...substantiveCjkBigrams]) {
    const mapped = LEXICAL_ALIASES[term];
    if (mapped) {
      for (const m of mapped) expandedAliases.add(m);
    }
  }

  const formatLatinTokens = latinTokens.filter((t) => FORMAT_TOKENS.has(t));
  const nonFormatLatinTokens = latinTokens.filter((t) => !FORMAT_TOKENS.has(t));

  return {
    raw: rawQuery,
    normalized,
    lower,
    isEmpty: normalized.length === 0,
    latinTokens: [...new Set(latinTokens)],
    latinSubtokens: [...new Set(latinSubtokens)],
    formatLatinTokens: [...new Set(formatLatinTokens)],
    nonFormatLatinTokens: [...new Set(nonFormatLatinTokens)],
    downweightedFilenames: [...new Set(downweightedFilenames)],
    cjkCompounds: [...new Set(cjkCompounds)],
    cjkSingles: [...new Set(cjkSingles)],
    allCjkBigrams: [...new Set(allCjkBigrams)],
    substantiveCjkBigrams: [...new Set(substantiveCjkBigrams)],
    genericCjkBigrams: [...new Set(genericCjkBigrams)],
    expandedAliases: [...expandedAliases],
  };
}

/**
 * Extract pre-normalized field token sets for a capability or method document.
 */
export function buildDocumentProfile(doc) {
  const idLower = String(doc.id ?? '').toLowerCase();
  const nameLower = String(doc.name ?? doc.title ?? '').toLowerCase();
  const idParts = new Set(idLower.split(/[._-]+/).filter((p) => p.length >= 2));

  const fieldTexts = {
    id: idLower,
    name: nameLower,
    domain: String(doc.domain ?? '').toLowerCase(),
    purpose: String(doc.purpose ?? doc.ask ?? '').toLowerCase(),
    applicability: String(doc.applicability ?? doc.try ?? '').toLowerCase(),
    alternatives: Array.isArray(doc.alternatives)
      ? doc.alternatives.join(' ').toLowerCase()
      : Array.isArray(doc.aliases)
        ? doc.aliases.join(' ').toLowerCase()
        : '',
    source: String(doc.source ?? doc.observe ?? '').toLowerCase(),
  };

  const fullText = Object.values(fieldTexts).join(' ');
  const latinSet = new Set();
  for (const w of fullText.match(WORD_RE) ?? []) {
    latinSet.add(w);
    if (/[._-]/.test(w)) {
      for (const p of w.split(/[._-]+/)) {
        if (p.length >= 2) latinSet.add(p);
      }
    }
  }

  const cjkBigramSet = new Set();
  const cjkCharSet = new Set();
  for (const run of fullText.match(CJK_RUN_RE) ?? []) {
    for (let i = 0; i < run.length; i++) {
      cjkCharSet.add(run[i]);
      if (i + 1 < run.length) {
        cjkBigramSet.add(run.slice(i, i + 2));
      }
    }
  }

  return {
    idLower,
    nameLower,
    idParts,
    fieldTexts,
    fullText,
    latinSet,
    cjkBigramSet,
    cjkCharSet,
  };
}

/**
 * Evaluate whether a candidate document qualifies for a parsed query and produce
 * stable `matchReasons`, optional `matchNote`, and a qualification boost.
 */
export function evaluateCandidateMatch(queryInfo, profile) {
  if (queryInfo.isEmpty) {
    return {
      qualified: true,
      strength: 'browse',
      matchReasons: ['browse'],
      matchNote: null,
      boost: 1,
    };
  }

  const reasons = [];

  // 1. Exact ID or name match (highest priority, never drowned out).
  if (profile.idLower === queryInfo.lower) {
    reasons.push('exact_id');
  } else if (profile.nameLower === queryInfo.lower) {
    reasons.push('exact_name');
  }

  // 2. Non-format Latin token matches.
  let nonFormatLatinHits = 0;
  for (const tok of queryInfo.nonFormatLatinTokens) {
    if (profile.idParts.has(tok) || (tok.length >= 4 && profile.idLower.includes(tok))) {
      nonFormatLatinHits += 1;
      if (!reasons.includes('id_token')) reasons.push('id_token');
    } else if (profile.latinSet.has(tok)) {
      nonFormatLatinHits += 1;
      if (!reasons.includes('latin_term')) reasons.push('latin_term');
    }
  }
  if (nonFormatLatinHits === 0 && queryInfo.latinSubtokens.length > 0) {
    for (const sub of queryInfo.latinSubtokens) {
      if (profile.latinSet.has(sub)) {
        nonFormatLatinHits += 1;
        if (!reasons.includes('subtoken')) reasons.push('subtoken');
      }
    }
  }

  // 3. Format Latin token matches (e.g. csv, svg, html, css, markdown).
  let formatLatinHits = 0;
  for (const tok of queryInfo.formatLatinTokens) {
    if (profile.idParts.has(tok) || profile.latinSet.has(tok)) {
      formatLatinHits += 1;
    }
  }
  if (formatLatinHits > 0) {
    reasons.push('format_term');
  }

  // 4. CJK compound / substantive bigram matches.
  let compoundHits = 0;
  for (const comp of queryInfo.cjkCompounds) {
    if (profile.fullText.includes(comp)) {
      compoundHits += 1;
      if (!reasons.includes('phrase_match')) reasons.push('phrase_match');
    }
  }

  let substantiveBigramHits = 0;
  for (const bg of queryInfo.substantiveCjkBigrams) {
    if (profile.cjkBigramSet.has(bg)) {
      substantiveBigramHits += 1;
      if (!reasons.includes('bigram_match')) reasons.push('bigram_match');
    }
  }

  let genericBigramHits = 0;
  for (const bg of queryInfo.genericCjkBigrams) {
    if (profile.cjkBigramSet.has(bg)) {
      genericBigramHits += 1;
    }
  }

  // 5. Auditable bilingual alias matches (only for substantive terms).
  let aliasHits = 0;
  for (const alias of queryInfo.expandedAliases) {
    if (profile.idParts.has(alias) || profile.latinSet.has(alias)) {
      aliasHits += 1;
      if (!reasons.includes('alias_match')) reasons.push('alias_match');
    }
  }

  // 6. Single-character CJK hits (only valid when query itself is single-char).
  let singleCharHits = 0;
  for (const ch of queryInfo.cjkSingles) {
    if (profile.cjkCharSet.has(ch)) {
      singleCharHits += 1;
      if (!reasons.includes('single_char')) reasons.push('single_char');
    }
  }

  // --- Qualification Gate ---
  const hasExact = reasons.includes('exact_id') || reasons.includes('exact_name');
  if (hasExact) {
    return {
      qualified: true,
      strength: 'strong',
      matchReasons: reasons,
      matchNote: null,
      boost: reasons.includes('exact_id') ? 4.0 : 2.5,
    };
  }

  const hasCjkCompound = queryInfo.cjkCompounds.length > 0;
  const hasLatin = queryInfo.latinTokens.length > 0;
  const hasSubstantiveCjk = queryInfo.substantiveCjkBigrams.length > 0;
  const hasCjkSemanticHit = compoundHits > 0 || substantiveBigramHits > 0 || aliasHits > 0;

  // Case A: Pure Chinese compound query (no Latin tokens).
  if (hasCjkCompound && !hasLatin) {
    if (hasCjkSemanticHit) {
      return {
        qualified: true,
        strength: compoundHits > 0 || aliasHits > 0 ? 'strong' : 'partial',
        matchReasons: reasons,
        matchNote: null,
        boost: compoundHits > 0 ? 2.0 : aliasHits > 0 ? 1.6 : 1.2,
      };
    }
    // If query had ONLY generic bigrams (e.g. "工具"), allow generic bigram match.
    if (!hasSubstantiveCjk && genericBigramHits > 0) {
      return {
        qualified: true,
        strength: 'partial',
        matchReasons: ['generic_bigram'],
        matchNote: null,
        boost: 0.9,
      };
    }
    // Stray single characters or generic-only overlap when substantive intent missed -> REJECT.
    return { qualified: false, strength: 'none', matchReasons: [], matchNote: null, boost: 0 };
  }

  // Case B: Mixed Latin + CJK compound query (e.g. "SVG 动画", "Markdown 大纲").
  if (hasCjkCompound && hasLatin) {
    if (nonFormatLatinHits > 0 || (formatLatinHits > 0 && hasCjkSemanticHit)) {
      return {
        qualified: true,
        strength: 'strong',
        matchReasons: reasons,
        matchNote: null,
        boost: 1.8,
      };
    }
    if (formatLatinHits > 0 && !hasCjkSemanticHit) {
      // Matched container format (e.g. SVG) without matching the requested action/semantics (e.g. 动画).
      return {
        qualified: true,
        strength: 'partial',
        matchReasons: ['format_only'],
        matchNote: '仅匹配格式，未找到对应行为或专项检查能力。',
        boost: 0.65,
      };
    }
    if (hasCjkSemanticHit) {
      return {
        qualified: true,
        strength: 'partial',
        matchReasons: reasons,
        matchNote: null,
        boost: 1.1,
      };
    }
    return { qualified: false, strength: 'none', matchReasons: [], matchNote: null, boost: 0 };
  }

  // Case C: Pure Latin query (e.g. "CSV", "text diff", "Figma", "HTML CSS SVG", "QZXV7394NONMATCH").
  if (hasLatin && !hasCjkCompound) {
    if (nonFormatLatinHits > 0) {
      const fullCoverage = nonFormatLatinHits >= queryInfo.nonFormatLatinTokens.length;
      return {
        qualified: true,
        strength: fullCoverage ? 'strong' : 'partial',
        matchReasons: reasons,
        matchNote: null,
        boost: fullCoverage ? 1.8 : 1.1,
      };
    }
    if (formatLatinHits > 0) {
      const allFormatTokens = queryInfo.formatLatinTokens.length;
      // Single format query like "CSV" is a strong direct lookup; multi-format query with partial coverage is partial.
      const isStrongFormat = allFormatTokens === 1 && (profile.idParts.has(queryInfo.formatLatinTokens[0]) || profile.nameLower.includes(queryInfo.formatLatinTokens[0]));
      return {
        qualified: true,
        strength: isStrongFormat || formatLatinHits === allFormatTokens ? 'strong' : 'partial',
        matchReasons: isStrongFormat ? ['id_token', 'format_term'] : ['format_only'],
        matchNote: allFormatTokens > 1 && formatLatinHits < allFormatTokens ? '仅匹配部分格式，未覆盖全部所列技术栈。' : null,
        boost: isStrongFormat ? 2.2 : 0.85,
      };
    }
    return { qualified: false, strength: 'none', matchReasons: [], matchNote: null, boost: 0 };
  }

  // Case D: Pure single-character Chinese query.
  if (queryInfo.cjkSingles.length > 0 && singleCharHits > 0) {
    return {
      qualified: true,
      strength: 'partial',
      matchReasons: ['single_char'],
      matchNote: null,
      boost: 0.8,
    };
  }

  return { qualified: false, strength: 'none', matchReasons: [], matchNote: null, boost: 0 };
}
