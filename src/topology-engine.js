/**
 * Full DAG & Organizational Topology Graph Engine (Zero-Dependency ESM).
 * Supports node/edge management, cycle detection, topological sorting,
 * critical path analysis, structural metrics, subgraph extraction,
 * Mermaid/DOT export, and snapshot/restore.
 */

function escapeMermaidLabel(value) {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '#quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\[/g, '&#91;')
    .replace(/]/g, '&#93;')
    .replace(/\(/g, '&#40;')
    .replace(/\)/g, '&#41;');
}

function escapeDotLabel(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, '\\n');
}

export class TopologyEngine {
  constructor() {
    this.nodes = new Map(); // id -> { id, kind, role, metadata }
    this.edges = new Map(); // JSON.stringify([from, to]) -> { from, to, relation, weight }
  }

  addNode({ id, kind = 'agent', role = '', metadata = {} } = {}) {
    if (!id || typeof id !== 'string') {
      throw new Error('TopologyEngine.addNode requires a non-empty string "id".');
    }
    const node = { id, kind, role, metadata: structuredClone(metadata) };
    this.nodes.set(id, node);
    return node;
  }

  removeNode(id) {
    if (!this.nodes.delete(id)) return false;
    for (const [key, edge] of this.edges.entries()) {
      if (edge.from === id || edge.to === id) {
        this.edges.delete(key);
      }
    }
    return true;
  }

  addEdge({ from, to, relation = 'delegates', weight = 1 } = {}) {
    if (!from || !to) {
      throw new Error('TopologyEngine.addEdge requires both "from" and "to" node IDs.');
    }
    if (!this.nodes.has(from)) {
      throw new Error(`Source node '${from}' does not exist.`);
    }
    if (!this.nodes.has(to)) {
      throw new Error(`Target node '${to}' does not exist.`);
    }
    const key = JSON.stringify([from, to]);
    if (this.edges.has(key)) {
      throw new Error(`Edge '${key}' already exists.`);
    }
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) {
      throw new TypeError(`Edge weight must be a non-negative finite number, got ${weight}.`);
    }
    const edge = { from, to, relation, weight };
    this.edges.set(key, edge);
    return edge;
  }

  removeEdge(from, to) {
    return this.edges.delete(JSON.stringify([from, to]));
  }

  _buildAdjacency() {
    const outgoing = new Map();
    const incoming = new Map();
    for (const id of this.nodes.keys()) {
      outgoing.set(id, []);
      incoming.set(id, []);
    }
    for (const edge of this.edges.values()) {
      outgoing.get(edge.from).push(edge);
      incoming.get(edge.to).push(edge);
    }
    return { outgoing, incoming };
  }

  detectCycles() {
    const { outgoing } = this._buildAdjacency();
    const color = new Map(); // 0=white, 1=gray, 2=black
    const stack = [];
    const cycles = [];

    const dfs = (u) => {
      color.set(u, 1);
      stack.push(u);
      for (const edge of outgoing.get(u)) {
        const v = edge.to;
        const c = color.get(v) ?? 0;
        if (c === 1) {
          cycles.push([...stack.slice(stack.indexOf(v)), v]);
        } else if (c === 0) {
          dfs(v);
        }
      }
      stack.pop();
      color.set(u, 2);
    };

    for (const id of this.nodes.keys()) {
      if ((color.get(id) ?? 0) === 0) dfs(id);
    }

    return { hasCycles: cycles.length > 0, cycles };
  }

  _topologicalOrder(outgoing, incoming) {
    const inDegree = new Map();
    const queue = [];

    for (const id of this.nodes.keys()) {
      const deg = incoming.get(id).length;
      inDegree.set(id, deg);
      if (deg === 0) queue.push(id);
    }

    const order = [];
    for (let head = 0; head < queue.length; head++) {
      const u = queue[head];
      order.push(u);
      for (const edge of outgoing.get(u)) {
        const v = edge.to;
        const nextDeg = inDegree.get(v) - 1;
        inDegree.set(v, nextDeg);
        if (nextDeg === 0) queue.push(v);
      }
    }
    return order;
  }

  topologicalSort() {
    const { outgoing, incoming } = this._buildAdjacency();
    const order = this._topologicalOrder(outgoing, incoming);

    if (order.length !== this.nodes.size) {
      const err = new Error('Topology contains cycles; cannot compute topological sort.');
      err.code = 'CYCLE_DETECTED';
      err.cycles = this.detectCycles().cycles;
      throw err;
    }

    return order;
  }

  getCriticalPath() {
    if (this.nodes.size === 0) {
      return { ok: true, path: [], totalWeight: 0 };
    }

    const { outgoing, incoming } = this._buildAdjacency();
    const order = this._topologicalOrder(outgoing, incoming);
    if (order.length !== this.nodes.size) {
      return {
        ok: false,
        path: [],
        totalWeight: 0,
        error: 'Topology contains cycles; cannot compute critical path.',
        cycles: this.detectCycles().cycles,
      };
    }

    const dist = new Map(order.map((id) => [id, 0]));
    const prev = new Map(order.map((id) => [id, null]));

    for (const u of order) {
      const d = dist.get(u);
      for (const edge of outgoing.get(u)) {
        const candidate = d + edge.weight;
        if (candidate > dist.get(edge.to)) {
          dist.set(edge.to, candidate);
          prev.set(edge.to, u);
        }
      }
    }

    let bestNode = order[0];
    let maxWeight = dist.get(bestNode);
    for (const id of order) {
      if (dist.get(id) > maxWeight) {
        maxWeight = dist.get(id);
        bestNode = id;
      }
    }

    const path = [];
    for (let cur = bestNode; cur !== null; cur = prev.get(cur)) {
      path.push(cur);
    }
    path.reverse();

    return { ok: true, path, totalWeight: maxWeight };
  }

  getMetrics() {
    const nodeCount = this.nodes.size;
    const edgeCount = this.edges.size;
    const density = nodeCount > 1 ? Number((edgeCount / (nodeCount * (nodeCount - 1))).toFixed(4)) : 0;

    const { outgoing, incoming } = this._buildAdjacency();
    const fanOut = Object.create(null);
    const isolatedNodes = [];
    let maxOut = 0;

    for (const id of this.nodes.keys()) {
      const outDeg = outgoing.get(id).length;
      const inDeg = incoming.get(id).length;
      fanOut[id] = outDeg;
      if (outDeg > maxOut) maxOut = outDeg;
      if (outDeg === 0 && inDeg === 0) isolatedNodes.push(id);
    }

    const hubNodes = Object.entries(fanOut)
      .filter(([, deg]) => deg > 0 && deg === maxOut)
      .map(([id]) => id);

    const order = this._topologicalOrder(outgoing, incoming);
    let maxDepth = -1;
    if (order.length === nodeCount) {
      maxDepth = 0;
      const depth = new Map();
      for (const u of order) {
        const inc = incoming.get(u);
        let d = 0;
        for (const e of inc) {
          const cand = depth.get(e.from) + 1;
          if (cand > d) d = cand;
        }
        depth.set(u, d);
        if (d > maxDepth) maxDepth = d;
      }
    }

    return { nodeCount, edgeCount, density, maxDepth, fanOut: { ...fanOut }, hubNodes, isolatedNodes };
  }

  extractSubgraph(rootId) {
    if (!this.nodes.has(rootId)) {
      throw new Error(`Root node '${rootId}' does not exist.`);
    }
    const sub = new TopologyEngine();
    const { outgoing } = this._buildAdjacency();
    const visited = new Set([rootId]);
    const queue = [rootId];

    for (let head = 0; head < queue.length; head++) {
      const u = queue[head];
      sub.addNode(this.nodes.get(u));
      for (const edge of outgoing.get(u)) {
        if (!visited.has(edge.to)) {
          visited.add(edge.to);
          queue.push(edge.to);
        }
      }
    }

    for (const u of visited) {
      for (const edge of outgoing.get(u)) {
        if (visited.has(edge.to)) sub.addEdge(edge);
      }
    }

    return sub;
  }

  toMermaid() {
    const idMap = new Map();
    const usedIds = new Set();
    for (const node of this.nodes.values()) {
      const base = String(node.id).replace(/[^a-zA-Z0-9_]/g, '_') || 'node';
      let mid = base;
      let suffix = 2;
      while (usedIds.has(mid)) {
        mid = `${base}_${suffix++}`;
      }
      usedIds.add(mid);
      idMap.set(node.id, mid);
    }

    const lines = ['flowchart TD'];
    for (const node of this.nodes.values()) {
      const mid = idMap.get(node.id);
      const label = node.role ? `${node.id} (${node.role})` : node.id;
      lines.push(`  ${mid}["${escapeMermaidLabel(label)}"]`);
    }
    for (const edge of this.edges.values()) {
      lines.push(
        `  ${idMap.get(edge.from)} -->|"${escapeMermaidLabel(edge.relation)}"| ${idMap.get(edge.to)}`
      );
    }
    return lines.join('\n');
  }

  toDot() {
    const lines = ['digraph Topology {', '  rankdir=TB;'];
    for (const node of this.nodes.values()) {
      const label = node.role ? `${node.id}\n${node.role}` : node.id;
      lines.push(
        `  "${escapeDotLabel(node.id)}" [label="${escapeDotLabel(label)}", kind="${escapeDotLabel(node.kind)}"];`
      );
    }
    for (const edge of this.edges.values()) {
      lines.push(
        `  "${escapeDotLabel(edge.from)}" -> "${escapeDotLabel(edge.to)}" [label="${escapeDotLabel(edge.relation)}", weight=${edge.weight}];`
      );
    }
    lines.push('}');
    return lines.join('\n');
  }

  snapshot() {
    return {
      nodes: [...this.nodes.values()].map((n) => ({
        ...n,
        metadata: structuredClone(n.metadata),
      })),
      edges: [...this.edges.values()].map((e) => ({ ...e })),
    };
  }

  restore(snap) {
    if (!snap || typeof snap !== 'object' || !Array.isArray(snap.nodes) || !Array.isArray(snap.edges)) {
      throw new Error('TopologyEngine.restore requires a snapshot object with nodes and edges arrays.');
    }
    const next = new TopologyEngine();
    for (const node of snap.nodes) next.addNode(node);
    for (const edge of snap.edges) next.addEdge(edge);
    this.nodes = next.nodes;
    this.edges = next.edges;
    return this;
  }
}
