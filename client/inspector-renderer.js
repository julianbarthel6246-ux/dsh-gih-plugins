/**
 * GIH-DSH Interactive DevTools Inspector HTML Renderer.
 * Exports `renderInspectorHtml(snapshot)` returning a self-contained, responsive
 * HTML/CSS/JS dashboard with 5 tabs and live search/filter.
 */

export const SAMPLE_SNAPSHOT = {
  generatedAt: '2026-12-29T17:55:00.000Z',
  profile: 'gih-research-lab',
  totalCapabilities: 12,
  domainCount: 11,
  capabilities: [
    { id: 'cap_discover', domain: 'meta', source: 'gih-dsh', status: 'active', description: 'Search across capability domains using BM25 ranking.' },
    { id: 'cap_inspect', domain: 'meta', source: 'gih-dsh', status: 'active', description: 'Read L2/L3 metadata, limitations, schemas, and examples.' },
    { id: 'org_manage', domain: 'organization', source: 'gih-dsh', status: 'active', description: 'Activate/deactivate tools, snapshot, diff, and rollback topology.' },
    { id: 'cap_create', domain: 'factory', source: 'gih-dsh', status: 'active', description: 'Create declarative composite tools, skill drafts, and plugin proposals (zero arbitrary code eval).' },
    { id: 'mcp-github', domain: 'software-engineering', source: 'mcp', status: 'available', description: 'Repository PRs, issues, code search, and workflow runs.' },
    { id: 'mcp-playwright', domain: 'web-automation', source: 'mcp', status: 'available', description: 'Headless browser inspection, DOM assertions, and screenshots.' },
    { id: 'mcp-arxiv', domain: 'academic-research', source: 'mcp', status: 'active', description: 'Search and retrieve arXiv preprints and PDF metadata.' },
    { id: 'mcp-duckdb', domain: 'data-science', source: 'mcp', status: 'active', description: 'Read-only analytical SQL queries over local Parquet/CSV/DuckDB.' },
    { id: 'mcp-semgrep', domain: 'security-audit', source: 'mcp', status: 'available', description: 'Static analysis and security rule scanning.' },
    { id: 'mcp-qdrant', domain: 'knowledge-memory', source: 'mcp', status: 'available', description: 'Semantic vector storage and nearest-neighbor retrieval.' },
    { id: 'skill-gih-self-org', domain: 'skills', source: 'local-skill', status: 'active', description: 'Self-organization guide for autonomous open-world problem solving.' },
    { id: 'router-cross-verify', domain: 'multi-model', source: 'pi-ai', status: 'active', description: 'Cold-start cross-verification across distinct model families.' },
  ],
  topology: {
    nodeCount: 4,
    activeTools: ['cap_discover', 'cap_inspect', 'org_manage', 'mcp-arxiv', 'mcp-duckdb', 'router-cross-verify'],
    ephemeralTools: ['csv_outlier_zscore_v1'],
    nodes: [
      { id: 'orchestrator-root', role: 'Coordinator', model: 'deepseek/deepseek-reasoner', depth: 0, status: 'running', tools: ['cap_discover', 'org_manage'] },
      { id: 'sub-literature', role: 'Literature Analyst', model: 'anthropic/claude-sonnet-4-5', depth: 1, status: 'running', tools: ['mcp-arxiv', 'cap_inspect'] },
      { id: 'sub-quant', role: 'Data Verifier', model: 'openai/gpt-4.1', depth: 1, status: 'idle', tools: ['mcp-duckdb', 'csv_outlier_zscore_v1'] },
      { id: 'sub-verifier', role: 'Cross-Verifier', model: 'google/gemini-2.5-pro', depth: 1, status: 'ready', tools: ['router-cross-verify'] },
    ],
  },
  blackboard: [
    { key: 'task.hypothesis', author: 'orchestrator-root', status: 'active', ts: '2026-12-29T17:50:12Z', value: 'Tool-schema drift detection via SHA-256 eliminates silent listChanged regressions.' },
    { key: 'evidence.arxiv.refs', author: 'sub-literature', status: 'verified', ts: '2026-12-29T17:52:04Z', value: '3 primary MCP specification notes confirmed on Streamable HTTP Mcp-Session-Id headers.' },
    { key: 'metrics.duckdb.rows', author: 'sub-quant', status: 'verified', ts: '2026-12-29T17:53:40Z', value: '12 domain stacks covering 49 server configurations; 0 duplicate IDs within stacks.' },
    { key: 'review.cross_family', author: 'sub-verifier', status: 'pending', ts: '2026-12-29T17:54:51Z', value: 'Awaiting cold-start verification pass using google/gemini-2.5-pro.' },
  ],
  experiences: [
    { id: 'exp-001', outcome: 'success', domain: 'mcp', summary: 'Mock transport enabled deterministic offline unit testing of JSON-RPC framing.', durationMs: 42, confidence: 0.94 },
    { id: 'exp-002', outcome: 'success', domain: 'multi-model', summary: 'Cross-family pairing prevented same-provider blind spots during spec audit.', durationMs: 1280, confidence: 0.91 },
    { id: 'exp-003', outcome: 'warning', domain: 'guard', summary: 'Credential path pattern blocked accidental read of ~/.ssh/config in balanced mode.', durationMs: 3, confidence: 1.0 },
    { id: 'exp-004', outcome: 'success', domain: 'ecosystem', summary: 'Zero-dep YAML frontmatter parser validated local SKILL.md manifests cleanly.', durationMs: 11, confidence: 0.97 },
  ],
  guard: {
    mode: 'balanced',
    stepCount: 18,
    maxSteps: 160,
    maxSubagentDepth: 4,
    maxActiveTools: 32,
    ephemeralTimeoutMs: 10000,
    auditLog: [
      { ts: '2026-12-29T17:50:10Z', kind: 'allow', tool: 'cap_discover', reason: 'Within budget (step 1/160).' },
      { ts: '2026-12-29T17:51:22Z', kind: 'allow', tool: 'mcp-arxiv', reason: 'Authorized capability in active topology.' },
      { ts: '2026-12-29T17:52:45Z', kind: 'deny', tool: 'read_file', reason: 'Sensitive credential path pattern matched ~/.ssh in balanced mode.' },
      { ts: '2026-12-29T17:53:18Z', kind: 'allow', tool: 'mcp-duckdb', reason: 'Read-only analytical query allowed.' },
      { ts: '2026-12-29T17:54:02Z', kind: 'allow', tool: 'router-cross-verify', reason: 'Cross-family verifier selected (google/gemini-2.5-pro).' },
    ],
  },
};

const GUARD_MODE_BADGE = {
  exploratory: 'ok',
  balanced: '',
  strict: 'warn',
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Generates a self-contained HTML/CSS/JS DevTools Inspector page for a GIH-DSH runtime snapshot.
 * @param {object} [snapshot=SAMPLE_SNAPSHOT]
 * @returns {string} Complete HTML document string
 */
export function renderInspectorHtml(snapshot = SAMPLE_SNAPSHOT) {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new TypeError('renderInspectorHtml requires a snapshot object.');
  }

  const capabilities = snapshot.capabilities ?? [];
  const rawTopology = snapshot.topology ?? {};
  const nodes = rawTopology.nodes ?? [];
  const rawGuard = snapshot.guard ?? {};

  const data = {
    generatedAt: snapshot.generatedAt ?? new Date().toISOString(),
    profile: snapshot.profile ?? 'balanced',
    totalCapabilities: snapshot.totalCapabilities ?? capabilities.length,
    domainCount: snapshot.domainCount ?? new Set(capabilities.map((c) => c.domain).filter(Boolean)).size,
    capabilities,
    topology: {
      nodeCount: rawTopology.nodeCount ?? nodes.length,
      activeTools: rawTopology.activeTools ?? [],
      ephemeralTools: rawTopology.ephemeralTools ?? [],
      nodes,
    },
    blackboard: snapshot.blackboard ?? [],
    experiences: snapshot.experiences ?? [],
    guard: {
      mode: rawGuard.mode ?? 'balanced',
      stepCount: rawGuard.stepCount ?? 0,
      maxSteps: rawGuard.maxSteps ?? 120,
      maxSubagentDepth: rawGuard.maxSubagentDepth ?? 3,
      maxActiveTools: rawGuard.maxActiveTools ?? 24,
      ephemeralTimeoutMs: rawGuard.ephemeralTimeoutMs ?? 5000,
      auditLog: rawGuard.auditLog ?? [],
    },
    ...(snapshot.runtimeStatus ? { runtimeStatus: snapshot.runtimeStatus } : {}),
  };

  const guardBadgeClass = Object.hasOwn(GUARD_MODE_BADGE, data.guard.mode)
    ? GUARD_MODE_BADGE[data.guard.mode]
    : 'deny';
  const title = `GIH-DSH Inspector — ${escapeHtml(data.profile)}`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    :root {
      --bg: #0f172a;
      --surface: #1e293b;
      --surface-2: #0b1220;
      --border: #334155;
      --text: #e2e8f0;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --accent-soft: rgba(56, 189, 248, 0.14);
      --ok: #34d399;
      --ok-soft: rgba(52, 211, 153, 0.14);
      --warn: #fbbf24;
      --warn-soft: rgba(251, 191, 36, 0.14);
      --deny: #f87171;
      --deny-soft: rgba(248, 113, 113, 0.14);
      --radius: 10px;
      --font: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--font);
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .shell {
      max-width: 1280px;
      margin: 0 auto;
      padding: 20px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 18px;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--border);
    }
    .brand h1 {
      margin: 0;
      font-size: 1.35rem;
      letter-spacing: -0.01em;
    }
    .brand p {
      margin: 2px 0 0;
      font-size: 0.85rem;
      color: var(--muted);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 600;
      background: var(--accent-soft);
      color: var(--accent);
      font-family: var(--mono);
    }
    .badge.ok { background: var(--ok-soft); color: var(--ok); }
    .badge.warn { background: var(--warn-soft); color: var(--warn); }
    .badge.deny { background: var(--deny-soft); color: var(--deny); }
    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 12px;
      margin-bottom: 18px;
    }
    .kpi {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 12px 14px;
    }
    .kpi .label {
      font-size: 0.75rem;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .kpi .value {
      margin-top: 4px;
      font-size: 1.4rem;
      font-weight: 700;
      font-family: var(--mono);
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 14px;
    }
    .tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .tab-btn {
      background: var(--surface);
      color: var(--muted);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 13px;
      font-size: 0.85rem;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .tab-btn:hover { color: var(--text); border-color: var(--accent); }
    .tab-btn.active {
      background: var(--accent-soft);
      color: var(--accent);
      border-color: var(--accent);
    }
    .search-box {
      flex: 1 1 240px;
      max-width: 340px;
    }
    .search-box input {
      width: 100%;
      padding: 8px 12px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--text);
      font-size: 0.88rem;
      outline: none;
    }
    .search-box input:focus { border-color: var(--accent); }
    .panel {
      display: none;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px;
    }
    .panel.active { display: block; }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
      gap: 12px;
    }
    .card {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
    }
    .card h3 {
      margin: 0 0 6px;
      font-size: 0.95rem;
      font-family: var(--mono);
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .card p {
      margin: 6px 0 0;
      font-size: 0.83rem;
      color: var(--muted);
    }
    .meta {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
      font-size: 0.72rem;
      color: var(--muted);
      font-family: var(--mono);
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.84rem;
    }
    th, td {
      text-align: left;
      padding: 10px 8px;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
    }
    th {
      color: var(--muted);
      font-size: 0.75rem;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    code {
      font-family: var(--mono);
      font-size: 0.82em;
      color: var(--accent);
    }
    .empty {
      color: var(--muted);
      font-size: 0.9rem;
      padding: 20px 0;
      text-align: center;
    }
    .progress {
      width: 100%;
      height: 10px;
      background: var(--surface-2);
      border-radius: 999px;
      overflow: hidden;
      margin: 8px 0 16px;
      border: 1px solid var(--border);
    }
    .progress > div {
      height: 100%;
      background: var(--accent);
    }
    footer {
      margin-top: 18px;
      font-size: 0.78rem;
      color: var(--muted);
      text-align: right;
      font-family: var(--mono);
    }
    @media (max-width: 640px) {
      .shell { padding: 12px; }
      .search-box { max-width: none; }
      table { display: block; overflow-x: auto; }
    }
  </style>
</head>
<body>
  <div class="shell">
    <header>
      <div class="brand">
        <h1>GIH-DSH DevTools Inspector</h1>
        <p>Open Capability Environment &amp; Autonomous Self-Organization Runtime</p>
      </div>
      <div>
        <span class="badge">profile: ${escapeHtml(data.profile)}</span>
        <span class="badge${guardBadgeClass ? ` ${guardBadgeClass}` : ''}">guard: ${escapeHtml(data.guard.mode)}</span>
      </div>
    </header>

    <section class="kpis" id="kpi-row"></section>

    <div class="toolbar">
      <nav class="tabs" role="tablist" aria-label="Inspector views">
        <button class="tab-btn active" id="tab-capabilities" data-tab="capabilities" role="tab" aria-selected="true" aria-controls="panel-capabilities">Open Capability Map</button>
        <button class="tab-btn" id="tab-topology" data-tab="topology" role="tab" aria-selected="false" aria-controls="panel-topology">Active Organization Topology</button>
        <button class="tab-btn" id="tab-blackboard" data-tab="blackboard" role="tab" aria-selected="false" aria-controls="panel-blackboard">Shared Blackboard</button>
        <button class="tab-btn" id="tab-experiences" data-tab="experiences" role="tab" aria-selected="false" aria-controls="panel-experiences">Experience Traces</button>
        <button class="tab-btn" id="tab-guard" data-tab="guard" role="tab" aria-selected="false" aria-controls="panel-guard">Guard &amp; Budget Audit</button>
        <button class="tab-btn" id="tab-runtime" data-tab="runtime" role="tab" aria-selected="false" aria-controls="panel-runtime">Runtime Effectiveness</button>
      </nav>
      <div class="search-box">
        <input type="search" id="search-input" placeholder="Search / filter current tab..." aria-label="Filter items" />
      </div>
    </div>

    <main>
      <section class="panel active" id="panel-capabilities" role="tabpanel" aria-labelledby="tab-capabilities"></section>
      <section class="panel" id="panel-topology" role="tabpanel" aria-labelledby="tab-topology"></section>
      <section class="panel" id="panel-blackboard" role="tabpanel" aria-labelledby="tab-blackboard"></section>
      <section class="panel" id="panel-experiences" role="tabpanel" aria-labelledby="tab-experiences"></section>
      <section class="panel" id="panel-guard" role="tabpanel" aria-labelledby="tab-guard"></section>
      <section class="panel" id="panel-runtime" role="tabpanel" aria-labelledby="tab-runtime"></section>
    </main>

    <footer>Snapshot: ${escapeHtml(data.generatedAt)}</footer>
  </div>

  <script id="gih-snapshot-data" type="application/json">${safeJsonForScript(data)}</script>
  <script>
    (function () {
      const snapshot = JSON.parse(document.getElementById('gih-snapshot-data').textContent);
      let activeTab = 'capabilities';
      let query = '';

      function esc(v) {
        return String(v == null ? '' : v)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      function formatValue(v) {
        if (v == null) return '';
        if (typeof v === 'object') return JSON.stringify(v);
        return String(v);
      }

      function collectSearchValues(val, out) {
        if (val == null) return;
        if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
          out.push(String(val));
          return;
        }
        if (Array.isArray(val)) {
          for (const item of val) collectSearchValues(item, out);
          return;
        }
        if (typeof val === 'object') {
          for (const v of Object.values(val)) collectSearchValues(v, out);
        }
      }

      function matches(obj) {
        if (!query) return true;
        const parts = [];
        collectSearchValues(obj, parts);
        return parts.join(' ').toLowerCase().includes(query);
      }

      const STATUS_CLASS = {
        active: 'ok', verified: 'ok', success: 'ok', allow: 'ok', running: 'ok',
        warning: 'warn', pending: 'warn', idle: 'warn',
        deny: 'deny', error: 'deny', blocked: 'deny',
      };

      function statusBadge(status) {
        const cls = STATUS_CLASS[String(status == null ? '' : status).toLowerCase()];
        return '<span class="badge' + (cls ? ' ' + cls : '') + '">' + esc(status || 'info') + '</span>';
      }

      function budgetPercent(guard) {
        if (!Number.isFinite(guard.stepCount) || !Number.isFinite(guard.maxSteps) || guard.maxSteps <= 0) return 0;
        return Math.max(0, Math.min(100, Math.round((guard.stepCount / guard.maxSteps) * 100)));
      }

      function renderKpis() {
        const el = document.getElementById('kpi-row');
        const items = [
          ['Capabilities', snapshot.totalCapabilities],
          ['Domains', snapshot.domainCount],
          ['Org Nodes', snapshot.topology.nodeCount],
          ['Active Tools', snapshot.topology.activeTools.length],
          ['Blackboard Keys', snapshot.blackboard.length],
          ['Step Budget', snapshot.guard.stepCount + ' / ' + snapshot.guard.maxSteps + ' (' + budgetPercent(snapshot.guard) + '%)'],
        ];
        el.innerHTML = items
          .map(([label, val]) => '<div class="kpi"><div class="label">' + esc(label) + '</div><div class="value">' + esc(val) + '</div></div>')
          .join('');
      }

      function renderCapabilities() {
        const el = document.getElementById('panel-capabilities');
        const rows = snapshot.capabilities.filter(matches);
        if (!rows.length) {
          el.innerHTML = '<div class="empty">No matching capabilities.</div>';
          return;
        }
        el.innerHTML = '<div class="grid">' + rows.map((c) => (
          '<article class="card">' +
            '<h3><span>' + esc(c.id) + '</span>' + statusBadge(c.status) + '</h3>' +
            '<p>' + esc(c.description) + '</p>' +
            '<div class="meta"><span>domain:' + esc(c.domain) + '</span><span>source:' + esc(c.source) + '</span></div>' +
          '</article>'
        )).join('') + '</div>';
      }

      function renderTopology() {
        const el = document.getElementById('panel-topology');
        const nodes = snapshot.topology.nodes.filter(matches);
        const toolsHtml =
          '<div class="meta" style="margin-bottom:12px;">' +
            '<span><strong>Active Tools (' + snapshot.topology.activeTools.length + '):</strong> ' + esc(snapshot.topology.activeTools.join(', ') || 'none') + '</span>' +
            '<span><strong>Ephemeral (' + snapshot.topology.ephemeralTools.length + '):</strong> ' + esc(snapshot.topology.ephemeralTools.join(', ') || 'none') + '</span>' +
          '</div>';
        if (!nodes.length) {
          el.innerHTML = toolsHtml + '<div class="empty">No matching organization nodes.</div>';
          return;
        }
        el.innerHTML = toolsHtml + '<div class="grid">' + nodes.map((n) => (
          '<article class="card">' +
            '<h3><span>' + esc(n.id) + '</span>' + statusBadge(n.status) + '</h3>' +
            '<p>Role: <strong>' + esc(n.role) + '</strong></p>' +
            '<div class="meta"><span>depth:' + esc(n.depth) + '</span><span>model:' + esc(n.model) + '</span></div>' +
            '<div class="meta"><span>tools:' + esc((n.tools || []).join(', ')) + '</span></div>' +
          '</article>'
        )).join('') + '</div>';
      }

      function renderBlackboard() {
        const el = document.getElementById('panel-blackboard');
        const rows = snapshot.blackboard.filter(matches);
        if (!rows.length) {
          el.innerHTML = '<div class="empty">No matching blackboard entries.</div>';
          return;
        }
        el.innerHTML = '<table><thead><tr><th>Key</th><th>Author</th><th>Status</th><th>Value</th><th>Timestamp</th></tr></thead><tbody>' +
          rows.map((b) => (
            '<tr>' +
              '<td><code>' + esc(b.key) + '</code></td>' +
              '<td>' + esc(b.author) + '</td>' +
              '<td>' + statusBadge(b.status) + '</td>' +
              '<td>' + esc(formatValue(b.value)) + '</td>' +
              '<td><code>' + esc(b.ts) + '</code></td>' +
            '</tr>'
          )).join('') +
        '</tbody></table>';
      }

      function renderExperiences() {
        const el = document.getElementById('panel-experiences');
        const rows = snapshot.experiences.filter(matches);
        if (!rows.length) {
          el.innerHTML = '<div class="empty">No matching experience traces.</div>';
          return;
        }
        el.innerHTML = '<table><thead><tr><th>ID</th><th>Domain</th><th>Outcome</th><th>Summary</th><th>Duration</th><th>Confidence</th></tr></thead><tbody>' +
          rows.map((e) => (
            '<tr>' +
              '<td><code>' + esc(e.id) + '</code></td>' +
              '<td>' + esc(e.domain) + '</td>' +
              '<td>' + statusBadge(e.outcome) + '</td>' +
              '<td>' + esc(e.summary) + '</td>' +
              '<td><code>' + esc(e.durationMs) + 'ms</code></td>' +
              '<td><code>' + esc(e.confidence) + '</code></td>' +
            '</tr>'
          )).join('') +
        '</tbody></table>';
      }

      function renderGuard() {
        const el = document.getElementById('panel-guard');
        const g = snapshot.guard;
        const pct = budgetPercent(g);
        const logs = (g.auditLog || []).filter(matches);
        const header =
          '<div class="meta" style="margin-bottom:8px;">' +
            '<span>mode: <strong>' + esc(g.mode) + '</strong></span>' +
            '<span>steps: <strong>' + esc(g.stepCount) + '/' + esc(g.maxSteps) + '</strong></span>' +
            '<span>maxSubagentDepth: <strong>' + esc(g.maxSubagentDepth) + '</strong></span>' +
            '<span>maxActiveTools: <strong>' + esc(g.maxActiveTools) + '</strong></span>' +
            '<span>ephemeralTimeoutMs: <strong>' + esc(g.ephemeralTimeoutMs) + '</strong></span>' +
          '</div>' +
          '<div class="progress" aria-label="Step budget usage"><div style="width:' + pct + '%;"></div></div>';
        if (!logs.length) {
          el.innerHTML = header + '<div class="empty">No matching audit entries.</div>';
          return;
        }
        el.innerHTML = header + '<table><thead><tr><th>Timestamp</th><th>Decision</th><th>Tool</th><th>Reason</th></tr></thead><tbody>' +
          logs.map((l) => (
            '<tr>' +
              '<td><code>' + esc(l.ts) + '</code></td>' +
              '<td>' + statusBadge(l.kind) + '</td>' +
              '<td><code>' + esc(l.tool) + '</code></td>' +
              '<td>' + esc(l.reason || '') + '</td>' +
            '</tr>'
          )).join('') +
        '</tbody></table>';
      }

      function renderRuntime() {
        const el = document.getElementById('panel-runtime');
        const rt = snapshot.runtimeStatus || null;
        if (!rt) {
          el.innerHTML = '<div class="empty">Runtime effectiveness data not attached (offline snapshot).</div>';
          return;
        }
        const cov = rt.coverage || {};
        const runs = rt.nativeRuns || {};
        const ivs = (rt.interventions || []).filter(matches);
        const header =
          '<div class="meta" style="margin-bottom:10px;">' +
            '<span>integration: <strong>' + esc(rt.requested) + ' / ' + esc(rt.effective) + '</strong></span>' +
            '<span>memory: <strong>' + esc(rt.memory) + '</strong></span>' +
            '<span>gihToolCalls: <strong>' + esc(rt.gihToolCalls) + '</strong></span>' +
            '<span>linkedDispatch: <strong>' + esc(runs.linkedDispatch || 0) + '</strong></span>' +
            '<span>unknownRuns: <strong>' + esc(runs.unknown || 0) + '</strong></span>' +
            '<span>billedExtraTokens: <strong>' + esc(rt.billedExtraTokens == null ? 'unknown' : rt.billedExtraTokens) + '</strong></span>' +
            '<span>effectOnQuality: <strong>' + esc(rt.effectOnQuality == null ? 'unknown' : rt.effectOnQuality) + '</strong></span>' +
          '</div>' +
          '<div class="meta" style="margin-bottom:10px;">' +
            '<span>write:' + esc(cov.write || 'not_covered') + '</span>' +
            '<span>edit:' + esc(cov.edit || 'not_covered') + '</span>' +
            '<span>apply_patch:' + esc(cov.apply_patch || 'not_covered') + '</span>' +
            '<span>subagent:' + esc(cov.subagent || 'not_covered') + '</span>' +
            '<span>shell:' + esc(cov.shell || 'not_covered') + '</span>' +
            '<span>remote:' + esc(cov.remote || 'not_covered') + '</span>' +
          '</div>';
        if (!ivs.length) {
          el.innerHTML = header + '<div class="empty">No matching runtime interventions.</div>';
          return;
        }
        el.innerHTML = header + '<table><thead><tr><th>Seq</th><th>Offset</th><th>Kind</th><th>Source</th><th>Actor</th><th>Decision</th><th>Code</th><th>Evidence</th></tr></thead><tbody>' +
          ivs.map((iv) => (
            '<tr>' +
              '<td><code>' + esc(iv.seq) + '</code></td>' +
              '<td><code>' + esc(iv.offsetMs) + 'ms</code></td>' +
              '<td>' + esc(iv.kind) + '</td>' +
              '<td><code>' + esc(iv.source) + '</code></td>' +
              '<td><code>' + esc(iv.actorAlias) + '</code></td>' +
              '<td>' + statusBadge(iv.decision) + '</td>' +
              '<td><code>' + esc(iv.code || '') + '</code></td>' +
              '<td>' + esc(iv.evidence || 'unknown') + '</td>' +
            '</tr>'
          )).join('') +
        '</tbody></table>';
      }

      const tabRenderers = {
        capabilities: renderCapabilities,
        topology: renderTopology,
        blackboard: renderBlackboard,
        experiences: renderExperiences,
        guard: renderGuard,
        runtime: renderRuntime,
      };

      function renderActive() {
        tabRenderers[activeTab]();
      }

      document.querySelectorAll('.tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeTab = btn.dataset.tab;
          document.querySelectorAll('.tab-btn').forEach((b) => {
            const isSel = b === btn;
            b.classList.toggle('active', isSel);
            b.setAttribute('aria-selected', isSel ? 'true' : 'false');
          });
          document.querySelectorAll('.panel').forEach((p) => {
            p.classList.toggle('active', p.id === 'panel-' + activeTab);
          });
          renderActive();
        });
      });

      document.getElementById('search-input').addEventListener('input', (e) => {
        query = e.target.value.trim().toLowerCase();
        renderActive();
      });

      renderKpis();
      renderActive();
    })();
  </script>
</body>
</html>
`;
}

/**
 * Builds a real-data-driven DevTools Inspector snapshot directly from a live GihRuntime instance.
 * Matches the actual runtime shape returned by createGihRuntime().
 * @param {object} runtime - Live GihRuntime instance from createGihRuntime()
 * @param {object} [options]
 * @returns {object} Snapshot compatible with renderInspectorHtml()
 */
export function buildInspectorSnapshot(runtime, options = {}) {
  if (!runtime || typeof runtime !== 'object') {
    throw new TypeError('buildInspectorSnapshot requires a live GihRuntime instance.');
  }
  const caps = typeof runtime.registry?.list === 'function' ? runtime.registry.list() : [];
  const capabilities = caps.map((c) => ({
    id: c.id,
    domain: c.domain ?? 'general',
    source: c.source ?? 'catalog',
    status: c.lifecycle_state ?? c.binding ?? 'available',
    description: c.purpose ?? c.description ?? '',
  }));

  const orgTopo = runtime.organization?.topology ?? {};
  const nodes = orgTopo.nodes instanceof Map
    ? [...orgTopo.nodes.values()].map((n) => ({
        id: n.id,
        role: n.role ?? n.kind ?? 'node',
        model: n.model ?? 'default',
        depth: n.depth ?? 0,
        status: n.status ?? 'ready',
        tools: Array.isArray(n.tools) ? n.tools : [],
      }))
    : [];
  const activeTools = orgTopo.activeTools instanceof Set
    ? [...orgTopo.activeTools]
    : (Array.isArray(orgTopo.activeTools) ? orgTopo.activeTools : []);
  const ephemeralTools = typeof runtime.factory?.listEphemeral === 'function'
    ? runtime.factory.listEphemeral().map((e) => (typeof e === 'string' ? e : e.name))
    : [];

  const wm = typeof runtime.contextBridge?.getWorkingMemory === 'function'
    ? runtime.contextBridge.getWorkingMemory()
    : { items: [] };
  const wmEntries = wm.items && typeof wm.items === 'object' ? Object.entries(wm.items) : [];
  const blackboard = wmEntries.map(([key, entry]) => ({
    key,
    author: entry.provenance ?? entry.scope ?? 'agent',
    status: entry.pinned ? 'verified' : 'active',
    ts: entry.updatedAt ?? new Date().toISOString(),
    value: typeof entry.value === 'string' ? entry.value : JSON.stringify(entry.value),
  }));

  const expIterable = runtime.experience?.hypotheses instanceof Map
    ? [...runtime.experience.hypotheses.values()]
    : [];
  const experiences = expIterable.map((exp) => ({
    id: exp.experience_id ?? 'exp',
    outcome: exp.interpretation?.status ?? 'unverified',
    domain: exp.capability?.id ?? 'general',
    summary: exp.interpretation?.description ?? exp.task_context ?? '',
    durationMs: 0,
    confidence: exp.interpretation?.status === 'verified' ? 0.95 : (exp.interpretation?.status === 'refuted' ? 0.1 : 0.5),
  }));

  const guardStatus = typeof runtime.guard?.getStatus === 'function' ? runtime.guard.getStatus() : {};
  const auditLog = Array.isArray(runtime.guard?.auditLog) ? runtime.guard.auditLog : [];

  return {
    generatedAt: new Date().toISOString(),
    profile: options.profile ?? 'gih-dsh-3.0',
    totalCapabilities: capabilities.length,
    domainCount: new Set(capabilities.map((c) => c.domain).filter(Boolean)).size,
    capabilities,
    topology: {
      nodeCount: nodes.length,
      activeTools,
      ephemeralTools,
      nodes,
    },
    blackboard,
    experiences,
    guard: {
      mode: guardStatus.mode ?? 'balanced',
      stepCount: guardStatus.stepCount ?? 0,
      maxSteps: guardStatus.maxSteps ?? 160,
      maxSubagentDepth: guardStatus.maxSubagentDepth ?? 4,
      maxActiveTools: guardStatus.maxActiveTools ?? 32,
      ephemeralTimeoutMs: guardStatus.ephemeralTimeoutMs ?? 10000,
      auditLog,
    },
  };
}
