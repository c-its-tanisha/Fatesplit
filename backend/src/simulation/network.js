import {
  BEACON_INTERVAL_MS,
  CB_ERROR_THRESHOLD,
  CB_ERROR_WINDOW_MS,
  CB_RECOVERY_DELAY_MS,
  CB_STATE,
  CHILD_WATCHDOG_MS,
  DEFAULT_HB_INTERVAL_MS,
  DEPTH_COMPRESS_INTERVAL_MS,
  HB_JITTER_MS,
  HB_MISS_THRESHOLD,
  HYSTERESIS_CONSECUTIVE_BEACONS,
  HYSTERESIS_MARGIN,
  LOAD_SHED_RATIO,
  MAX_DEPTH,
  NODE_ROLE,
  NODE_STATE,
  PHI_DEAD_THRESHOLD,
  PHI_DEGRADED_THRESHOLD,
  PKT_TYPE,
  RSSI_MIN_DBM,
  SOURCE_MIN_RSSI_DBM,
  depthBonus,
  normalizeRssi,
} from "./constants.js";
import { auditTopology, CircuitBreaker, PhiAccrualMonitor } from "./monitors.js";

export class MeshNode {
  constructor({
    nodeId,
    role,
    uplinkParent = null,
    depth = 0,
    alive = true,
    txEnabled = true,
    epoch = 1,
    maxChildren = 4,
    x = null,
    y = null,
    label = null,
    hasRfidReader = false,
  }) {
    this.nodeId = nodeId;
    this.label = label ?? nodeId;
    this.role = role; // SOURCE, PARENT, CHILD_BIDIR, CHILD_RX
    this.uplinkParent = uplinkParent;
    this.depth = depth;
    this.alive = alive;
    this.txEnabled = role === NODE_ROLE.CHILD_RX ? false : txEnabled;
    this.epoch = epoch;
    this.maxChildren = maxChildren;
    this.hasRfidReader = hasRfidReader || role.startsWith("CHILD");
    this.x = x;
    this.y = y;

    // neighbor_id -> avg RSSI dBm
    this.rfRssi = {};
    // Set of neighbor_ids with simulated link-only outages
    this.brokenLinks = new Set();
    // NORMAL, DEGRADED, DEAD, BRIDGED, ISOLATED_LOCAL, ORPHANED, FENCED, REBOOTED
    this.state = NODE_STATE.NORMAL;
    this.errorRate = 0.0;
    this.customDelayPct = null;
    this._delayShedTier = 0;
    this.flapCount = 0;
    this.pdr = 1.0;

    this.cb = new CircuitBreaker(CB_ERROR_THRESHOLD, CB_ERROR_WINDOW_MS, CB_RECOVERY_DELAY_MS);
    this.phiMonitor = new PhiAccrualMonitor(PHI_DEGRADED_THRESHOLD, PHI_DEAD_THRESHOLD);
    // Pre-warm Phi monitor with nominal 2000ms heartbeats so evaluation works immediately
    for (let i = 0; i < 6; i++) {
      this.phiMonitor.recordHeartbeat(2000 + (i % 2 === 0 ? 25 : -25));
    }

    this.localBufferCount = 0;
    this.localBufferEvents = [];
    this.seqNum = 0;
    this.hbIntervalMs = DEFAULT_HB_INTERVAL_MS;
    this.hbJitterMs = HB_JITTER_MS;
    this.nextHbMs = DEFAULT_HB_INTERVAL_MS;
    this.lastHbRxMs = 0;
    this.hbMissCount = 0;
    this.watchdogRemainingMs = CHILD_WATCHDOG_MS;
    this.beaconSeq = 0;
    this.lastBeaconMs = 0;
    this.adoptionBeaconActive = false;
    this.hysteresisCandidateId = null;
    this.hysteresisStreak = 0;
    this.lastAction = "IDLE";
    // Rules 1 & 6 for RX-only leaves: Parent classifies as UNCONFIRMED; network records UNKNOWN until independent evidence
    this.parentClassification = role === NODE_ROLE.CHILD_RX ? "UNCONFIRMED" : "CONFIRMED";
    this.independentEvidence = role !== NODE_ROLE.CHILD_RX;
  }

  getEffectiveDelayPct() {
    if (!this.alive || this.state === NODE_STATE.DEAD || this.state === NODE_STATE.ORPHANED) {
      return 100;
    }
    if (this.customDelayPct !== null && this.customDelayPct !== undefined) {
      return Math.max(0, Math.min(100, Math.round(this.customDelayPct)));
    }
    const hopDelay = this.depth * 12;
    const bridgePenalty = this.state === NODE_STATE.BRIDGED ? 15 : 0;
    const retryDelay = Math.round(this.errorRate * 40);
    const phiJitter = Math.min(20, Math.round((this.phiMonitor.lastPhi / 8.0) * 20));
    return Math.max(0, Math.min(100, hopDelay + bridgePenalty + retryDelay + phiJitter));
  }

  toJSON(network) {
    const childCount = network ? network.directChildCount(this.nodeId) : 0;
    const loadRatio =
      this.role === NODE_ROLE.SOURCE || this.role === NODE_ROLE.PARENT
        ? childCount / Math.max(this.maxChildren, 1)
        : 0;

    const delayPct = this.getEffectiveDelayPct();

    return {
      nodeId: this.nodeId,
      label: this.label,
      role: this.role,
      uplinkParent: this.uplinkParent,
      depth: this.depth,
      alive: this.alive,
      txEnabled: this.txEnabled,
      epoch: this.epoch,
      maxChildren: this.maxChildren,
      activeChildrenCount: childCount,
      loadRatio: Math.round(loadRatio * 1000) / 1000,
      hasRfidReader: this.hasRfidReader,
      x: this.x,
      y: this.y,
      state: this.state,
      errorRate: this.errorRate,
      delayPct,
      customDelayPct: this.customDelayPct,
      flapCount: this.flapCount,
      pdr: this.pdr,
      cb: this.cb.toJSON(),
      phi: this.phiMonitor.toJSON(),
      localBufferCount: this.localBufferCount,
      hbIntervalMs: this.hbIntervalMs,
      lastAction: this.lastAction,
      adoptionBeaconActive: this.adoptionBeaconActive,
      parentClassification: this.parentClassification,
      independentEvidence: this.independentEvidence,
      timing: {
        hbIntervalMs: this.hbIntervalMs,
        hbJitterMs: this.hbJitterMs,
        hbMissCount: this.hbMissCount,
        hbMissThreshold: HB_MISS_THRESHOLD,
        beaconIntervalMs: BEACON_INTERVAL_MS,
        lastBeaconMs: this.lastBeaconMs,
        watchdogRemainingMs: this.watchdogRemainingMs,
        watchdogTimeoutMs: CHILD_WATCHDOG_MS,
        hysteresisCandidateId: this.hysteresisCandidateId,
        hysteresisStreak: this.hysteresisStreak,
        hysteresisRequired: HYSTERESIS_CONSECUTIVE_BEACONS,
      },
      rfRssi: { ...this.rfRssi },
      brokenLinks: Array.from(this.brokenLinks),
    };
  }
}

export class DepthAwareRFIDNetwork {
  constructor(name = "rf-mesh-v4") {
    this.name = name;
    this.nodes = new Map();
    this.tick = 0;
    this.nowMs = 0;
    this.beaconStopAtMs = null;
    this.packetSeq = 0;
    this.logs = [];
    this.packets = [];
    this.rfidEvents = [];
    this.schedules = [];
    this.deliveredTagCount = 0;
    this.stats = {
      hbSent: 0,
      hbDelivered: 0,
      hbDropped: 0,
      customSent: 0,
      customDelivered: 0,
      customDropped: 0,
    };
  }

  setHeartbeatInterval(nodeId, intervalMs) {
    const node = this.nodes.get(nodeId);
    if (!node) return null;
    node.hbIntervalMs = Math.max(100, Math.round(intervalMs));
    node.nextHbMs = this.nowMs + node.hbIntervalMs;
    return node;
  }

  scheduleCustomPacket(srcId, dstId, pktType, payload, intervalMs, startAtMs = null) {
    const firstTx =
      startAtMs === null ? this.nowMs + intervalMs : startAtMs;
    const sched = {
      srcId,
      dstId,
      pktType,
      payload,
      intervalMs: Math.max(50, Math.round(intervalMs)),
      nextSendMs: firstTx,
    };
    this.schedules.push(sched);
    return sched;
  }

  _traceRoute(srcId, dstId) {
    if (srcId === dstId) return [srcId];
    const srcNode = this.nodes.get(srcId);
    if (!srcNode) return null;
    if (srcNode.rfRssi[dstId] !== undefined && !srcNode.brokenLinks.has(dstId)) {
      return [srcId, dstId];
    }

    const srcChain = [srcId];
    let cur = srcNode.uplinkParent;
    while (cur && !srcChain.includes(cur)) {
      srcChain.push(cur);
      cur = this.nodes.get(cur)?.uplinkParent ?? null;
    }

    const dstChain = [dstId];
    cur = this.nodes.get(dstId)?.uplinkParent ?? null;
    while (cur && !dstChain.includes(cur)) {
      dstChain.push(cur);
      cur = this.nodes.get(cur)?.uplinkParent ?? null;
    }

    for (let i = 0; i < srcChain.length; i++) {
      const anc = srcChain[i];
      const j = dstChain.indexOf(anc);
      if (j !== -1) {
        return [...srcChain.slice(0, i + 1), ...dstChain.slice(0, j).reverse()];
      }
    }
    return null;
  }

  sendPacket(srcId, dstId, pktType, payload = "") {
    const isHb = pktType === "HB" || pktType === "BEACON_RX";
    if (isHb) this.stats.hbSent += 1;
    else this.stats.customSent += 1;

    const src = this.nodes.get(srcId);
    const dst = this.nodes.get(dstId);
    if (!src || !dst || !src.alive || !dst.alive || !src.txEnabled) {
      if (isHb) this.stats.hbDropped += 1;
      else this.stats.customDropped += 1;
      return false;
    }

    const path = this._traceRoute(srcId, dstId);
    if (!path) {
      if (isHb) this.stats.hbDropped += 1;
      else this.stats.customDropped += 1;
      return false;
    }

    for (let i = 0; i < path.length - 1; i++) {
      const u = path[i];
      const v = path[i + 1];
      const nu = this.nodes.get(u);
      if (!nu || !nu.txEnabled || !this.linkOk(u, v) || nu.cb.state === CB_STATE.OPEN) {
        if (isHb) this.stats.hbDropped += 1;
        else this.stats.customDropped += 1;
        return false;
      }
      if (Math.random() < nu.errorRate) {
        if (isHb) this.stats.hbDropped += 1;
        else this.stats.customDropped += 1;
        return false;
      }
    }

    if (isHb) {
      const delta = dst.lastHbRxMs ? Math.max(1, this.nowMs - dst.lastHbRxMs) : src.hbIntervalMs;
      dst.phiMonitor.recordHeartbeat(delta);
      dst.lastHbRxMs = this.nowMs;
      this.stats.hbDelivered += 1;
    } else {
      this.stats.customDelivered += 1;
    }

    const pkt = this._emitPacket(pktType, srcId, dstId, srcId);
    this._log(
      "PKT",
      srcId,
      `[PKT @${this.nowMs}ms] #${pkt.seqNum} ${pktType} ${path.join("->")} payload='${payload}'`,
      { path, payload }
    );
    return true;
  }

  stepClock(totalMs, dtMs = 100) {
    const endMs = this.nowMs + totalMs;
    while (this.nowMs < endMs) {
      this.nowMs += dtMs;

      for (const n of this.nodes.values()) {
        if (!n.alive || !n.txEnabled || !n.uplinkParent) continue;
        if (n.role === NODE_ROLE.PARENT && this.nowMs >= n.nextHbMs) {
          this.sendPacket(n.nodeId, n.uplinkParent, "HB", `d=${n.depth}`);
          const jitter = Math.floor(Math.random() * 101) - 50;
          n.nextHbMs = this.nowMs + Math.max(100, n.hbIntervalMs + jitter);
        }
      }

      for (const sched of this.schedules) {
        if (this.nowMs >= sched.nextSendMs) {
          this.sendPacket(sched.srcId, sched.dstId, sched.pktType, sched.payload);
          sched.nextSendMs = this.nowMs + sched.intervalMs;
        }
      }

      if (this.nowMs % 1000 === 0) {
        this.handleFailuresAndRecover(Math.floor(this.nowMs / 1000));
      }
    }
    return this.getSnapshot();
  }

  _log(type, nodeId, message, details = {}) {
    const entry = {
      id: `${this.tick}-${this.logs.length + 1}`,
      tick: this.tick,
      timestamp: new Date().toISOString(),
      type,
      nodeId,
      message,
      details,
    };
    this.logs.push(entry);
    if (this.logs.length > 300) {
      this.logs.shift();
    }
    return entry;
  }

  _emitPacket(pktType, srcId, dstId, origId = srcId, flags = []) {
    this.packetSeq += 1;
    const pkt = {
      id: `pkt-${this.packetSeq}`,
      tick: this.tick,
      seqNum: this.packetSeq,
      type: pktType,
      typeCode: PKT_TYPE[pktType] ?? 0,
      srcId,
      dstId,
      origId,
      flags,
    };
    this.packets.push(pkt);
    if (this.packets.length > 200) {
      this.packets.shift();
    }
    return pkt;
  }

  addNode(nodeOrConfig) {
    const node =
      nodeOrConfig instanceof MeshNode ? nodeOrConfig : new MeshNode(nodeOrConfig);
    this.nodes.set(node.nodeId, node);
    return node;
  }

  syncSubparentRoles() {
    for (const n of this.nodes.values()) {
      if (!n.alive || n.role === NODE_ROLE.SOURCE || n.role === NODE_ROLE.CHILD_RX) continue;
      const childCount = this.directChildCount(n.nodeId);
      if (childCount > 0 && n.role !== NODE_ROLE.PARENT) {
        n.role = NODE_ROLE.PARENT;
        this._log(
          "SYSTEM",
          n.nodeId,
          `[ROLE_UPDATE] ${n.nodeId} now has ${childCount} child(ren) -> promoted to Subparent.`
        );
      } else if (childCount === 0 && n.depth >= 2 && n.role === NODE_ROLE.PARENT) {
        n.role = NODE_ROLE.CHILD_BIDIR;
        this._log(
          "SYSTEM",
          n.nodeId,
          `[ROLE_UPDATE] ${n.nodeId} has 0 children -> updated to Leaf (CHILD_BIDIR).`
        );
      }
    }
  }

  addNodeAutoConnect({ nodeId, role = NODE_ROLE.CHILD_BIDIR, x = null, y = null, maxChildren = 4 }) {
    const node = this.addNode({
      nodeId,
      label: nodeId,
      role,
      uplinkParent: null,
      depth: 1,
      maxChildren,
      x,
      y,
    });

    const nx = typeof x === "number" ? x : 500;
    const ny = typeof y === "number" ? y : 320;

    // Rank alive nodes (depth < MAX_DEPTH) by proximity
    const nearby = Array.from(this.nodes.values())
      .filter(
        (other) =>
          other.nodeId !== nodeId &&
          other.alive &&
          other.depth < MAX_DEPTH &&
          other.role !== NODE_ROLE.CHILD_RX &&
          other.cb.state !== CB_STATE.OPEN
      )
      .map((other) => {
        const ox = typeof other.x === "number" ? other.x : 500;
        const oy = typeof other.y === "number" ? other.y : other.depth * 130 + 70;
        const dist = Math.hypot(nx - ox, ny - oy);
        return { other, dist };
      })
      .sort((a, b) => a.dist - b.dist);

    const bidir = role !== NODE_ROLE.CHILD_RX;
    const candidatesToLink = nearby.slice(0, 4);
    for (const { other, dist } of candidatesToLink) {
      // Map distance to realistic RSSI (-54 dBm very close .. -76 dBm far)
      const rssi = Math.round(Math.max(-78, Math.min(-54, -54 - dist * 0.05)));
      this.connectRf(other.nodeId, nodeId, rssi, bidir);
    }

    // Attach directly to the nearest node to the drop position (allows intentional overloading demos)
    const target = candidatesToLink[0]?.other ?? null;
    if (target) {
      if (target.role === NODE_ROLE.CHILD_BIDIR) {
        target.role = NODE_ROLE.PARENT;
      }
      node.uplinkParent = target.nodeId;
      node.depth = target.depth + 1;
      node.state = NODE_STATE.NORMAL;

      const load = this.activeChildLoad(target.nodeId);
      if (load >= LOAD_SHED_RATIO) {
        this._emitPacket("PKT_LOAD_SHED_ALERT", target.nodeId, "BROADCAST", target.nodeId, [
          "FLAG_LOAD_SHEDDING",
        ]);
        this._log(
          "CB_OPEN",
          target.nodeId,
          `[LOAD_SHED_ALERT] ${target.nodeId} overloaded at ${Math.round(load * 100)}% (>=85% gate).`,
          { loadRatio: load }
        );
      }
    } else {
      node.state = NODE_STATE.ORPHANED;
    }

    this._recomputeDepths();
    this.syncSubparentRoles();
    this._log(
      "SYSTEM",
      nodeId,
      `[NODE_ADDED] ${nodeId} (${node.role}) joined under ${node.uplinkParent ?? "NONE"} (d=${node.depth}).`
    );
    return node;
  }

  removeNode(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node || node.role === NODE_ROLE.SOURCE) return false;
    this.nodes.delete(nodeId);
    for (const other of this.nodes.values()) {
      delete other.rfRssi[nodeId];
      other.brokenLinks.delete(nodeId);
      if (other.uplinkParent === nodeId) {
        other.uplinkParent = null;
      }
    }
    this._log("NODE_REMOVED", nodeId, `[NODE_REMOVED] ${nodeId} removed from topology.`);
    return true;
  }

  connectRf(a, b, rssiDbm = -65.0, bidirectional = true) {
    const na = this.nodes.get(a);
    const nb = this.nodes.get(b);
    if (!na || !nb) {
      throw new Error(`Cannot connect unknown nodes: ${a}, ${b}`);
    }
    na.rfRssi[b] = rssiDbm;
    if (bidirectional) {
      nb.rfRssi[a] = rssiDbm;
    }
  }

  breakLink(a, b, bidirectional = true) {
    const na = this.nodes.get(a);
    const nb = this.nodes.get(b);
    if (na) na.brokenLinks.add(b);
    if (bidirectional && nb) nb.brokenLinks.add(a);
    this._log("LINK_BROKEN", a, `[FAULT] Link ${a} <-> ${b} broken.`, {
      a,
      b,
      bidirectional,
    });
  }

  healLink(a, b, bidirectional = true) {
    const na = this.nodes.get(a);
    const nb = this.nodes.get(b);
    if (na) na.brokenLinks.delete(b);
    if (bidirectional && nb) nb.brokenLinks.delete(a);
    this._log("LINK_HEALED", a, `[HEAL] Link ${a} <-> ${b} restored.`, {
      a,
      b,
      bidirectional,
    });
  }

  setNodeAlive(nodeId, alive, mode = "CRASH") {
    const n = this.nodes.get(nodeId);
    if (!n) return null;
    n.alive = alive;
    if (!alive) {
      n.state = NODE_STATE.DEAD;
      this._log("NODE_DEAD", nodeId, `[FAULT] ${nodeId} went DEAD (${mode}).`, { mode });
    } else {
      n.epoch += 1;
      n.state = mode === "REBOOT" ? NODE_STATE.REBOOTED : NODE_STATE.NORMAL;
      n.errorRate = 0.0;
      n.cb = new CircuitBreaker();
      this._log(
        "NODE_RECOVERED",
        nodeId,
        `[RECOVER] ${nodeId} came online (state=${n.state}, epoch=${n.epoch}).`,
        { state: n.state, epoch: n.epoch }
      );
    }
    return n;
  }

  linkOk(a, b) {
    const na = this.nodes.get(a);
    const nb = this.nodes.get(b);
    if (!na || !nb || !na.alive || !nb.alive) return false;
    if (na.rfRssi[b] === undefined || na.brokenLinks.has(b)) return false;
    return na.rfRssi[b] > RSSI_MIN_DBM;
  }

  directChildCount(parentId) {
    let count = 0;
    for (const n of this.nodes.values()) {
      if (n.alive && n.uplinkParent === parentId) {
        count += 1;
      }
    }
    return count;
  }

  activeChildLoad(parentId) {
    const p = this.nodes.get(parentId);
    if (!p) return 1.0;
    return this.directChildCount(parentId) / Math.max(p.maxChildren, 1);
  }

  ancestors(nodeId) {
    const anc = new Set();
    let cur = this.nodes.get(nodeId)?.uplinkParent ?? null;
    while (cur && !anc.has(cur)) {
      anc.add(cur);
      cur = this.nodes.get(cur)?.uplinkParent ?? null;
    }
    return anc;
  }

  scoreCandidateParent(childId, candId, preferShallow = false) {
    const child = this.nodes.get(childId);
    const cand = this.nodes.get(candId);
    if (!child || !cand || !cand.alive) return null;
    if (cand.role !== NODE_ROLE.SOURCE && cand.role !== NODE_ROLE.PARENT) return null;
    if (cand.cb.state === CB_STATE.OPEN || cand.state === NODE_STATE.DEAD) return null;
    if (cand.phiMonitor.lastStatus === "DEAD") return null;
    if (cand.getEffectiveDelayPct() >= 70) return null;
    if (cand.depth >= MAX_DEPTH) return null;
    if (this.ancestors(candId).has(childId)) return null; // Loop prevention
    // Prevent leaf children from flooding Source directly
    if (cand.role === NODE_ROLE.SOURCE && child.role.startsWith("CHILD")) return null;

    if (!this.linkOk(candId, childId)) return null;
    if (child.role !== NODE_ROLE.CHILD_RX && !this.linkOk(childId, candId)) {
      return null;
    }
    // Require stronger RSSI margin before jumping straight onto Source
    if (cand.role === NODE_ROLE.SOURCE && cand.rfRssi[childId] < SOURCE_MIN_RSSI_DBM) {
      return null;
    }

    const loadRatio = this.activeChildLoad(candId);
    if (loadRatio >= LOAD_SHED_RATIO) return null;

    // Derive effective PDR from current errorRate
    const effectivePdr = Math.max(0.0, Math.min(1.0, 1.0 - cand.errorRate));
    cand.pdr = effectivePdr;

    const rssi = cand.rfRssi[childId];
    const linkQ = 0.6 * normalizeRssi(rssi) + 0.4 * (effectivePdr * 100.0);
    const dBonus = depthBonus(cand.depth);
    const loadHead = (1.0 - loadRatio) * 100.0;
    const stability = Math.max(0.0, 100.0 - cand.flapCount * 20.0);
    const delayPenalty = cand.getEffectiveDelayPct() * 0.25;

    const depthWeight = preferShallow ? 0.35 : 0.25;
    const linkWeight = preferShallow ? 0.35 : 0.40;
    const loadWeight = preferShallow ? 0.15 : 0.20;
    const stabWeight = 0.15;

    const rawScore =
      linkWeight * linkQ +
      depthWeight * dBonus +
      loadWeight * loadHead +
      stabWeight * stability -
      delayPenalty;
    const score = Math.max(0.0, rawScore);
    return Math.round(score * 10) / 10;
  }

  getCandidateScores(nodeId) {
    const results = [];
    for (const [nid, n] of this.nodes.entries()) {
      if (nid === nodeId) continue;
      if (n.role !== NODE_ROLE.SOURCE && n.role !== NODE_ROLE.PARENT) continue;
      const score = this.scoreCandidateParent(nodeId, nid);
      results.push({
        candidateId: nid,
        depth: n.depth,
        score,
        eligible: score !== null,
        rssi: n.rfRssi[nodeId] ?? null,
        loadRatio: Math.round(this.activeChildLoad(nid) * 1000) / 1000,
        cbState: n.cb.state,
      });
    }
    results.sort((a, b) => {
      if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
      if (a.depth !== b.depth) return a.depth - b.depth;
      return (b.score ?? -1) - (a.score ?? -1);
    });
    return results;
  }

  pickBestParent(nodeId, exclude = new Set(), preferShallow = false) {
    const candidates = [];
    for (const [nid, n] of this.nodes.entries()) {
      if (nid === nodeId || exclude.has(nid)) continue;
      if (n.role !== NODE_ROLE.SOURCE && n.role !== NODE_ROLE.PARENT) continue;
      const sc = this.scoreCandidateParent(nodeId, nid, preferShallow);
      if (sc !== null) {
        // Sort by HIGHEST S(p) first; break ties by shallower depth, then nodeId
        candidates.push({ depth: n.depth, sc, nid });
      }
    }
    if (candidates.length === 0) return { bestId: null, score: 0.0 };
    candidates.sort((a, b) => {
      if (a.sc !== b.sc) return b.sc - a.sc;
      if (a.depth !== b.depth) return a.depth - b.depth;
      return a.nid.localeCompare(b.nid);
    });
    return { bestId: candidates[0].nid, score: candidates[0].sc };
  }

  stepCircuitBreakers(tick) {
    for (const n of this.nodes.values()) {
      if (n.role === NODE_ROLE.PARENT && n.alive) {
        n.pdr = Math.max(0.0, Math.min(1.0, 1.0 - n.errorRate));
        if (n.errorRate >= 1.0) {
          n.alive = false;
          n.state = NODE_STATE.DEAD;
          n.uplinkParent = null;
          n.cb.state = CB_STATE.OPEN;
          this._log(
            "NODE_DEAD",
            n.nodeId,
            `[DISCONNECTED] ${n.nodeId} reached 100% error rate -> disconnected from mesh.`
          );
          continue;
        }
        const prev = n.cb.state;
        const st = n.cb.update(n.errorRate, this.nowMs);
        if (st === CB_STATE.OPEN && prev !== CB_STATE.OPEN) {
          n.state = NODE_STATE.DEGRADED;
          n.lastAction = "CB OPEN (30s cooldown)";
          this._emitPacket("PKT_LOAD_SHED_ALERT", n.nodeId, "BROADCAST", n.nodeId, [
            "FLAG_DEGRADED",
          ]);
          this._log(
            "CB_OPEN",
            n.nodeId,
            `[CB_OPEN] ${n.nodeId} error_rate=${Math.round(n.errorRate * 100)}% (>20%/10s) -> PDR=${Math.round(n.pdr * 100)}%, 30s recovery cooldown.`,
            { errorRate: n.errorRate, pdr: n.pdr }
          );
        } else if (st === CB_STATE.HALF_OPEN && prev === CB_STATE.OPEN) {
          n.lastAction = "CB HALF-OPEN probe";
          this._log(
            "CB_HALF_OPEN",
            n.nodeId,
            `[CB_HALF_OPEN] ${n.nodeId} 30s cooldown elapsed -> probing recovery (error_rate=${Math.round(n.errorRate * 100)}%).`
          );
        } else if (st === CB_STATE.CLOSED && (prev === CB_STATE.OPEN || prev === CB_STATE.HALF_OPEN)) {
          n.state = NODE_STATE.NORMAL;
          n.lastAction = "CB CLOSED";
          this._log(
            "CB_CLOSED",
            n.nodeId,
            `[CB_CLOSED] ${n.nodeId} recovered (error_rate=${Math.round(n.errorRate * 100)}%).`
          );
        }
      }
    }
  }

  _updatePhiMonitors() {
    for (const n of this.nodes.values()) {
      if (n.role === NODE_ROLE.SOURCE) continue;
      if (!n.alive) {
        n.phiMonitor.evaluate(18000);
        continue;
      }
      const effDelay = n.getEffectiveDelayPct();
      if (effDelay >= 70) {
        n.phiMonitor.evaluate(5000);
      } else if (effDelay > 30 || n.errorRate > 0.25) {
        n.phiMonitor.evaluate(2095);
      } else {
        n.phiMonitor.recordHeartbeat(2000 + ((this.tick % 3) - 1) * 40);
        n.phiMonitor.evaluate(2020);
      }
    }
  }

  _recomputeDepths() {
    const src = this.nodes.get("SRC");
    if (src) src.depth = 0;

    // Iterative relaxation up to MAX_DEPTH + 2 to keep depths consistent after parent promotions
    for (let pass = 0; pass < 6; pass++) {
      for (const n of this.nodes.values()) {
        if (n.role === NODE_ROLE.SOURCE || !n.uplinkParent) continue;
        const p = this.nodes.get(n.uplinkParent);
        if (p) {
          n.depth = p.depth + 1;
        }
      }
    }
  }

  _applyDelayRerouting() {
    for (const p of this.nodes.values()) {
      if (p.role !== NODE_ROLE.PARENT || !p.alive) continue;
      const delay = p.getEffectiveDelayPct();
      if (delay <= 30) {
        p._delayShedTier = 0;
        continue;
      }

      const dependents = Array.from(this.nodes.values())
        .filter((n) => n.alive && n.uplinkParent === p.nodeId)
        .sort((a, b) => a.nodeId.localeCompare(b.nodeId));

      if (dependents.length === 0) continue;

      if (delay > 30 && delay < 70) {
        if (p._delayShedTier >= 50) continue;
        const rerouteCount = Math.ceil(dependents.length * 0.5);
        let moved = 0;
        for (const dep of dependents) {
          if (moved >= rerouteCount) break;
          const preferShallow = dep.role === NODE_ROLE.PARENT;
          const { bestId, score } = this.pickBestParent(
            dep.nodeId,
            new Set([p.nodeId]),
            preferShallow
          );
          if (bestId) {
            dep.uplinkParent = bestId;
            dep.depth = this.nodes.get(bestId).depth + 1;
            dep.state = NODE_STATE.NORMAL;
            dep.flapCount += 1;
            moved += 1;
            this._emitPacket("PKT_REPARENT_REQ", dep.nodeId, bestId);
            this._log(
              "CHILD_REPARENT",
              dep.nodeId,
              `[DELAY_REROUTE_50] ${p.nodeId} delay=${delay}% (>30%) -> rerouted ${dep.nodeId} to ${bestId} (d=${dep.depth}, S=${score}).`,
              { delayedParent: p.nodeId, delayPct: delay, newParent: bestId, score }
            );
          }
        }
        p._delayShedTier = 50;
      } else if (delay >= 70) {
        let moved = 0;
        for (const dep of dependents) {
          const preferShallow = dep.role === NODE_ROLE.PARENT;
          const { bestId, score } = this.pickBestParent(
            dep.nodeId,
            new Set([p.nodeId]),
            preferShallow
          );
          if (bestId) {
            dep.uplinkParent = bestId;
            dep.depth = this.nodes.get(bestId).depth + 1;
            dep.state = NODE_STATE.NORMAL;
            dep.flapCount += 1;
            moved += 1;
            this._emitPacket("PKT_REPARENT_REQ", dep.nodeId, bestId);
            this._log(
              preferShallow ? "SHORTCUT_PROMOTE" : "CHILD_REPARENT",
              dep.nodeId,
              `[DELAY_REROUTE_100] ${p.nodeId} delay=${delay}% (>=70%) -> rerouted ${dep.nodeId} to ${bestId} (d=${dep.depth}, S=${score}).`,
              { delayedParent: p.nodeId, delayPct: delay, newParent: bestId, score }
            );
          }
        }
        p._delayShedTier = 100;
      }
    }
  }

  handleFailuresAndRecover(tick = null) {
    if (tick === null) {
      this.tick += 1;
      tick = this.tick;
    } else {
      this.tick = tick;
    }

    this._updatePhiMonitors();
    this.stepCircuitBreakers(tick);
    this._applyDelayRerouting();

    // 1. Parent-tier handling (sorted shallowest first)
    const parents = Array.from(this.nodes.values())
      .filter((n) => n.role === NODE_ROLE.PARENT && n.alive)
      .sort((a, b) => a.depth - b.depth);

    for (const p of parents) {
      if (p.state === NODE_STATE.REBOOTED) {
        this._emitPacket("PKT_FENCE_DEMOTE", "SRC", p.nodeId, "SRC");
        this._log(
          "FENCE",
          p.nodeId,
          `[FENCE] ${p.nodeId} rebooted -> BOOT_SYNC checked epoch (${p.epoch}); rejoins cleanly without stealing adopted children.`
        );
        p.state = NODE_STATE.NORMAL;
        continue;
      }

      if (!p.uplinkParent) continue;
      const up = this.nodes.get(p.uplinkParent);

      // Case A: Uplink node is DEAD, Phi DEAD, or Circuit Breaker OPEN -> reroute via S(p)
      if (
        !up ||
        !up.alive ||
        up.state === NODE_STATE.DEAD ||
        up.phiMonitor.lastStatus === "DEAD" ||
        up.cb.state === CB_STATE.OPEN
      ) {
        const oldUp = p.uplinkParent;
        const oldDepth = p.depth;
        const reason = up && up.cb.state === CB_STATE.OPEN ? "CB_OPEN" : "DEAD";
        const { bestId, score } = this.pickBestParent(
          p.nodeId,
          new Set([oldUp]),
          true
        );
        if (bestId) {
          p.uplinkParent = bestId;
          p.depth = this.nodes.get(bestId).depth + 1;
          p.state = NODE_STATE.NORMAL;
          p.flapCount += 1;
          this._emitPacket("PKT_REPARENT_REQ", p.nodeId, bestId);
          this._emitPacket("PKT_REPARENT_ACK", bestId, p.nodeId);
          this._log(
            "SHORTCUT_PROMOTE",
            p.nodeId,
            `[PARENT_REROUTE:${reason}] ${p.nodeId} (subtree intact!) moved ${oldUp} (d=${oldDepth}) -> ${bestId} (d=${p.depth}, S=${score}).`,
            { oldParent: oldUp, newParent: bestId, newDepth: p.depth, score, reason }
          );
        } else {
          p.state = NODE_STATE.ISOLATED_LOCAL;
          p.localBufferCount += 1;
          this._log(
            "ISOLATED_LOCAL",
            p.nodeId,
            `[ISOLATED_LOCAL] ${p.nodeId} lost uplink ${oldUp}; no peer uplink -> keeping children alive & buffering locally.`
          );
        }
      } else if (
        !this.linkOk(p.uplinkParent, p.nodeId) ||
        !this.linkOk(p.nodeId, p.uplinkParent)
      ) {
        // Case B: Uplink node ALIVE, ONLY uplink<->Parent link broke -> Transparent Uplink Bridge
        if (p.state !== NODE_STATE.BRIDGED) {
          const { bestId, score } = this.pickBestParent(
            p.nodeId,
            new Set([p.uplinkParent]),
            true
          );
          if (bestId) {
            const oldUp = p.uplinkParent;
            p.uplinkParent = bestId;
            p.depth = this.nodes.get(bestId).depth + 1;
            p.state = NODE_STATE.BRIDGED;
            p.flapCount += 1;
            this._emitPacket("PKT_UPLINK_BRIDGE_REQ", p.nodeId, bestId, p.nodeId, [
              "FLAG_UPLINK_BRIDGED",
            ]);
            this._emitPacket("PKT_UPLINK_BRIDGE_ACK", bestId, p.nodeId);
            this._log(
              "UPLINK_BRIDGE",
              p.nodeId,
              `[UPLINK_BRIDGE] Link ${oldUp}<->${p.nodeId} broken, ${p.nodeId} ALIVE -> bridged uplink via ${bestId} (d=${p.depth}, S=${score}). Children 100% untouched!`,
              { oldParent: oldUp, bridgeParent: bestId, newDepth: p.depth, score }
            );
          } else {
            p.state = NODE_STATE.ISOLATED_LOCAL;
            p.localBufferCount += 1;
            this._log(
              "ISOLATED_LOCAL",
              p.nodeId,
              `[ISOLATED_LOCAL] ${p.nodeId} detached from ${p.uplinkParent}; children stay alive with FLAG_ISOLATED_LOCAL + local Flash buffer.`
            );
          }
        }
      }
    }

    // Update adoptionBeaconActive (Rule 3: transmit Adoption Beacons when parent failed; stop 3s after child adopted)
    const anyDeadParent = Array.from(this.nodes.values()).some(
      (n) =>
        n.role === NODE_ROLE.PARENT &&
        (!n.alive || n.state === NODE_STATE.DEAD || n.cb.state === CB_STATE.OPEN || n.phiMonitor.lastStatus === "DEAD")
    );
    const hasUnadoptedOrphan = Array.from(this.nodes.values()).some(
      (n) =>
        n.alive &&
        n.role.startsWith("CHILD") &&
        (n.state === NODE_STATE.ORPHAN_RECOVERY || n.state === NODE_STATE.ORPHANED || !n.uplinkParent)
    );
    let beaconsOn = false;
    if (anyDeadParent) {
      if (hasUnadoptedOrphan) {
        this.beaconStopAtMs = null;
        beaconsOn = true;
      } else {
        if (this.beaconStopAtMs === null) {
          this.beaconStopAtMs = this.nowMs + 3000;
        }
        beaconsOn = this.nowMs < this.beaconStopAtMs;
      }
    } else {
      this.beaconStopAtMs = null;
      beaconsOn = false;
    }
    for (const n of this.nodes.values()) {
      if (n.role === NODE_ROLE.SOURCE || n.role === NODE_ROLE.PARENT) {
        const ready =
          n.alive &&
          n.cb.state !== CB_STATE.OPEN &&
          n.state !== NODE_STATE.DEAD &&
          n.depth < MAX_DEPTH &&
          this.activeChildLoad(n.nodeId) < LOAD_SHED_RATIO;
        n.adoptionBeaconActive = beaconsOn && ready;
        if (n.adoptionBeaconActive) {
          n.lastAction = "ADOPT BEACON (1s)";
        } else if (n.lastAction === "ADOPT BEACON (1s)") {
          n.lastAction = "IDLE";
        }
      } else {
        n.adoptionBeaconActive = false;
      }
    }

    // 2. Child-tier handling: RX-only follows Rules 1-6; Bidir uses REPARENT_REQ S(p)
    for (const c of this.nodes.values()) {
      if (!c.role.startsWith("CHILD") || !c.alive) continue;
      const cur = c.uplinkParent ? this.nodes.get(c.uplinkParent) : null;
      const currentOk =
        cur &&
        cur.alive &&
        cur.state !== NODE_STATE.DEAD &&
        cur.cb.state !== CB_STATE.OPEN &&
        cur.phiMonitor.lastStatus !== "DEAD" &&
        this.linkOk(cur.nodeId, c.nodeId) &&
        (c.role === NODE_ROLE.CHILD_RX || this.linkOk(c.nodeId, cur.nodeId));

      if (c.role === NODE_ROLE.CHILD_RX) {
        // Rule 1: Parent classifies RX-only leaf as UNCONFIRMED when no reception evidence
        c.parentClassification = c.independentEvidence ? "CONFIRMED" : "UNCONFIRMED";
        if (currentOk) {
          // Rule 6: Network records UNKNOWN until independent evidence of operation
          c.state = c.independentEvidence ? NODE_STATE.NORMAL : NODE_STATE.UNKNOWN;
          continue;
        }

        // Rule 2: Child C independently enters ORPHAN_RECOVERY when valid Parent beacons stop
        c.state = NODE_STATE.ORPHAN_RECOVERY;
        c.lastAction = "ORPHAN_RECOVERY (listening)";

        // Rule 3 & 4: Listen for authorized backup Parent Adoption Beacon; accept passively without ACK
        const { bestId, score } = this.pickBestParent(c.nodeId, new Set(), false);
        const bestParent = bestId ? this.nodes.get(bestId) : null;
        if (bestId && bestParent && (bestParent.adoptionBeaconActive || bestParent.alive)) {
          const oldP = c.uplinkParent;
          c.uplinkParent = bestId;
          c.depth = bestParent.depth + 1;
          c.flapCount += 1;
          // Rule 6: No ACK transmitted -> network records UNKNOWN until independent evidence
          c.independentEvidence = false;
          c.parentClassification = "UNCONFIRMED";
          c.state = NODE_STATE.UNKNOWN;
          c.lastAction = `PASSIVE JOIN -> ${bestId}`;
          this._emitPacket("PKT_ADOPTION_BEACON", bestId, c.nodeId, bestId);
          this._log(
            "CHILD_REPARENT",
            c.nodeId,
            `[RX_PASSIVE_ADOPT] ${c.nodeId} entered ORPHAN_RECOVERY -> passively accepted ${bestId} (d=${c.depth}, S=${score}) without ACK; status=UNKNOWN (Parent: UNCONFIRMED).`,
            { oldParent: oldP, newParent: bestId, newDepth: c.depth, score }
          );
        } else {
          // Rule 5: No valid beacon arrived -> stay in ORPHAN_RECOVERY and keep listening/retrying
          c.uplinkParent = null;
          c.state = NODE_STATE.ORPHAN_RECOVERY;
          c.lastAction = "ORPHAN_RECOVERY (retrying)";
          this._log(
            "ORPHANED",
            c.nodeId,
            `[ORPHAN_RECOVERY] ${c.nodeId} received NO valid Adoption Beacon -> continuing to listen & retry.`
          );
        }
        continue;
      }

      if (currentOk) {
        continue;
      }

      const { bestId, score } = this.pickBestParent(c.nodeId, new Set(), false);
      if (bestId) {
        const oldP = c.uplinkParent;
        c.uplinkParent = bestId;
        c.depth = this.nodes.get(bestId).depth + 1;
        c.state = NODE_STATE.NORMAL;
        c.flapCount += 1;
        this._emitPacket("PKT_REPARENT_REQ", c.nodeId, bestId);
        this._log(
          "CHILD_REPARENT",
          c.nodeId,
          `[CHILD_REPARENT] ${c.nodeId} moved ${oldP} -> ${bestId} (d=${c.depth}, S=${score}) via REPARENT_REQ S(p).`,
          { oldParent: oldP, newParent: bestId, newDepth: c.depth, score, mode: "REPARENT_REQ S(p)" }
        );
      } else {
        c.state = NODE_STATE.ORPHANED;
        this._log(
          "ORPHANED",
          c.nodeId,
          `[ORPHANED] ${c.nodeId} has NO viable in-range parent under 85% load.`
        );
      }
    }

    this._recomputeDepths();
    this.syncSubparentRoles();

    // Re-evaluate post-adoption 3-second beacon cutoff after children are adopted
    const stillUnadopted = Array.from(this.nodes.values()).some(
      (n) =>
        n.alive &&
        n.role.startsWith("CHILD") &&
        (n.state === NODE_STATE.ORPHAN_RECOVERY || n.state === NODE_STATE.ORPHANED || !n.uplinkParent)
    );
    if (anyDeadParent && !stillUnadopted && this.beaconStopAtMs === null) {
      this.beaconStopAtMs = this.nowMs + 3000;
    }
    const keepBeacons =
      anyDeadParent &&
      (stillUnadopted || (this.beaconStopAtMs !== null && this.nowMs < this.beaconStopAtMs));
    for (const n of this.nodes.values()) {
      if (n.role === NODE_ROLE.SOURCE || n.role === NODE_ROLE.PARENT) {
        const ready =
          n.alive &&
          n.cb.state !== CB_STATE.OPEN &&
          n.state !== NODE_STATE.DEAD &&
          n.depth < MAX_DEPTH &&
          this.activeChildLoad(n.nodeId) < LOAD_SHED_RATIO;
        n.adoptionBeaconActive = keepBeacons && ready;
        if (n.adoptionBeaconActive) {
          n.lastAction = "ADOPT BEACON (1s)";
        } else if (n.lastAction === "ADOPT BEACON (1s)") {
          n.lastAction = "IDLE";
        }
      } else {
        n.adoptionBeaconActive = false;
      }
    }
  }

  compressDepth() {
    let changes = 0;
    for (const n of this.nodes.values()) {
      if (n.role !== NODE_ROLE.PARENT || !n.alive || !n.uplinkParent) continue;
      const { bestId, score } = this.pickBestParent(n.nodeId, new Set(), true);
      if (!bestId || bestId === n.uplinkParent) continue;
      const bestNode = this.nodes.get(bestId);
      if (bestNode.depth + 1 < n.depth) {
        const curSc = this.scoreCandidateParent(n.nodeId, n.uplinkParent, true) ?? 0.0;
        if (score >= curSc + HYSTERESIS_MARGIN || bestNode.depth === 0) {
          const oldUp = n.uplinkParent;
          const oldD = n.depth;
          n.uplinkParent = bestId;
          n.depth = bestNode.depth + 1;
          n.state = NODE_STATE.NORMAL;
          changes += 1;
          this._emitPacket("PKT_TOPOLOGY_UPDATE", bestId, n.nodeId);
          this._log(
            "DEPTH_COMPRESS",
            n.nodeId,
            `[DEPTH_COMPRESS] ${n.nodeId} compressed ${oldUp}(d=${oldD}) -> ${bestId}(d=${n.depth}, S=${score}).`,
            { oldParent: oldUp, oldDepth: oldD, newParent: bestId, newDepth: n.depth, score }
          );
        }
      }
    }
    this._recomputeDepths();
    return changes;
  }

  simulateRfidTraffic() {
    const ops = new Set(this.operationalChildren().operationalIds);
    const children = Array.from(this.nodes.values()).filter(
      (n) => n.alive && n.role.startsWith("CHILD")
    );
    if (children.length === 0) return;

    // Sample up to 2 tag reads per tick
    for (let i = 0; i < Math.min(2, children.length); i++) {
      const idx = (this.tick + i) % children.length;
      const node = children[idx];
      node.seqNum += 1;
      const tagUid = `E2:80:11:${(10 + idx).toString(16).toUpperCase()}:${(
        this.tick % 99
      )
        .toString()
        .padStart(2, "0")}`;
      const parent = node.uplinkParent ? this.nodes.get(node.uplinkParent) : null;

      if (ops.has(node.nodeId)) {
        this.deliveredTagCount += 1;
        this._emitPacket("PKT_DATA_RFID", node.nodeId, "SRC", node.nodeId);
        this.rfidEvents.push({
          tick: this.tick,
          nodeId: node.nodeId,
          tagUid,
          status: "DELIVERED_TO_SRC",
          pathDepth: node.depth,
        });
      } else if (parent && parent.alive && parent.state === NODE_STATE.ISOLATED_LOCAL) {
        parent.localBufferCount += 1;
        parent.localBufferEvents.push({ tagUid, origId: node.nodeId, tick: this.tick });
        this.rfidEvents.push({
          tick: this.tick,
          nodeId: node.nodeId,
          tagUid,
          status: "BUFFERED_LOCAL_NVM",
          bufferedAt: parent.nodeId,
        });
      }
    }
    if (this.rfidEvents.length > 100) {
      this.rfidEvents.splice(0, this.rfidEvents.length - 100);
    }
  }

  stepTick({ runCompress = false, generateTraffic = true } = {}) {
    this.nowMs += 1000; // 1 tick = 1 second of simulation time

    const hasDeadParent = Array.from(this.nodes.values()).some(
      (n) =>
        n.role === NODE_ROLE.PARENT &&
        (!n.alive || n.state === NODE_STATE.DEAD || n.cb.state === CB_STATE.OPEN || n.phiMonitor.lastStatus === "DEAD")
    );
    const hasUnadoptedOrphan = Array.from(this.nodes.values()).some(
      (n) =>
        n.alive &&
        n.role.startsWith("CHILD") &&
        (n.state === NODE_STATE.ORPHAN_RECOVERY || n.state === NODE_STATE.ORPHANED || !n.uplinkParent)
    );
    let beaconsOn = false;
    if (hasDeadParent) {
      if (hasUnadoptedOrphan) {
        this.beaconStopAtMs = null;
        beaconsOn = true;
      } else {
        if (this.beaconStopAtMs === null) {
          this.beaconStopAtMs = this.nowMs + 3000;
        }
        beaconsOn = this.nowMs < this.beaconStopAtMs;
      }
    } else {
      this.beaconStopAtMs = null;
      beaconsOn = false;
    }

    // 1. Trigger 1s Adoption Beacons ONLY when a parent died & neighbor parent is ready (stops 3s after adoption)
    for (const n of this.nodes.values()) {
      if (!n.alive) {
        n.adoptionBeaconActive = false;
        continue;
      }
      if (n.role === NODE_ROLE.SOURCE || n.role === NODE_ROLE.PARENT) {
        const readyToAccept =
          n.cb.state !== CB_STATE.OPEN &&
          n.state !== NODE_STATE.DEAD &&
          n.depth < MAX_DEPTH &&
          this.activeChildLoad(n.nodeId) < LOAD_SHED_RATIO;

        if (beaconsOn && readyToAccept) {
          n.adoptionBeaconActive = true;
          n.beaconSeq += 1;
          n.lastBeaconMs = this.nowMs;
          n.lastAction = "ADOPT BEACON (1s)";
          this._emitPacket("PKT_ADOPTION_BEACON", n.nodeId, "BROADCAST", n.nodeId);
        } else {
          n.adoptionBeaconActive = false;
          if (n.lastAction === "ADOPT BEACON (1s)" || n.lastAction === "BEACON (1s)") {
            n.lastAction = "IDLE";
          }
        }
      }

      if (n.role === NODE_ROLE.PARENT && n.uplinkParent && this.nowMs >= n.nextHbMs) {
        const ok = this.sendPacket(n.nodeId, n.uplinkParent, "HB", `d=${n.depth}`);
        const jitter = Math.floor(Math.random() * (HB_JITTER_MS * 2 + 1)) - HB_JITTER_MS;
        n.nextHbMs = this.nowMs + Math.max(250, n.hbIntervalMs + jitter);
        if (ok) {
          n.hbMissCount = 0;
          n.lastAction = "HB (2s±150ms)";
        } else {
          n.hbMissCount += 1;
          n.lastAction = `HB MISS (${n.hbMissCount}/${HB_MISS_THRESHOLD})`;
          if (n.hbMissCount >= HB_MISS_THRESHOLD) {
            n.phiMonitor.evaluate(10000);
          }
        }
      }

      // Child 12s watchdog & 3-consecutive-beacon (+15 pts) hysteresis check
      if (n.role.startsWith("CHILD") && n.uplinkParent) {
        const p = this.nodes.get(n.uplinkParent);
        if (p && p.alive && this.linkOk(p.nodeId, n.nodeId)) {
          n.watchdogRemainingMs = CHILD_WATCHDOG_MS;
        } else {
          n.watchdogRemainingMs = Math.max(0, n.watchdogRemainingMs - 1000);
          if (n.watchdogRemainingMs === 0) {
            n.lastAction = "WDT 12s EXPIRED";
          }
        }

        const curSc = this.scoreCandidateParent(n.nodeId, n.uplinkParent, false) ?? 0;
        const { bestId, score } = this.pickBestParent(n.nodeId, new Set(), false);
        if (bestId && bestId !== n.uplinkParent && score >= curSc + HYSTERESIS_MARGIN) {
          if (n.hysteresisCandidateId === bestId) {
            n.hysteresisStreak += 1;
          } else {
            n.hysteresisCandidateId = bestId;
            n.hysteresisStreak = 1;
          }
          n.lastAction = `HYST ${n.hysteresisStreak}/${HYSTERESIS_CONSECUTIVE_BEACONS} -> ${bestId}`;
          if (n.hysteresisStreak >= HYSTERESIS_CONSECUTIVE_BEACONS) {
            const oldP = n.uplinkParent;
            n.uplinkParent = bestId;
            n.depth = this.nodes.get(bestId).depth + 1;
            n.hysteresisCandidateId = null;
            n.hysteresisStreak = 0;
            n.flapCount += 1;
            n.lastAction = `REPARENT -> ${bestId}`;
            this._log(
              "CHILD_REPARENT",
              n.nodeId,
              `[HYSTERESIS_SWITCH] ${n.nodeId} switched ${oldP} -> ${bestId} (+15 pts for 3 beacons, S=${score}).`
            );
          }
        } else {
          n.hysteresisCandidateId = null;
          n.hysteresisStreak = 0;
        }
      }
    }

    this.handleFailuresAndRecover();

    // 2. Depth compression every 60 seconds (or manual trigger)
    if (runCompress || (this.nowMs > 0 && this.nowMs % DEPTH_COMPRESS_INTERVAL_MS === 0)) {
      this.compressDepth();
    }
    if (generateTraffic) {
      this.simulateRfidTraffic();
    }
    return this.getSnapshot();
  }

  operationalChildren() {
    const reached = new Set();
    const src = this.nodes.get("SRC");
    if (src && src.alive) {
      reached.add("SRC");
      let changed = true;
      while (changed) {
        changed = false;
        for (const n of this.nodes.values()) {
          if (reached.has(n.nodeId) || !n.alive || !n.uplinkParent) continue;
          if (n.cb.state === CB_STATE.OPEN) continue;
          if (
            reached.has(n.uplinkParent) &&
            this.linkOk(n.uplinkParent, n.nodeId)
          ) {
            reached.add(n.nodeId);
            changed = true;
          }
        }
      }
    }

    const totalChildren = [];
    const operationalIds = [];
    for (const n of this.nodes.values()) {
      if (n.role.startsWith("CHILD")) {
        totalChildren.push(n.nodeId);
        if (reached.has(n.nodeId)) {
          operationalIds.push(n.nodeId);
        }
      }
    }
    operationalIds.sort();
    return {
      operationalCount: operationalIds.length,
      totalCount: totalChildren.length,
      operationalIds,
      reachableNodeIds: Array.from(reached).sort(),
    };
  }

  buildAdjacencyMap() {
    const adj = {};
    for (const n of this.nodes.values()) {
      if (!n.alive) continue;
      adj[n.nodeId] = new Set();
    }
    for (const n of this.nodes.values()) {
      if (!n.alive) continue;
      for (const nbrId of Object.keys(n.rfRssi)) {
        if (this.linkOk(n.nodeId, nbrId)) {
          adj[n.nodeId].add(nbrId);
          if (adj[nbrId]) adj[nbrId].add(n.nodeId);
        }
      }
    }
    return adj;
  }

  getEdges() {
    const seen = new Set();
    const edges = [];
    for (const a of this.nodes.values()) {
      for (const [bId, rssi] of Object.entries(a.rfRssi)) {
        const b = this.nodes.get(bId);
        if (!b) continue;
        const pairKey = [a.nodeId, bId].sort().join("--");
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);

        const reverseRssi = b.rfRssi[a.nodeId] ?? null;
        const bidirectional = reverseRssi !== null;
        const broken = a.brokenLinks.has(bId) || b.brokenLinks.has(a.nodeId);
        const isActiveUplink = a.uplinkParent === bId || b.uplinkParent === a.nodeId;
        const linkHealthy =
          a.alive &&
          b.alive &&
          !broken &&
          rssi > RSSI_MIN_DBM &&
          (!bidirectional || reverseRssi > RSSI_MIN_DBM);

        edges.push({
          id: pairKey,
          source: a.nodeId,
          target: bId,
          rssiForward: rssi,
          rssiReverse: reverseRssi,
          bidirectional,
          broken,
          linkOk: linkHealthy,
          isActiveUplink,
        });
      }
    }
    return edges;
  }

  getSnapshot() {
    const nodes = Array.from(this.nodes.values()).map((n) => n.toJSON(this));
    const edges = this.getEdges();
    const ops = this.operationalChildren();
    const audit = auditTopology(this.buildAdjacencyMap());

    const depthDistribution = { 0: 0, 1: 0, 2: 0, 3: 0, other: 0 };
    let depthSum = 0;
    let aliveCount = 0;
    let bridgedCount = 0;
    let isolatedCount = 0;

    for (const n of this.nodes.values()) {
      if (n.alive) aliveCount += 1;
      if (n.state === NODE_STATE.BRIDGED) bridgedCount += 1;
      if (n.state === NODE_STATE.ISOLATED_LOCAL) isolatedCount += 1;
      if (n.depth >= 0 && n.depth <= 3) {
        depthDistribution[n.depth] += 1;
      } else {
        depthDistribution.other += 1;
      }
      if (n.role !== NODE_ROLE.SOURCE && n.alive) {
        depthSum += n.depth;
      }
    }

    const nonSourceAlive = Math.max(
      nodes.filter((n) => n.role !== NODE_ROLE.SOURCE && n.alive).length,
      1
    );

    return {
      name: this.name,
      tick: this.tick,
      nowMs: this.nowMs,
      stats: { ...this.stats },
      schedules: this.schedules.map((s) => ({ ...s })),
      constants: {
        MAX_DEPTH,
        RSSI_MIN_DBM,
        SOURCE_MIN_RSSI_DBM,
        HYSTERESIS_MARGIN,
        HYSTERESIS_CONSECUTIVE_BEACONS,
        LOAD_SHED_RATIO,
        HB_INTERVAL_MS: DEFAULT_HB_INTERVAL_MS,
        HB_JITTER_MS,
        BEACON_INTERVAL_MS,
        CHILD_WATCHDOG_MS,
        HB_MISS_THRESHOLD,
        PHI_DEGRADED_THRESHOLD,
        PHI_DEAD_THRESHOLD,
        CB_ERROR_THRESHOLD,
        CB_ERROR_WINDOW_MS,
        CB_RECOVERY_DELAY_MS,
        DEPTH_COMPRESS_INTERVAL_MS,
      },
      metrics: {
        totalNodes: nodes.length,
        aliveNodes: aliveCount,
        operationalChildren: ops.operationalCount,
        totalChildren: ops.totalCount,
        operationalRatio:
          ops.totalCount > 0
            ? Math.round((ops.operationalCount / ops.totalCount) * 1000) / 1000
            : 1,
        averageDepth: Math.round((depthSum / nonSourceAlive) * 100) / 100,
        depthDistribution,
        bridgedParents: bridgedCount,
        isolatedParents: isolatedCount,
        deliveredTagCount: this.deliveredTagCount,
      },
      operational: ops,
      audit,
      nodes,
      edges,
      logs: this.logs.slice(-50),
      recentPackets: this.packets.slice(-40),
      recentRfidEvents: this.rfidEvents.slice(-25),
    };
  }
}
