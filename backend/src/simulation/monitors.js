import { CB_STATE, erfc } from "./constants.js";

/**
 * Phi Accrual Gray-Failure Detector
 */
export class PhiAccrualMonitor {
  constructor(thresholdDegraded = 3.0, thresholdDead = 8.0) {
    this.intervals = [];
    this.thresholdDegraded = thresholdDegraded;
    this.thresholdDead = thresholdDead;
    this.lastPhi = 0.0;
    this.lastStatus = "WARMING_UP";
  }

  recordHeartbeat(intervalMs) {
    this.intervals.push(intervalMs);
    if (this.intervals.length > 32) {
      this.intervals.shift();
    }
  }

  evaluate(timeSinceLastMs) {
    if (this.intervals.length < 5) {
      this.lastStatus = "WARMING_UP";
      this.lastPhi = 0.0;
      return { status: this.lastStatus, phi: this.lastPhi };
    }

    const n = this.intervals.length;
    const mean = this.intervals.reduce((acc, v) => acc + v, 0) / n;
    const variance =
      this.intervals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1);
    const stdDev = Math.max(Math.sqrt(variance), 1.0);

    const z = (timeSinceLastMs - mean) / stdDev;
    const probLater = 0.5 * erfc(z / Math.SQRT2);
    const phi = -Math.log10(Math.max(probLater, 1e-12));
    const rounded = Math.round(phi * 100) / 100;

    let status = "HEALTHY";
    if (phi >= this.thresholdDead) {
      status = "DEAD";
    } else if (phi >= this.thresholdDegraded) {
      status = "DEGRADED";
    }

    this.lastPhi = rounded;
    this.lastStatus = status;
    return { status, phi: rounded };
  }

  toJSON() {
    return {
      status: this.lastStatus,
      phi: this.lastPhi,
      sampleCount: this.intervals.length,
      thresholdDegraded: this.thresholdDegraded,
      thresholdDead: this.thresholdDead,
    };
  }
}

/**
 * Adaptive Circuit Breaker for Parent Nodes
 */
export class CircuitBreaker {
  constructor(errorThreshold = 0.2, cooldownTicks = 3) {
    this.state = CB_STATE.CLOSED;
    this.errorThreshold = errorThreshold;
    this.cooldownTicks = cooldownTicks;
    this.openSince = 0;
  }

  update(errorRate, tick) {
    if (this.state === CB_STATE.CLOSED && errorRate > this.errorThreshold) {
      this.state = CB_STATE.OPEN;
      this.openSince = tick;
    } else if (
      this.state === CB_STATE.OPEN &&
      tick - this.openSince >= this.cooldownTicks
    ) {
      this.state = CB_STATE.HALF_OPEN;
    } else if (this.state === CB_STATE.HALF_OPEN) {
      this.state = errorRate <= this.errorThreshold ? CB_STATE.CLOSED : CB_STATE.OPEN;
      if (this.state === CB_STATE.OPEN) {
        this.openSince = tick;
      }
    }
    return this.state;
  }

  toJSON() {
    return {
      state: this.state,
      errorThreshold: this.errorThreshold,
      cooldownTicks: this.cooldownTicks,
      openSince: this.openSince,
    };
  }
}

/**
 * Structural Topology Audit:
 * - Degree centrality (isolates, leaves)
 * - Connected components (BFS)
 * - Tarjan's Articulation Points
 */
export function auditTopology(adj) {
  const isolates = [];
  const leaves = [];

  for (const [u, nbrs] of Object.entries(adj)) {
    if (nbrs.size === 0) isolates.push(u);
    if (nbrs.size === 1) leaves.push(u);
  }

  const seen = new Set();
  const components = [];
  for (const node of Object.keys(adj)) {
    if (seen.has(node)) continue;
    const comp = [];
    const q = [node];
    seen.add(node);
    while (q.length > 0) {
      const cur = q.shift();
      comp.push(cur);
      for (const nxt of adj[cur]) {
        if (!seen.has(nxt)) {
          seen.add(nxt);
          q.push(nxt);
        }
      }
    }
    components.push(comp.sort());
  }

  const disc = {};
  const low = {};
  const parent = {};
  const ap = new Set();
  let timer = 0;

  function dfs(u) {
    let children = 0;
    disc[u] = timer;
    low[u] = timer;
    timer += 1;

    for (const v of adj[u]) {
      if (disc[v] === undefined) {
        parent[v] = u;
        children += 1;
        dfs(v);
        low[u] = Math.min(low[u], low[v]);
        if (parent[u] === null && children > 1) {
          ap.add(u);
        }
        if (parent[u] !== null && low[v] >= disc[u]) {
          ap.add(u);
        }
      } else if (v !== parent[u]) {
        low[u] = Math.min(low[u], disc[v]);
      }
    }
  }

  for (const node of Object.keys(adj)) {
    if (disc[node] === undefined) {
      parent[node] = null;
      dfs(node);
    }
  }

  return {
    isolates: isolates.sort(),
    leaves: leaves.sort(),
    componentCount: components.length,
    components,
    articulationPoints: Array.from(ap).sort(),
  };
}

/**
 * Deterministic Ownership Claim Tie-Breaker (F06 / F10)
 * 1. Higher epoch (RFC 1982 wrap-safe 16-bit)
 * 2. Higher S(p) stability score
 * 3. Lowest nodeId (lexicographic/numeric deterministic final tie-break)
 */
export function claimBeats(a, b) {
  const ea = a.epoch & 0xffff;
  const eb = b.epoch & 0xffff;
  if (ea !== eb) {
    // Signed 16-bit difference
    const diff = ((ea - eb) << 16) >> 16;
    return diff > 0;
  }
  if (a.score !== b.score) {
    return a.score > b.score;
  }
  return String(a.nodeId) < String(b.nodeId);
}
