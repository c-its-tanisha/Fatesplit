import {
  CB_STATE,
  HYSTERESIS_MARGIN,
  LOAD_SHED_RATIO,
  MAX_DEPTH,
  NODE_ROLE,
  NODE_STATE,
  PKT_TYPE,
  RSSI_MIN_DBM,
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
    this.flapCount = 0;
    this.pdr = 1.0;

    this.cb = new CircuitBreaker();
    this.phiMonitor = new PhiAccrualMonitor();
    // Pre-warm Phi monitor with nominal 2000ms heartbeats so evaluation works immediately
    for (let i = 0; i < 6; i++) {
      this.phiMonitor.recordHeartbeat(2000 + (i % 2 === 0 ? 25 : -25));
    }

    this.localBufferCount = 0;
    this.localBufferEvents = [];
    this.seqNum = 0;
  }

  toJSON(network) {
    const childCount = network ? network.directChildCount(this.nodeId) : 0;
    const loadRatio =
      this.role === NODE_ROLE.SOURCE || this.role === NODE_ROLE.PARENT
        ? childCount / Math.max(this.maxChildren, 1)
        : 0;

    let delayPct = 0;
    if (!this.alive || this.state === NODE_STATE.DEAD || this.state === NODE_STATE.ORPHANED) {
      delayPct = 100;
    } else {
      const hopDelay = this.depth * 12;
      const bridgePenalty = this.state === NODE_STATE.BRIDGED ? 15 : 0;
      const retryDelay = Math.round(this.errorRate * 40);
      const phiJitter = Math.min(20, Math.round((this.phiMonitor.lastPhi / 8.0) * 20));
      delayPct = Math.max(0, Math.min(100, hopDelay + bridgePenalty + retryDelay + phiJitter));
    }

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
      flapCount: this.flapCount,
      pdr: this.pdr,
      cb: this.cb.toJSON(),
      phi: this.phiMonitor.toJSON(),
      localBufferCount: this.localBufferCount,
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
    this.packetSeq = 0;
    this.logs = [];
    this.packets = [];
    this.rfidEvents = [];
    this.deliveredTagCount = 0;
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

  scoreCandidateParent(childId, candId) {
    const child = this.nodes.get(childId);
    const cand = this.nodes.get(candId);
    if (!child || !cand || !cand.alive) return null;
    if (cand.role !== NODE_ROLE.SOURCE && cand.role !== NODE_ROLE.PARENT) return null;
    if (cand.cb.state === CB_STATE.OPEN || cand.state === NODE_STATE.DEAD) return null;
    if (cand.depth >= MAX_DEPTH) return null;
    if (this.ancestors(candId).has(childId)) return null; // Loop prevention

    if (!this.linkOk(candId, childId)) return null;
    if (child.role !== NODE_ROLE.CHILD_RX && !this.linkOk(childId, candId)) {
      return null;
    }

    const loadRatio = this.activeChildLoad(candId);
    if (loadRatio >= LOAD_SHED_RATIO) return null;

    const rssi = cand.rfRssi[childId];
    const linkQ = 0.6 * normalizeRssi(rssi) + 0.4 * (cand.pdr * 100.0);
    const dBonus = depthBonus(cand.depth);
    const loadHead = (1.0 - loadRatio) * 100.0;
    const stability = Math.max(0.0, 100.0 - cand.flapCount * 20.0);
    const score = 0.35 * linkQ + 0.3 * dBonus + 0.2 * loadHead + 0.15 * stability;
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
      const sc = this.scoreCandidateParent(nodeId, nid);
      if (sc !== null) {
        const depthKey = preferShallow ? n.depth : 0;
        candidates.push({ depthKey, sc, nid });
      }
    }
    if (candidates.length === 0) return { bestId: null, score: 0.0 };
    candidates.sort((a, b) => {
      if (a.depthKey !== b.depthKey) return a.depthKey - b.depthKey;
      if (a.sc !== b.sc) return b.sc - a.sc;
      return a.nid.localeCompare(b.nid);
    });
    return { bestId: candidates[0].nid, score: candidates[0].sc };
  }

  stepCircuitBreakers(tick) {
    for (const n of this.nodes.values()) {
      if (n.role === NODE_ROLE.PARENT && n.alive) {
        const st = n.cb.update(n.errorRate, tick);
        if (st === CB_STATE.OPEN && n.state !== NODE_STATE.DEGRADED) {
          n.state = NODE_STATE.DEGRADED;
          this._emitPacket("PKT_LOAD_SHED_ALERT", n.nodeId, "BROADCAST", n.nodeId, [
            "FLAG_DEGRADED",
          ]);
          this._log(
            "CB_OPEN",
            n.nodeId,
            `[CB_OPEN] ${n.nodeId} error_rate=${Math.round(n.errorRate * 100)}% -> blocking new orphans.`,
            { errorRate: n.errorRate }
          );
        } else if (st === CB_STATE.CLOSED && n.state === NODE_STATE.DEGRADED) {
          n.state = NODE_STATE.NORMAL;
          this._log("CB_CLOSED", n.nodeId, `[CB_CLOSED] ${n.nodeId} recovered to CLOSED.`);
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
      if (n.errorRate > 0.25) {
        n.phiMonitor.evaluate(4500);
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

  handleFailuresAndRecover(tick = null) {
    if (tick === null) {
      this.tick += 1;
      tick = this.tick;
    } else {
      this.tick = tick;
    }

    this._updatePhiMonitors();
    this.stepCircuitBreakers(tick);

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

      // Case A: Uplink node is DEAD -> shortcut promotion first (lowest depth!)
      if (!up || !up.alive || up.state === NODE_STATE.DEAD) {
        const oldUp = p.uplinkParent;
        const oldDepth = p.depth;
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
            `[SHORTCUT_PROMOTE] ${p.nodeId} (subtree intact!) moved ${oldUp} (d=${oldDepth}) -> ${bestId} (d=${p.depth}, S=${score}).`,
            { oldParent: oldUp, newParent: bestId, newDepth: p.depth, score }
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

    // 2. Child-tier handling: Orphaned children pick best surviving parent via S(p)
    for (const c of this.nodes.values()) {
      if (!c.role.startsWith("CHILD") || !c.alive) continue;
      const cur = c.uplinkParent ? this.nodes.get(c.uplinkParent) : null;
      if (
        cur &&
        cur.alive &&
        cur.state !== NODE_STATE.DEAD &&
        cur.cb.state !== CB_STATE.OPEN &&
        this.linkOk(cur.nodeId, c.nodeId) &&
        (c.role === NODE_ROLE.CHILD_RX || this.linkOk(c.nodeId, cur.nodeId))
      ) {
        continue;
      }

      const { bestId, score } = this.pickBestParent(c.nodeId, new Set(), false);
      if (bestId) {
        const oldP = c.uplinkParent;
        c.uplinkParent = bestId;
        c.depth = this.nodes.get(bestId).depth + 1;
        c.state = NODE_STATE.NORMAL;
        c.flapCount += 1;
        const mode =
          c.role === NODE_ROLE.CHILD_RX
            ? "Watchdog+Beacon S(p)"
            : "REPARENT_REQ S(p)";
        this._emitPacket(
          c.role === NODE_ROLE.CHILD_RX ? "PKT_ADOPTION_BEACON" : "PKT_REPARENT_REQ",
          c.nodeId,
          bestId
        );
        this._log(
          "CHILD_REPARENT",
          c.nodeId,
          `[CHILD_REPARENT] ${c.nodeId} moved ${oldP} -> ${bestId} (d=${c.depth}, S=${score}) via ${mode}.`,
          { oldParent: oldP, newParent: bestId, newDepth: c.depth, score, mode }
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
  }

  compressDepth() {
    let changes = 0;
    for (const n of this.nodes.values()) {
      if (n.role !== NODE_ROLE.PARENT || !n.alive || !n.uplinkParent) continue;
      const { bestId, score } = this.pickBestParent(n.nodeId, new Set(), true);
      if (!bestId || bestId === n.uplinkParent) continue;
      const bestNode = this.nodes.get(bestId);
      if (bestNode.depth + 1 < n.depth) {
        const curSc = this.scoreCandidateParent(n.nodeId, n.uplinkParent) ?? 0.0;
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
    this.handleFailuresAndRecover();
    if (runCompress || this.tick % 5 === 0) {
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
      constants: {
        MAX_DEPTH,
        RSSI_MIN_DBM,
        HYSTERESIS_MARGIN,
        LOAD_SHED_RATIO,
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
