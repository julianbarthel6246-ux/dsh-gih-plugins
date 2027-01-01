// Records end only outside quoted fields. Never repair a malformed row silently.
export function parseCsv(text, delimiter = ',', inferNumbers = true) {
  if (typeof delimiter !== 'string' || delimiter.length !== 1 || /["\r\n]/u.test(delimiter)) {
    throw new TypeError('Choose a single delimiter other than a quote or newline');
  }
  text = text.replace(/^\uFEFF/u, '');
  const rows = [];
  let headers = null, fields = [], value = '', quoted = false, closed = false;
  const fail = (reason) => {
    throw new TypeError('CSV record ' + (headers ? rows.length + 2 : 1) + ': ' + reason);
  };
  function field() {
    if (fields.length >= 2048) fail('too many columns');
    fields.push(value);
    value = '';
    closed = false;
  }
  function finish() {
    if (!fields.length && !value && !closed) return;
    field();
    if (!headers) {
      headers = fields;
      if (headers.some(h => !h.trim()) || new Set(headers).size !== headers.length) {
        fail('missing or duplicate header');
      }
    } else {
      if (headers.length !== fields.length) fail('wrong number of fields');
      const row = Object.create(null);
      fields.forEach((raw, i) => {
        const n = Number(raw);
        // Keep padded identifiers, big integers and non-decimal literals intact.
        const numeric = inferNumbers && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(raw) &&
          Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n));
        row[headers[i]] = numeric ? (n === 0 ? 0 : n) : raw;
      });
      rows.push(row);
    }
    fields = [];
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') value += ch;
      else if (text[i+1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === delimiter) field();
    else if (ch === '\n' || ch === '\r') {
      finish();
      if (ch === '\r' && text[i+1] === '\n') i++;
    } else if (closed) fail('unexpected text after closing quote');
    else if (ch === '"') {
      if (value) fail('quote inside unquoted field');
      quoted = true;
    } else value += ch;
  }
  if (quoted) fail('unterminated quoted field');
  finish();
  return {headers:headers ?? [], rows, rowCount:rows.length};
}
