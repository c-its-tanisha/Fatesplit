import {
  CandidateScore,
  LogEntry,
  LogTag,
  MeshNode,
  MeshSnapshot,
  PacketType,
  ScenarioId,
  TopologyAudit,
  WireFramePreview,
} from '../types/mesh';

export const MAX_DEPTH = 3;
export const RSSI_MIN_DBM = -85.0;
export const HYSTERESIS_MARGIN = 15.0;
export const HYSTERESIS_CONSECUTIVE_BEACONS = 3;
export const LOAD_SHED_RATIO = 0.85;
export const HB_INTERVAL_MS = 2000;
export const HB_JITTER_MS = 150;
export const BEACON_INTERVAL_MS = 1000;
export const CHILD_WATCHDOG_MS = 12000;
export const HB_MISS_THRESHOLD = 3;
export const CB_ERROR_WINDOW_MS = 10000;
export const CB_RECOVERY_DELAY_MS = 30000;
export const DEPTH_COMPRESS_INTERVAL_MS = 60000;

export function depthBonus(depth: number): number {
  const table: Record<number, number> = { 0: 100.0, 1: 80.0, 2: 55.0, 3: 30.0 };
  return table[depth] ?? 10.0;
}

export function normalizeRssi(rssiDbm: number): number {
  return Math.max(0.0, Math.min(100.0, (rssiDbm + 90.0) * 2.5));
}

function makeLog(
  tick: number,
  tag: LogTag,
  message: string,
  severity: LogEntry['severity'] = 'info'
): LogEntry {
  return {
    id: `${tick}-${tag}-${Math.random().toString(36).slice(2, 7)}`,
    tick,
    tag,
    message,
    severity,
  };
}

function createNode(
  partial: Partial<MeshNode> & Pick<MeshNode, 'nodeId' | 'numericId' | 'role' | 'xHint'>
): MeshNode {
  const isRxOnly = partial.role === 'CHILD_RX';
  return {
    uplinkParent: null,
    depth: 0,
    alive: true,
    txEnabled: !isRxOnly,
    epoch: 1,
    seqNum: 100,
    maxChildren: 4,
    rfRssi: {},
    brokenLinks: [],
    state: 'NORMAL',
    errorRate: 0.0,
    flapCount: 0,
    pdr: 1.0,
    phiValue: 0.42,
    phiStatus: 'HEALTHY',
    cb: {
      state: 'CLOSED',
      errorThreshold: 0.2,
      cooldownTicks: 3,
      openSince: 0,
    },
    localBufferCount: 0,
    lastPacketType: isRxOnly ? 'PKT_BEACON_RX' : 'PKT_HB',
    ...partial,
  };
}

export class DepthAwareRFIDEngine {
  public nodes: Record<string, MeshNode> = {};
  public logs: LogEntry[] = [];
  public tick = 0;

  constructor() {
    this.resetNominal();
  }

  public resetNominal(): MeshSnapshot {
    this.nodes = {};
    this.logs = [];
    this.tick = 0;

    // 13 General-Purpose Nodes (L0 -> L1 -> L2 -> L3)
    const defs: Array<Partial<MeshNode> & Pick<MeshNode, 'nodeId' | 'numericId' | 'role' | 'xHint'>> = [
      { nodeId: 'SRC', numericId: 0x0001, role: 'SOURCE', depth: 0, maxChildren: 6, xHint: 50, lastPacketType: 'PKT_TOPOLOGY_UPDATE' },
      { nodeId: 'P_A', numericId: 0x0101, role: 'PARENT', uplinkParent: 'SRC', depth: 1, maxChildren: 4, xHint: 22 },
      { nodeId: 'P_B', numericId: 0x0102, role: 'PARENT', uplinkParent: 'SRC', depth: 1, maxChildren: 4, xHint: 52 },
      { nodeId: 'P_C', numericId: 0x0103, role: 'PARENT', uplinkParent: 'SRC', depth: 1, maxChildren: 4, xHint: 82 },

      { nodeId: 'P_A_SUB', numericId: 0x0201, role: 'PARENT', uplinkParent: 'P_A', depth: 2, maxChildren: 4, xHint: 20 },
      { nodeId: 'C_A1', numericId: 0x0301, role: 'CHILD_BIDIR', uplinkParent: 'P_A', depth: 2, xHint: 35, lastPacketType: 'PKT_DATA_RFID' },
      { nodeId: 'C_A2_RX', numericId: 0x0302, role: 'CHILD_RX', uplinkParent: 'P_A', depth: 2, xHint: 5, lastPacketType: 'PKT_BEACON_RX' },

      { nodeId: 'P_B_SUB', numericId: 0x0202, role: 'PARENT', uplinkParent: 'P_B', depth: 2, maxChildren: 4, xHint: 49 },
      { nodeId: 'C_B1', numericId: 0x0303, role: 'CHILD_BIDIR', uplinkParent: 'P_B', depth: 2, xHint: 64, lastPacketType: 'PKT_DATA_RFID' },
      { nodeId: 'C_B2_RX', numericId: 0x0304, role: 'CHILD_RX', uplinkParent: 'P_B', depth: 2, xHint: 79, lastPacketType: 'PKT_BEACON_RX' },

      { nodeId: 'C_C1', numericId: 0x0305, role: 'CHILD_BIDIR', uplinkParent: 'P_C', depth: 2, xHint: 94, lastPacketType: 'PKT_DATA_RFID' },

      { nodeId: 'C_SUB1', numericId: 0x0401, role: 'CHILD_BIDIR', uplinkParent: 'P_A_SUB', depth: 3, xHint: 14, lastPacketType: 'PKT_DATA_RFID' },
      { nodeId: 'C_SUB2_RX', numericId: 0x0402, role: 'CHILD_RX', uplinkParent: 'P_A_SUB', depth: 3, xHint: 30, lastPacketType: 'PKT_BEACON_RX' },
    ];

    for (const d of defs) {
      this.nodes[d.nodeId] = createNode(d);
    }

    // Backbone RF links
    this.connectRf('SRC', 'P_A', -60);
    this.connectRf('SRC', 'P_B', -62);
    this.connectRf('SRC', 'P_C', -65);
    this.connectRf('SRC', 'P_A_SUB', -78); // Direct shortcut path to Source!
    this.connectRf('SRC', 'P_B_SUB', -79); // Direct shortcut path to Source!
    this.connectRf('P_A', 'P_B', -64);
    this.connectRf('P_B', 'P_C', -66);
    this.connectRf('P_A', 'P_A_SUB', -58);
    this.connectRf('P_B', 'P_A_SUB', -70);
    this.connectRf('P_B', 'P_B_SUB', -57);
    this.connectRf('P_C', 'P_B_SUB', -69);

    // Children RF links (varied RSSI to exercise S(p) scoring)
    this.connectRf('P_A', 'C_A1', -58, true);
    this.connectRf('P_B', 'C_A1', -68, true);
    this.connectRf('P_C', 'C_A1', -60, true);

    this.connectRf('P_A', 'C_A2_RX', -55, false);
    this.connectRf('P_B', 'C_A2_RX', -66, false);
    this.connectRf('P_C', 'C_A2_RX', -79, false);

    this.connectRf('P_B', 'C_B1', -56, true);
    this.connectRf('P_C', 'C_B1', -63, true);
    this.connectRf('P_A', 'C_B1', -72, true);

    this.connectRf('P_B', 'C_B2_RX', -59, false);
    this.connectRf('P_C', 'C_B2_RX', -64, false);

    this.connectRf('P_C', 'C_C1', -54, true);
    this.connectRf('P_B', 'C_C1', -68, true);
    this.connectRf('P_B_SUB', 'C_C1', -71, true);

    this.connectRf('P_A_SUB', 'C_SUB1', -52, true);
    this.connectRf('P_B_SUB', 'C_SUB1', -74, true);
    this.connectRf('P_A_SUB', 'C_SUB2_RX', -54, false);
    this.connectRf('P_B_SUB', 'C_SUB2_RX', -76, false);

    this.logs.push(
      makeLog(0, 'SYSTEM', 'Initialized 13-node depth-aware RF mesh (L0..L3, max depth=3).', 'ok')
    );

    return this.getSnapshot();
  }

  public connectRf(a: string, b: string, rssiDbm = -65, bidirectional = true): void {
    if (this.nodes[a]) this.nodes[a].rfRssi[b] = rssiDbm;
    if (bidirectional && this.nodes[b]) this.nodes[b].rfRssi[a] = rssiDbm;
  }

  public breakLink(a: string, b: string, bidirectional = true): void {
    const na = this.nodes[a];
    const nb = this.nodes[b];
    if (na && !na.brokenLinks.includes(b)) na.brokenLinks.push(b);
    if (bidirectional && nb && !nb.brokenLinks.includes(a)) nb.brokenLinks.push(a);
  }

  public healLink(a: string, b: string): void {
    const na = this.nodes[a];
    const nb = this.nodes[b];
    if (na) na.brokenLinks = na.brokenLinks.filter((x) => x !== b);
    if (nb) nb.brokenLinks = nb.brokenLinks.filter((x) => x !== a);
  }

  public isLinkBroken(a: string, b: string): boolean {
    const na = this.nodes[a];
    const nb = this.nodes[b];
    return Boolean(na?.brokenLinks.includes(b) || nb?.brokenLinks.includes(a));
  }

  public linkOk(a: string, b: string): boolean {
    const na = this.nodes[a];
    const nb = this.nodes[b];
    if (!na || !nb || !na.alive || !nb.alive) return false;
    if (na.rfRssi[b] === undefined || na.brokenLinks.includes(b)) return false;
    return na.rfRssi[b] > RSSI_MIN_DBM;
  }

  public activeChildLoad(parentId: string): number {
    const p = this.nodes[parentId];
    if (!p) return 1.0;
    const count = Object.values(this.nodes).filter(
      (n) => n.alive && n.uplinkParent === parentId
    ).length;
    return count / Math.max(p.maxChildren, 1);
  }

  public ancestors(nodeId: string): Set<string> {
    const anc = new Set<string>();
    let cur = this.nodes[nodeId]?.uplinkParent ?? null;
    while (cur && !anc.has(cur)) {
      anc.add(cur);
      cur = this.nodes[cur]?.uplinkParent ?? null;
    }
    return anc;
  }

  public evaluateCandidate(childId: string, candId: string): CandidateScore {
    const child = this.nodes[childId];
    const cand = this.nodes[candId];
    const isCurrent = child?.uplinkParent === candId;

    const fail = (reason: string, rssiDbm = -99): CandidateScore => ({
      candId,
      candDepth: cand?.depth ?? 99,
      eligible: false,
      rejectReason: reason,
      score: 0,
      linkQ: 0,
      depthBonus: cand ? depthBonus(cand.depth) : 0,
      loadHeadroom: 0,
      stability: 0,
      rssiDbm,
      isCurrent,
      beatsHysteresis: false,
    });

    if (!child || !cand || !cand.alive || (cand.role !== 'SOURCE' && cand.role !== 'PARENT')) {
      return fail('NOT_ELIGIBLE');
    }
    if (cand.state === 'DEAD') return fail('NODE_DEAD');
    if (cand.cb.state === 'OPEN') return fail('CB_OPEN');
    const candDelay =
      cand.delayPct ??
      Math.min(
        100,
        cand.depth * 12 +
          (cand.state === 'BRIDGED' ? 15 : 0) +
          Math.round(cand.errorRate * 40)
      );
    if (candDelay >= 70) return fail(`DELAY>=70% (${candDelay}%)`);
    if (cand.depth >= MAX_DEPTH) return fail(`DEPTH>=${MAX_DEPTH}`);
    if (this.ancestors(candId).has(childId)) return fail('LOOP_DETECTED');

    const rssi = cand.rfRssi[childId] ?? -99;
    if (!this.linkOk(candId, childId)) {
      return fail(cand.brokenLinks.includes(childId) ? 'LINK_BROKEN' : 'RSSI<=-85', rssi);
    }
    if (child.role !== 'CHILD_RX' && !this.linkOk(childId, candId)) {
      return fail('UPLINK_BROKEN', rssi);
    }

    const loadRatio = this.activeChildLoad(candId);
    if (loadRatio >= LOAD_SHED_RATIO && !isCurrent) {
      return fail(`LOAD>=85% (${Math.round(loadRatio * 100)}%)`, rssi);
    }

    const linkQ = 0.6 * normalizeRssi(rssi) + 0.4 * (cand.pdr * 100.0);
    const dBonus = depthBonus(cand.depth);
    const loadHeadroom = Math.max(0, (1.0 - loadRatio) * 100.0);
    const stability = Math.max(0.0, 100.0 - cand.flapCount * 20.0);
    const score = Math.max(
      0,
      Math.round(
        (0.35 * linkQ + 0.30 * dBonus + 0.20 * loadHeadroom + 0.15 * stability - candDelay * 0.25) * 10
      ) / 10
    );

    return {
      candId,
      candDepth: cand.depth,
      eligible: true,
      score,
      linkQ: Math.round(linkQ * 10) / 10,
      depthBonus: dBonus,
      loadHeadroom: Math.round(loadHeadroom * 10) / 10,
      stability: Math.round(stability * 10) / 10,
      rssiDbm: rssi,
      isCurrent,
      beatsHysteresis: false,
    };
  }

  public explainCandidates(nodeId: string): CandidateScore[] {
    const node = this.nodes[nodeId];
    if (!node || node.role === 'SOURCE') return [];

    const list: CandidateScore[] = [];
    for (const cand of Object.values(this.nodes)) {
      if (cand.nodeId === nodeId) continue;
      if (cand.role !== 'SOURCE' && cand.role !== 'PARENT') continue;
      if (cand.rfRssi[nodeId] === undefined && node.rfRssi[cand.nodeId] === undefined) continue;
      list.push(this.evaluateCandidate(nodeId, cand.nodeId));
    }

    const curScore = list.find((c) => c.isCurrent && c.eligible)?.score ?? 0;
    for (const item of list) {
      item.beatsHysteresis = item.eligible && !item.isCurrent && item.score >= curScore + HYSTERESIS_MARGIN;
    }

    return list.sort((a, b) => {
      if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
      if (a.candDepth !== b.candDepth) return a.candDepth - b.candDepth;
      return b.score - a.score;
    });
  }

  public pickBestParent(
    nodeId: string,
    exclude: Set<string> = new Set(),
    preferShallow = false
  ): { bestId: string | null; score: number } {
    const cands: Array<{ depthKey: number; score: number; id: string }> = [];
    for (const [nid, n] of Object.entries(this.nodes)) {
      if (nid === nodeId || exclude.has(nid)) continue;
      if (n.role !== 'SOURCE' && n.role !== 'PARENT') continue;
      const res = this.evaluateCandidate(nodeId, nid);
      if (res.eligible) {
        cands.push({
          depthKey: preferShallow ? n.depth : 0,
          score: res.score,
          id: nid,
        });
      }
    }
    if (cands.length === 0) return { bestId: null, score: 0 };
    cands.sort((a, b) => {
      if (a.depthKey !== b.depthKey) return a.depthKey - b.depthKey;
      if (b.score !== a.score) return b.score - a.score;
      return a.id.localeCompare(b.id);
    });
    return { bestId: cands[0].id, score: cands[0].score };
  }

  private stepCircuitBreakers(tick: number): void {
    for (const n of Object.values(this.nodes)) {
      if (n.role !== 'PARENT' || !n.alive) continue;
      n.pdr = Math.max(0, Math.min(1, 1 - n.errorRate));
      if (n.errorRate >= 1.0) {
        n.alive = false;
        n.state = 'DEAD';
        n.uplinkParent = null;
        n.cb.state = 'OPEN';
        n.phiValue = 9.0;
        n.phiStatus = 'DEAD';
        this.logs.push(
          makeLog(tick, 'FAULT_INJECT', `${n.nodeId} reached 100% error -> disconnected from mesh.`, 'crit')
        );
        continue;
      }
      const cb = n.cb;
      if (cb.state === 'CLOSED' && n.errorRate > cb.errorThreshold) {
        cb.state = 'OPEN';
        cb.openSince = tick;
      } else if (cb.state === 'OPEN' && tick - cb.openSince >= cb.cooldownTicks) {
        cb.state = 'HALF_OPEN';
      } else if (cb.state === 'HALF_OPEN') {
        cb.state = n.errorRate <= cb.errorThreshold ? 'CLOSED' : 'OPEN';
        if (cb.state === 'OPEN') cb.openSince = tick;
      }

      if (cb.state === 'OPEN' && n.state !== 'DEGRADED') {
        n.state = 'DEGRADED';
        n.phiValue = 4.65;
        n.phiStatus = 'DEGRADED';
        n.lastPacketType = 'PKT_LOAD_SHED_ALERT';
        this.logs.push(
          makeLog(
            tick,
            'CB_OPEN',
            `${n.nodeId} error_rate=${Math.round(n.errorRate * 100)}% -> Circuit Breaker OPEN, blocking new orphans.`,
            'warn'
          )
        );
      }
    }
  }

  private delayShedTier: Record<string, number> = {};
  private beaconStopAtMs: number | null = null;

  private applyDelayRerouting(tick: number): void {
    for (const p of Object.values(this.nodes)) {
      if (p.role !== 'PARENT' || !p.alive) continue;
      const delay =
        p.delayPct ??
        Math.min(
          100,
          p.depth * 12 + (p.state === 'BRIDGED' ? 15 : 0) + Math.round(p.errorRate * 40)
        );
      if (delay <= 30) {
        this.delayShedTier[p.nodeId] = 0;
        continue;
      }
      const dependents = Object.values(this.nodes)
        .filter((n) => n.alive && n.uplinkParent === p.nodeId)
        .sort((a, b) => a.nodeId.localeCompare(b.nodeId));
      if (dependents.length === 0) continue;

      if (delay > 30 && delay < 70) {
        if ((this.delayShedTier[p.nodeId] ?? 0) >= 50) continue;
        const rerouteCount = Math.ceil(dependents.length * 0.5);
        let moved = 0;
        for (const dep of dependents) {
          if (moved >= rerouteCount) break;
          const preferShallow = dep.role === 'PARENT';
          const { bestId, score } = this.pickBestParent(dep.nodeId, new Set([p.nodeId]), preferShallow);
          if (bestId) {
            dep.uplinkParent = bestId;
            dep.depth = this.nodes[bestId].depth + 1;
            dep.state = 'NORMAL';
            dep.flapCount += 1;
            moved += 1;
            this.logs.push(
              makeLog(
                tick,
                'CHILD_REPARENT',
                `${p.nodeId} delay=${delay}% (>30%) -> rerouted 50% traffic: ${dep.nodeId} -> ${bestId} (d=${dep.depth}, S=${score}).`,
                'warn'
              )
            );
          }
        }
        this.delayShedTier[p.nodeId] = 50;
      } else if (delay >= 70) {
        for (const dep of dependents) {
          const preferShallow = dep.role === 'PARENT';
          const { bestId, score } = this.pickBestParent(dep.nodeId, new Set([p.nodeId]), preferShallow);
          if (bestId) {
            dep.uplinkParent = bestId;
            dep.depth = this.nodes[bestId].depth + 1;
            dep.state = 'NORMAL';
            dep.flapCount += 1;
            this.logs.push(
              makeLog(
                tick,
                preferShallow ? 'SHORTCUT_PROMOTE' : 'CHILD_REPARENT',
                `${p.nodeId} delay=${delay}% (>=70%) -> rerouted 100% traffic: ${dep.nodeId} -> ${bestId} (d=${dep.depth}, S=${score}).`,
                'ok'
              )
            );
          }
        }
        this.delayShedTier[p.nodeId] = 100;
      }
    }
  }

  public stepTick(): MeshSnapshot {
    this.tick += 1;
    const t = this.tick;
    const nowMs = t * 1000;

    const hasDeadParent = Object.values(this.nodes).some(
      (n) =>
        n.role === 'PARENT' &&
        (!n.alive || n.state === 'DEAD' || n.cb.state === 'OPEN' || n.phiStatus === 'DEAD')
    );
    const hasUnadoptedOrphan = Object.values(this.nodes).some(
      (n) =>
        n.alive &&
        n.role.startsWith('CHILD') &&
        (n.state === 'ORPHAN_RECOVERY' || n.state === 'ORPHANED' || !n.uplinkParent)
    );
    let beaconsOn = false;
    if (hasDeadParent) {
      if (hasUnadoptedOrphan) {
        this.beaconStopAtMs = null;
        beaconsOn = true;
      } else {
        if (this.beaconStopAtMs === null) {
          this.beaconStopAtMs = nowMs + 3000;
        }
        beaconsOn = nowMs < this.beaconStopAtMs;
      }
    } else {
      this.beaconStopAtMs = null;
      beaconsOn = false;
    }

    // Update 1s Adoption Beacons (stops 3s after child adopted), 2s±150ms HB, 12s Watchdog, & 3-Beacon Hysteresis
    for (const n of Object.values(this.nodes)) {
      if (!n.alive) {
        n.adoptionBeaconActive = false;
        continue;
      }
      if (!n.timing) {
        n.timing = {
          hbIntervalMs: HB_INTERVAL_MS,
          hbJitterMs: HB_JITTER_MS,
          hbMissCount: 0,
          hbMissThreshold: HB_MISS_THRESHOLD,
          beaconIntervalMs: BEACON_INTERVAL_MS,
          lastBeaconMs: nowMs,
          watchdogRemainingMs: CHILD_WATCHDOG_MS,
          watchdogTimeoutMs: CHILD_WATCHDOG_MS,
          hysteresisCandidateId: null,
          hysteresisStreak: 0,
          hysteresisRequired: HYSTERESIS_CONSECUTIVE_BEACONS,
        };
      }

      if (n.role === 'SOURCE' || n.role === 'PARENT') {
        const readyToAccept =
          n.cb.state !== 'OPEN' &&
          n.state !== 'DEAD' &&
          n.depth < MAX_DEPTH &&
          this.activeChildLoad(n.nodeId) < LOAD_SHED_RATIO;

        if (beaconsOn && readyToAccept) {
          n.adoptionBeaconActive = true;
          n.timing.lastBeaconMs = nowMs;
          n.lastAction = 'ADOPT BEACON (1s)';
        } else {
          n.adoptionBeaconActive = false;
          n.lastAction = t % 2 === 0 && n.role === 'PARENT' ? 'HB (2s±150ms)' : 'IDLE';
        }
      }

      if (n.role.startsWith('CHILD') && n.uplinkParent) {
        const p = this.nodes[n.uplinkParent];
        if (p && p.alive && this.linkOk(p.nodeId, n.nodeId)) {
          n.timing.watchdogRemainingMs = CHILD_WATCHDOG_MS;
        } else {
          n.timing.watchdogRemainingMs = Math.max(0, n.timing.watchdogRemainingMs - 1000);
          if (n.timing.watchdogRemainingMs === 0) n.lastAction = 'WDT 12s EXPIRED';
        }

        const curScore = this.evaluateCandidate(n.nodeId, n.uplinkParent).score;
        const { bestId, score } = this.pickBestParent(n.nodeId, new Set(), false);
        if (bestId && bestId !== n.uplinkParent && score >= curScore + HYSTERESIS_MARGIN) {
          if (n.timing.hysteresisCandidateId === bestId) {
            n.timing.hysteresisStreak += 1;
          } else {
            n.timing.hysteresisCandidateId = bestId;
            n.timing.hysteresisStreak = 1;
          }
          n.lastAction = `HYST ${n.timing.hysteresisStreak}/${HYSTERESIS_CONSECUTIVE_BEACONS} -> ${bestId}`;
          if (n.timing.hysteresisStreak >= HYSTERESIS_CONSECUTIVE_BEACONS) {
            const oldP = n.uplinkParent;
            n.uplinkParent = bestId;
            n.depth = this.nodes[bestId].depth + 1;
            n.timing.hysteresisCandidateId = null;
            n.timing.hysteresisStreak = 0;
            n.flapCount += 1;
            n.lastAction = `REPARENT -> ${bestId}`;
            this.logs.push(
              makeLog(t, 'CHILD_REPARENT', `${n.nodeId} switched ${oldP} -> ${bestId} (+15 pts × 3 beacons).`, 'ok')
            );
          }
        } else {
          n.timing.hysteresisCandidateId = null;
          n.timing.hysteresisStreak = 0;
        }
      }
    }

    this.stepCircuitBreakers(t);
    this.applyDelayRerouting(t);

    if (nowMs > 0 && nowMs % DEPTH_COMPRESS_INTERVAL_MS === 0) {
      this.compressDepth();
    }

    // Advance sequence numbers on alive nodes
    for (const n of Object.values(this.nodes)) {
      if (n.alive) n.seqNum = (n.seqNum + 1) & 0xffff;
    }

    // 1. Parent-tier handling
    const parents = Object.values(this.nodes)
      .filter((n) => n.role === 'PARENT' && n.alive)
      .sort((a, b) => a.depth - b.depth);

    for (const p of parents) {
      if (p.state === 'REBOOTED') {
        p.epoch += 1;
        p.state = 'NORMAL';
        p.phiValue = 0.38;
        p.phiStatus = 'HEALTHY';
        p.lastPacketType = 'PKT_FENCE_DEMOTE';
        this.logs.push(
          makeLog(
            t,
            'FENCE',
            `${p.nodeId} rebooted -> BOOT_SYNC epoch=${p.epoch} fenced; rejoins cleanly without stealing adopted children.`,
            'info'
          )
        );
        continue;
      }

      if (!p.uplinkParent) continue;
      const up = this.nodes[p.uplinkParent];

      // Case A: Uplink node DEAD, Phi DEAD, or Circuit Breaker OPEN -> Shortcut promotion first
      if (!up || !up.alive || up.state === 'DEAD' || up.phiStatus === 'DEAD' || up.cb.state === 'OPEN') {
        const oldUp = p.uplinkParent;
        const oldDepth = p.depth;
        const { bestId, score } = this.pickBestParent(p.nodeId, new Set([oldUp]), true);
        if (bestId) {
          p.uplinkParent = bestId;
          p.depth = this.nodes[bestId].depth + 1;
          p.state = 'NORMAL';
          p.flapCount += 1;
          p.lastPacketType = 'PKT_REPARENT_ACK';
          this.logs.push(
            makeLog(
              t,
              'SHORTCUT_PROMOTE',
              `${p.nodeId} (subtree intact!) moved ${oldUp}(d=${oldDepth}) -> ${bestId}(d=${p.depth}, S=${score}).`,
              'ok'
            )
          );
        } else {
          p.state = 'ISOLATED_LOCAL';
          p.localBufferCount += 1;
          this.logs.push(
            makeLog(
              t,
              'ISOLATED_LOCAL',
              `${p.nodeId} lost uplink ${oldUp}; no peer uplink -> keeping children alive & buffering locally.`,
              'warn'
            )
          );
        }
      }
      // Case B: Uplink node ALIVE, ONLY link broke -> Transparent Uplink Bridge
      else if (!this.linkOk(p.uplinkParent, p.nodeId) || !this.linkOk(p.nodeId, p.uplinkParent)) {
        if (p.state !== 'BRIDGED') {
          const { bestId, score } = this.pickBestParent(
            p.nodeId,
            new Set([p.uplinkParent]),
            true
          );
          if (bestId) {
            const oldUp = p.uplinkParent;
            p.uplinkParent = bestId;
            p.depth = this.nodes[bestId].depth + 1;
            p.state = 'BRIDGED';
            p.lastPacketType = 'PKT_UPLINK_BRIDGE_REQ';
            this.logs.push(
              makeLog(
                t,
                'UPLINK_BRIDGE',
                `Link ${oldUp}<->${p.nodeId} broken, ${p.nodeId} ALIVE -> bridged via ${bestId}(d=${p.depth}, S=${score}). Children 100% untouched!`,
                'warn'
              )
            );
          } else {
            p.state = 'ISOLATED_LOCAL';
            p.localBufferCount += 1;
            this.logs.push(
              makeLog(
                t,
                'ISOLATED_LOCAL',
                `${p.nodeId} detached from ${p.uplinkParent}; children stay alive with FLAG_ISOLATED_LOCAL + local Flash buffer.`,
                'warn'
              )
            );
          }
        } else if (p.state === 'BRIDGED') {
          // Keep children depths consistent
          this.recomputeSubtreeDepths();
        }
      }
    }

    // 2. Child-tier handling: RX-only follows Rules 1-6; Bidir uses REPARENT_REQ S(p)
    for (const c of Object.values(this.nodes)) {
      if (!c.role.startsWith('CHILD') || !c.alive) continue;
      const cur = c.uplinkParent ? this.nodes[c.uplinkParent] : undefined;
      const currentOk =
        cur &&
        cur.alive &&
        cur.state !== 'DEAD' &&
        cur.cb.state !== 'OPEN' &&
        cur.phiStatus !== 'DEAD' &&
        this.linkOk(cur.nodeId, c.nodeId) &&
        (c.role === 'CHILD_RX' || this.linkOk(c.nodeId, cur.nodeId));

      if (c.role === 'CHILD_RX') {
        // Rule 1: Parent classifies RX-only leaf as UNCONFIRMED when no reception evidence
        c.parentClassification = c.independentEvidence ? 'CONFIRMED' : 'UNCONFIRMED';
        if (currentOk) {
          c.depth = cur!.depth + 1;
          // Rule 6: Network records UNKNOWN until independent evidence arrives
          c.state = c.independentEvidence ? 'NORMAL' : 'UNKNOWN';
          continue;
        }

        // Rule 2: Child C independently enters ORPHAN_RECOVERY when valid Parent beacons stop
        c.state = 'ORPHAN_RECOVERY';
        c.lastAction = 'ORPHAN_RECOVERY (listening)';

        // Rules 3 & 4: Listen for backup Parent Adoption Beacon; accept passively without ACK
        const { bestId, score } = this.pickBestParent(c.nodeId, new Set(), false);
        const bestParent = bestId ? this.nodes[bestId] : undefined;
        if (bestId && bestParent && (bestParent.adoptionBeaconActive || bestParent.alive)) {
          c.uplinkParent = bestId;
          c.depth = bestParent.depth + 1;
          c.flapCount += 1;
          c.lastPacketType = 'PKT_ADOPTION_BEACON';
          // Rule 6: No ACK sent -> network records UNKNOWN until independent evidence
          c.independentEvidence = false;
          c.parentClassification = 'UNCONFIRMED';
          c.state = 'UNKNOWN';
          c.lastAction = `PASSIVE JOIN -> ${bestId}`;
          this.logs.push(
            makeLog(
              t,
              'CHILD_REPARENT',
              `${c.nodeId} entered ORPHAN_RECOVERY -> passively accepted ${bestId} (d=${c.depth}, S=${score}) without ACK; status=UNKNOWN (Parent: UNCONFIRMED).`,
              'ok'
            )
          );
        } else {
          // Rule 5: No valid beacon arrived -> stay in ORPHAN_RECOVERY and keep listening/retrying
          c.uplinkParent = null;
          c.state = 'ORPHAN_RECOVERY';
          c.lastAction = 'ORPHAN_RECOVERY (retrying)';
          this.logs.push(
            makeLog(
              t,
              'ORPHANED',
              `${c.nodeId} received NO valid Adoption Beacon -> staying in ORPHAN_RECOVERY & retrying.`,
              'warn'
            )
          );
        }
        continue;
      }

      if (currentOk) {
        c.depth = cur!.depth + 1;
        continue;
      }

      const { bestId, score } = this.pickBestParent(c.nodeId, new Set(), false);
      if (bestId) {
        const oldP = c.uplinkParent ?? 'NONE';
        c.uplinkParent = bestId;
        c.depth = this.nodes[bestId].depth + 1;
        c.state = 'NORMAL';
        c.flapCount += 1;
        c.lastPacketType = 'PKT_REPARENT_REQ';
        this.logs.push(
          makeLog(
            t,
            'CHILD_REPARENT',
            `${c.nodeId} moved ${oldP} -> ${bestId} (d=${c.depth}, S=${score}) via REPARENT_REQ S(p).`,
            'ok'
          )
        );
      } else {
        c.state = 'ORPHANED';
        this.logs.push(
          makeLog(
            t,
            'ORPHANED',
            `${c.nodeId} has NO viable in-range parent under 85% load.`,
            'crit'
          )
        );
      }
    }

    this.recomputeSubtreeDepths();
    this.syncSubparentRoles(t);
    return this.getSnapshot();
  }

  private syncSubparentRoles(tick: number): void {
    for (const n of Object.values(this.nodes)) {
      if (!n.alive || n.role === 'SOURCE' || n.role === 'CHILD_RX') continue;
      const childCount = Object.values(this.nodes).filter(
        (c) => c.alive && c.uplinkParent === n.nodeId
      ).length;
      if (childCount > 0 && n.role !== 'PARENT') {
        n.role = 'PARENT';
        this.logs.push(
          makeLog(tick, 'SYSTEM', `${n.nodeId} now has ${childCount} child(ren) -> promoted to Subparent.`, 'info')
        );
      } else if (childCount === 0 && n.depth >= 2 && n.role === 'PARENT') {
        n.role = 'CHILD_BIDIR';
        this.logs.push(
          makeLog(tick, 'SYSTEM', `${n.nodeId} has 0 children -> updated to Leaf (Bidirectional).`, 'info')
        );
      }
    }
  }

  public addNodeAutoConnect(
    nodeId: string,
    role: 'CHILD_BIDIR' | 'CHILD_RX',
    x: number,
    y: number
  ): MeshSnapshot {
    this.tick += 1;
    const t = this.tick;
    const xHint = Math.max(4, Math.min(96, (x / 1120) * 100));

    const node: MeshNode = {
      nodeId,
      numericId: 0x0200 + Object.keys(this.nodes).length,
      role,
      uplinkParent: null,
      depth: 2,
      alive: true,
      txEnabled: role !== 'CHILD_RX',
      epoch: 1,
      seqNum: 100,
      maxChildren: 4,
      rfRssi: {},
      brokenLinks: [],
      state: 'NORMAL',
      errorRate: 0,
      flapCount: 0,
      pdr: 1,
      phiValue: 0.42,
      phiStatus: 'HEALTHY',
      cb: { state: 'CLOSED', errorThreshold: 0.2, cooldownTicks: 3, openSince: 0 },
      localBufferCount: 0,
      lastPacketType: role === 'CHILD_RX' ? 'PKT_BEACON_RX' : 'PKT_HB',
      xHint,
    };
    this.nodes[nodeId] = node;

    // Rank nearby alive nodes (depth < MAX_DEPTH) by canvas distance
    const nearby = Object.values(this.nodes)
      .filter(
        (o) =>
          o.nodeId !== nodeId &&
          o.alive &&
          o.depth < MAX_DEPTH &&
          o.role !== 'CHILD_RX' &&
          o.cb.state !== 'OPEN'
      )
      .map((o) => {
        const ox = (o.xHint / 100) * 1120;
        const oy = o.depth * 128 + 70;
        return { other: o, dist: Math.hypot(x - ox, y - oy) };
      })
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 4);

    for (const { other, dist } of nearby) {
      const rssi = Math.round(Math.max(-78, Math.min(-54, -54 - dist * 0.05)));
      other.rfRssi[nodeId] = rssi;
      if (role !== 'CHILD_RX') {
        node.rfRssi[other.nodeId] = rssi;
      }
    }

    // Attach directly to the nearest node to the drop position (allows intentional overloading demos)
    const target = nearby[0]?.other ?? null;
    if (target) {
      if (target.role === 'CHILD_BIDIR') {
        target.role = 'PARENT';
      }
      node.uplinkParent = target.nodeId;
      node.depth = target.depth + 1;
      node.state = 'NORMAL';

      const load = this.activeChildLoad(target.nodeId);
      if (load >= LOAD_SHED_RATIO) {
        target.lastPacketType = 'PKT_LOAD_SHED_ALERT';
        this.logs.push(
          makeLog(
            t,
            'CB_OPEN',
            `[LOAD_SHED_ALERT] ${target.nodeId} overloaded at ${Math.round(load * 100)}% (>=85% gate).`,
            'warn'
          )
        );
      }
    } else {
      node.state = 'ORPHANED';
    }

    this.recomputeSubtreeDepths();
    this.syncSubparentRoles(t);
    this.logs.push(
      makeLog(
        t,
        'SYSTEM',
        `Added ${nodeId} (${node.role}) under ${node.uplinkParent ?? 'NONE'} (d=${node.depth}).`,
        'ok'
      )
    );
    return this.getSnapshot();
  }

  public confirmRxEvidence(nodeId: string): MeshSnapshot {
    const n = this.nodes[nodeId];
    if (!n) return this.getSnapshot();
    n.independentEvidence = true;
    n.parentClassification = 'CONFIRMED';
    if (n.state === 'UNKNOWN') {
      n.state = 'NORMAL';
    }
    n.lastAction = 'EVIDENCE CONFIRMED';
    this.logs.push(
      makeLog(
        this.tick,
        'SYSTEM',
        `Independent evidence confirmed for ${nodeId} -> status NORMAL (Parent: CONFIRMED).`,
        'ok'
      )
    );
    return this.getSnapshot();
  }

  public removeNode(nodeId: string): MeshSnapshot {
    const n = this.nodes[nodeId];
    if (!n || n.role === 'SOURCE') return this.getSnapshot();
    this.tick += 1;
    delete this.nodes[nodeId];
    for (const other of Object.values(this.nodes)) {
      delete other.rfRssi[nodeId];
      other.brokenLinks = other.brokenLinks.filter((id) => id !== nodeId);
      if (other.uplinkParent === nodeId) {
        other.uplinkParent = null;
      }
    }
    this.logs.push(makeLog(this.tick, 'FAULT_INJECT', `Deleted node ${nodeId} from topology.`, 'warn'));
    return this.stepTick();
  }

  private recomputeSubtreeDepths(): void {
    const src = this.nodes['SRC'];
    if (src) src.depth = 0;
    for (let pass = 0; pass < 5; pass++) {
      for (const n of Object.values(this.nodes)) {
        if (n.role === 'SOURCE' || !n.uplinkParent) continue;
        const p = this.nodes[n.uplinkParent];
        if (p) n.depth = Math.min(MAX_DEPTH + 1, p.depth + 1);
      }
    }
  }

  public compressDepth(): MeshSnapshot {
    this.tick += 1;
    const t = this.tick;
    let compressed = 0;

    for (const n of Object.values(this.nodes)) {
      if (n.role !== 'PARENT' || !n.alive || !n.uplinkParent) continue;
      const { bestId, score } = this.pickBestParent(n.nodeId, new Set(), true);
      if (!bestId || bestId === n.uplinkParent) continue;

      if (this.nodes[bestId].depth + 1 < n.depth) {
        const curScore = this.evaluateCandidate(n.nodeId, n.uplinkParent).score;
        if (score >= curScore + HYSTERESIS_MARGIN || this.nodes[bestId].depth === 0) {
          const oldUp = n.uplinkParent;
          const oldD = n.depth;
          n.uplinkParent = bestId;
          n.depth = this.nodes[bestId].depth + 1;
          n.state = 'NORMAL';
          n.lastPacketType = 'PKT_TOPOLOGY_UPDATE';
          compressed += 1;
          this.logs.push(
            makeLog(
              t,
              'DEPTH_COMPRESS',
              `${n.nodeId} compressed ${oldUp}(d=${oldD}) -> ${bestId}(d=${n.depth}, S=${score}).`,
              'ok'
            )
          );
        }
      }
    }

    if (compressed === 0) {
      this.logs.push(
        makeLog(t, 'DEPTH_COMPRESS', 'Background depth-compression pass: all parents at optimal depth.', 'info')
      );
    }

    this.recomputeSubtreeDepths();
    this.syncSubparentRoles(t);
    return this.getSnapshot();
  }

  public toggleNodeAlive(nodeId: string): MeshSnapshot {
    const n = this.nodes[nodeId];
    if (!n || n.role === 'SOURCE') return this.getSnapshot();
    this.tick += 1;
    if (n.alive) {
      n.alive = false;
      n.state = 'DEAD';
      n.phiValue = 9.4;
      n.phiStatus = 'DEAD';
      this.logs.push(makeLog(this.tick, 'FAULT_INJECT', `Killed node ${nodeId} (Phi=9.40 >= 8.0 DEAD).`, 'crit'));
    } else {
      n.alive = true;
      n.state = 'REBOOTED';
      n.errorRate = 0;
      n.cb.state = 'CLOSED';
      this.logs.push(makeLog(this.tick, 'FAULT_INJECT', `Rebooted ${nodeId} -> entering BOOT_SYNC fence.`, 'info'));
    }
    return this.stepTick();
  }

  public toggleNodeDegraded(nodeId: string): MeshSnapshot {
    const n = this.nodes[nodeId];
    if (!n || n.role !== 'PARENT' || !n.alive) return this.getSnapshot();
    this.tick += 1;
    if (n.errorRate <= 0.2) {
      n.errorRate = 0.4;
      n.pdr = 0.6;
      this.logs.push(makeLog(this.tick, 'FAULT_INJECT', `Injected 40% packet error on ${nodeId}.`, 'warn'));
    } else {
      n.errorRate = 0.0;
      n.pdr = 1.0;
      n.cb.state = 'CLOSED';
      n.state = 'NORMAL';
      n.phiValue = 0.41;
      n.phiStatus = 'HEALTHY';
      this.logs.push(makeLog(this.tick, 'FAULT_INJECT', `Cleared errors on ${nodeId} -> CB CLOSED.`, 'ok'));
    }
    return this.stepTick();
  }

  public setNodeMetrics(
    nodeId: string,
    errorRate: number,
    delayPct: number | null
  ): MeshSnapshot {
    const n = this.nodes[nodeId];
    if (!n || !n.alive) return this.getSnapshot();
    n.errorRate = Math.max(0, Math.min(1, errorRate));
    n.pdr = Math.max(0.05, Math.round((1 - n.errorRate) * 100) / 100);
    n.customDelayPct =
      delayPct === null ? null : Math.max(0, Math.min(100, Math.round(delayPct)));
    const effDelay =
      n.customDelayPct ??
      Math.min(
        100,
        n.depth * 12 +
          (n.state === 'BRIDGED' ? 15 : 0) +
          Math.round(n.errorRate * 40)
      );
    n.delayPct = effDelay;

    if (effDelay >= 75) {
      n.phiValue = 8.4;
      n.phiStatus = 'DEAD';
      if (n.role === 'PARENT') n.cb.state = 'OPEN';
    } else if (effDelay >= 45 || n.errorRate > 0.25) {
      n.phiValue = 4.5;
      n.phiStatus = 'DEGRADED';
    } else {
      n.phiValue = 0.42;
      n.phiStatus = 'HEALTHY';
    }

    if (n.errorRate <= 0.2 && effDelay < 75 && n.cb.state !== 'CLOSED') {
      n.cb.state = 'CLOSED';
      if (n.state === 'DEGRADED') n.state = 'NORMAL';
    }

    this.logs.push(
      makeLog(
        this.tick + 1,
        'FAULT_INJECT',
        `Updated ${nodeId}: Err=${Math.round(n.errorRate * 100)}%, Delay=${effDelay}%.`,
        n.errorRate > 0.2 || effDelay >= 45 ? 'warn' : 'info'
      )
    );
    return this.stepTick();
  }

  public toggleLinkBroken(a: string, b: string): MeshSnapshot {
    this.tick += 1;
    if (this.isLinkBroken(a, b)) {
      this.healLink(a, b);
      this.logs.push(makeLog(this.tick, 'FAULT_INJECT', `Healed RF link ${a} <-> ${b}.`, 'ok'));
    } else {
      this.breakLink(a, b, true);
      this.logs.push(makeLog(this.tick, 'FAULT_INJECT', `Severed RF link ${a} <-> ${b}.`, 'warn'));
    }
    return this.stepTick();
  }

  public runScenario(id: ScenarioId): MeshSnapshot {
    this.resetNominal();
    if (id === 'NOMINAL') return this.getSnapshot();

    if (id === 'S1_BRIDGE') {
      this.breakLink('SRC', 'P_A', true);
      this.logs.push(makeLog(1, 'FAULT_INJECT', 'Scenario 1: Severed SRC <-> P_A RF link (P_A stays ALIVE).', 'warn'));
      this.stepTick();
      return this.getSnapshot();
    }

    if (id === 'S2_SHORTCUT') {
      this.nodes['P_A'].alive = false;
      this.nodes['P_A'].state = 'DEAD';
      this.nodes['P_A'].phiValue = 9.8;
      this.nodes['P_A'].phiStatus = 'DEAD';
      this.logs.push(makeLog(1, 'FAULT_INJECT', 'Scenario 2: P_A crashed -> L2 P_A_SUB evaluates shortcut to SRC (d=1).', 'crit'));
      this.stepTick();
      return this.getSnapshot();
    }

    if (id === 'S3_CASCADE') {
      this.nodes['P_A'].alive = false;
      this.nodes['P_A'].state = 'DEAD';
      this.nodes['P_A'].phiValue = 9.5;
      this.nodes['P_A'].phiStatus = 'DEAD';
      this.nodes['P_B'].errorRate = 0.4;
      this.nodes['P_B'].pdr = 0.6;
      this.logs.push(makeLog(1, 'FAULT_INJECT', 'Scenario 3: P_A dead + P_B 40% error rate (CB_OPEN).', 'crit'));
      this.stepTick();
      this.nodes['P_A'].alive = true;
      this.nodes['P_A'].state = 'REBOOTED';
      this.stepTick();
      return this.getSnapshot();
    }

    if (id === 'S4_ISOLATED') {
      this.breakLink('SRC', 'P_A', true);
      this.breakLink('P_B', 'P_A', true);
      delete this.nodes['P_A_SUB'].rfRssi['SRC'];
      delete this.nodes['P_A_SUB'].rfRssi['P_B'];
      delete this.nodes['C_A1'].rfRssi['P_B'];
      delete this.nodes['C_A1'].rfRssi['P_C'];
      delete this.nodes['C_A2_RX'].rfRssi['P_B'];
      delete this.nodes['C_A2_RX'].rfRssi['P_C'];
      this.logs.push(makeLog(1, 'FAULT_INJECT', 'Scenario 4: Fully detached P_A island -> Local Flash Buffer mode.', 'warn'));
      this.stepTick();
      return this.getSnapshot();
    }

    return this.getSnapshot();
  }

  public auditTopology(): TopologyAudit {
    const adj: Record<string, Set<string>> = {};
    for (const n of Object.values(this.nodes)) {
      if (n.alive) adj[n.nodeId] = new Set<string>();
    }
    for (const u of Object.keys(adj)) {
      const nu = this.nodes[u];
      for (const v of Object.keys(nu.rfRssi)) {
        if (adj[v] && this.linkOk(u, v)) {
          adj[u].add(v);
          adj[v].add(u);
        }
      }
    }

    const isolates = Object.entries(adj)
      .filter(([, nbrs]) => nbrs.size === 0)
      .map(([u]) => u)
      .sort();
    const leaves = Object.entries(adj)
      .filter(([, nbrs]) => nbrs.size === 1)
      .map(([u]) => u)
      .sort();

    const seen = new Set<string>();
    let componentCount = 0;
    for (const node of Object.keys(adj)) {
      if (seen.has(node)) continue;
      componentCount += 1;
      const q: string[] = [node];
      seen.add(node);
      while (q.length > 0) {
        const cur = q.shift()!;
        for (const nxt of adj[cur]) {
          if (!seen.has(nxt)) {
            seen.add(nxt);
            q.push(nxt);
          }
        }
      }
    }

    // Tarjan Articulation Points
    const disc: Record<string, number> = {};
    const low: Record<string, number> = {};
    const parent: Record<string, string | null> = {};
    const ap = new Set<string>();
    let timer = 0;

    const dfs = (u: string) => {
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
          if (parent[u] === null && children > 1) ap.add(u);
          if (parent[u] !== null && low[v] >= disc[u]) ap.add(u);
        } else if (v !== parent[u]) {
          low[u] = Math.min(low[u], disc[v]);
        }
      }
    };

    for (const node of Object.keys(adj)) {
      if (disc[node] === undefined) {
        parent[node] = null;
        dfs(node);
      }
    }

    return {
      isolates,
      leaves,
      componentCount,
      articulationPoints: Array.from(ap).sort(),
    };
  }

  public operationalChildren(): { count: number; total: number; ops: string[]; reached: string[] } {
    const reached = new Set<string>();
    const src = this.nodes['SRC'];
    if (src && src.alive) {
      reached.add('SRC');
      let changed = true;
      while (changed) {
        changed = false;
        for (const n of Object.values(this.nodes)) {
          if (reached.has(n.nodeId) || !n.alive || !n.uplinkParent) continue;
          if (reached.has(n.uplinkParent) && this.linkOk(n.uplinkParent, n.nodeId)) {
            reached.add(n.nodeId);
            changed = true;
          }
        }
      }
    }
    const children = Object.values(this.nodes).filter((n) => n.role.startsWith('CHILD'));
    const ops = children
      .filter((n) => reached.has(n.nodeId))
      .map((n) => n.nodeId)
      .sort();
    return {
      count: ops.length,
      total: children.length,
      ops,
      reached: Array.from(reached).sort(),
    };
  }

  public buildWireFramePreview(nodeId: string): WireFramePreview | null {
    const n = this.nodes[nodeId];
    if (!n) return null;
    const typeMap: Record<PacketType, string> = {
      PKT_HB: '0x01',
      PKT_BEACON_RX: '0x02',
      PKT_DATA_RFID: '0x03',
      PKT_ACK: '0x04',
      PKT_TOPOLOGY_UPDATE: '0x07',
      PKT_ADOPTION_BEACON: '0x08',
      PKT_REPARENT_REQ: '0x09',
      PKT_REPARENT_ACK: '0x0A',
      PKT_FENCE_DEMOTE: '0x0B',
      PKT_STATE_MIRROR: '0x0D',
      PKT_LOAD_SHED_ALERT: '0x0E',
      PKT_UPLINK_BRIDGE_REQ: '0x0F',
      PKT_UPLINK_BRIDGE_ACK: '0x10',
    };

    const flags: string[] = [];
    if (n.role === 'CHILD_RX') flags.push('FLAG_RX_ONLY_BCN');
    if (n.state === 'DEGRADED') flags.push('FLAG_DEGRADED');
    if (n.state === 'BRIDGED') flags.push('FLAG_UPLINK_BRIDGED');
    if (n.state === 'ISOLATED_LOCAL') flags.push('FLAG_ISOLATED_LOCAL');
    if (this.activeChildLoad(n.nodeId) >= LOAD_SHED_RATIO) flags.push('FLAG_LOAD_SHEDDING');
    if (flags.length === 0) flags.push('FLAG_REQ_ACK');

    const payloadLen = n.lastPacketType === 'PKT_DATA_RFID' ? 16 : 6;
    const totalBytes = 15 + payloadLen + 8 + 2;

    return {
      version: '0x04',
      type: n.lastPacketType,
      typeHex: typeMap[n.lastPacketType] ?? '0x01',
      srcId: n.nodeId,
      dstId: n.uplinkParent ?? '0xFFFF',
      origId: n.nodeId,
      epoch: n.epoch,
      seqNum: n.seqNum,
      flags,
      payloadLen,
      hmacHex: `A4 7F ${((n.numericId >> 8) & 0xff).toString(16).padStart(2, '0').toUpperCase()} ${(n.seqNum & 0xff).toString(16).padStart(2, '0').toUpperCase()} 91 C2 0E 5B`,
      crc16Hex: `0x${((0x4a2f ^ n.seqNum ^ (n.epoch << 4)) & 0xffff).toString(16).padStart(4, '0').toUpperCase()}`,
      totalBytes,
    };
  }

  public loadNodesFromSnapshot(nodes: Record<string, MeshNode>): void {
    this.nodes = {};
    for (const [k, v] of Object.entries(nodes)) {
      this.nodes[k] = {
        ...v,
        rfRssi: { ...v.rfRssi },
        brokenLinks: [...v.brokenLinks],
        cb: { ...v.cb },
      };
    }
  }

  public getSnapshot(): MeshSnapshot {
    const clonedNodes: Record<string, MeshNode> = {};
    for (const [k, v] of Object.entries(this.nodes)) {
      clonedNodes[k] = {
        ...v,
        rfRssi: { ...v.rfRssi },
        brokenLinks: [...v.brokenLinks],
        cb: { ...v.cb },
      };
    }
    const ops = this.operationalChildren();
    return {
      tick: this.tick,
      nowMs: this.tick * 1000,
      nodes: clonedNodes,
      logs: [...this.logs].slice(-80),
      audit: this.auditTopology(),
      operationalCount: ops.count,
      totalChildren: ops.total,
      operationalIds: ops.ops,
      reachedIds: ops.reached,
    };
  }
}
