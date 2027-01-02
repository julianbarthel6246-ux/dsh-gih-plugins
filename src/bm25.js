/**
 * Lightweight bilingual (Chinese character/bigram + Latin/alphanumeric word) BM25 retriever.
 * Zero external dependencies so GIH-DSH boots cleanly in any Node/DSH profile.
 *
 * v3.3: Adds optional `extraTerms` and `evaluate` qualification hook while keeping
 * default behavior 100% backward-compatible for org-knowledge and experience-store.
 */

const CJK_RUN_RE = /[\u4e00-\u9fff]+/g;
const WORD_RE = /[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?/g;

export function tokenize(text = '') {
  if (!text) return [];
  const lower = text.toLowerCase();
  const tokens = [];

  for (const w of lower.match(WORD_RE) ?? []) {
    tokens.push(w);
    if (/[._-]/.test(w)) {
      for (const part of w.split(/[._-]+/)) {
        if (part.length >= 2) tokens.push(part);
      }
    }
  }

  for (const run of lower.match(CJK_RUN_RE) ?? []) {
    for (let i = 0; i < run.length; i++) {
      tokens.push(run[i]);
      if (i + 1 < run.length) {
        tokens.push(run.slice(i, i + 2));
      }
    }
  }

  return tokens;
}

export class BM25Index {
  constructor({ k1 = 1.5, b = 0.75, singleCharWeight = 1 } = {}) {
    this.singleCharWeight = singleCharWeight;
    this.k1 = k1;
    this.b = b;
    this.docs = new Map();
    this.docFreq = new Map();
    this.avgDocLen = 1;
    this._dirty = false;
  }

  clear() {
    this.docs.clear();
    this.docFreq.clear();
    this.avgDocLen = 1;
    this._dirty = false;
  }

  addDocument(id, fields, payload, meta = null) {
    // fields: array of { text: string, weight?: number, field?: string }
    const tf = new Map();
    let length = 0;
    for (const { text, weight = 1 } of fields) {
      for (const tok of tokenize(text)) {
        tf.set(tok, (tf.get(tok) ?? 0) + weight);
        length += weight;
      }
    }
    this.docs.set(id, { id, tf, length, payload, meta });
    this._dirty = true;
  }

  build() {
    this.docFreq.clear();
    let totalLen = 0;
    for (const doc of this.docs.values()) {
      totalLen += doc.length;
      for (const term of doc.tf.keys()) {
        this.docFreq.set(term, (this.docFreq.get(term) ?? 0) + 1);
      }
    }
    this.avgDocLen = totalLen > 0 ? totalLen / this.docs.size : 1;
    this._dirty = false;
  }

  /**
   * Computes the full filtered candidate set before pagination so totalMatched is
   * independent of limit/offset, with deterministic ID tie-breaking.
   */
  searchPage(query = '', { limit = 10, offset = 0, filter, boost, extraTerms = null, evaluate = null } = {}) {
    const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
    const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 10;
    if (this.docs.size === 0) {
      return { totalMatched: 0, returned: 0, hasMore: false, nextOffset: null, items: [] };
    }
    if (this._dirty) this.build();

    const rawTerms = tokenize(query);
    const qTerms = extraTerms && extraTerms.length > 0 ? [...rawTerms, ...extraTerms] : rawTerms;
    let matched;
    if (rawTerms.length === 0) {
      matched = [];
      for (const doc of this.docs.values()) {
        if (filter && !filter(doc.payload)) continue;
        const evalRes = evaluate ? evaluate(doc.payload, doc.meta) : null;
        if (evalRes && evalRes.qualified === false) continue;
        matched.push({ id: doc.id, score: 0, item: doc.payload, match: evalRes });
      }
    } else {
      const N = this.docs.size;
      const hasBigrams = qTerms.some((t) => /^[\u4e00-\u9fff]{2}$/.test(t));
      const termIdfs = [...new Set(qTerms)].map((term) => {
        const df = this.docFreq.get(term) ?? 0;
        const weight = hasBigrams && /^[\u4e00-\u9fff]$/.test(term) ? this.singleCharWeight : 1;
        return { term, idf: weight * Math.log(1 + Math.max(0, (N - df + 0.5) / (df + 0.5))) };
      });

      matched = [];
      for (const doc of this.docs.values()) {
        if (filter && !filter(doc.payload)) continue;
        const evalRes = evaluate ? evaluate(doc.payload, doc.meta) : null;
        if (evalRes && evalRes.qualified === false) continue;

        let score = 0;
        for (const { term, idf } of termIdfs) {
          const freq = doc.tf.get(term);
          if (!freq) continue;
          const denom = freq + this.k1 * (1 - this.b + (this.b * doc.length) / this.avgDocLen);
          score += idf * ((freq * (this.k1 + 1)) / denom);
        }
        // If evaluate qualified via exact ID or alias even when raw BM25 was 0, assign minimal positive floor.
        if (score <= 0 && evalRes?.qualified && evalRes.strength !== 'none') {
          score = 0.5;
        }
        if (score > 0 && evalRes?.boost) score *= evalRes.boost;
        if (score > 0 && boost) score *= boost(doc.payload);
        if (score > 0) {
          matched.push({ id: doc.id, score: Number(score.toFixed(4)), item: doc.payload, match: evalRes });
        }
      }
      const exactTier = (m) => {
        const reasons = m?.match?.matchReasons;
        if (!Array.isArray(reasons)) return 0;
        if (reasons.includes('exact_id')) return 2;
        if (reasons.includes('exact_name')) return 1;
        return 0;
      };
      matched.sort((a, b) => exactTier(b) - exactTier(a) || b.score - a.score || a.id.localeCompare(b.id));
    }

    const totalMatched = matched.length;
    const items = safeLimit === 0 ? [] : matched.slice(safeOffset, safeOffset + safeLimit);
    const returned = items.length;
    const hasMore = safeLimit > 0 && safeOffset + returned < totalMatched;
    return {
      totalMatched,
      returned,
      hasMore,
      nextOffset: hasMore ? safeOffset + returned : null,
      items,
    };
  }

  search(query = '', { limit = 10, filter } = {}) {
    return this.searchPage(query, { limit, offset: 0, filter }).items;
  }
}
