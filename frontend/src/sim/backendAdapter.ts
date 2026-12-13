import {
  LogEntry,
  LogTag,
  MeshNode,
  MeshSnapshot,
  NodeRole,
  NodeState,
  PacketType,
  ScenarioId,
} from '../types/mesh';

export type ConnectionMode = 'LOCAL_TS' | 'LIVE_WS';
export type WsStatus = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'ERROR';

export type BackendCommand =
  | { action: 'reset' }
  | { action: 'step_tick' }
  | { action: 'compress_depth' }
  | { action: 'run_scenario'; scenario: ScenarioId }
  | { action: 'toggle_node'; nodeId: string }
  | { action: 'toggle_degraded'; nodeId: string }
  | { action: 'set_node_metrics'; nodeId: string; errorRate: number; delayPct: number | null }
  | { action: 'add_node'; nodeId: string; role: 'CHILD_BIDIR' | 'CHILD_RX'; x: number; y: number }
  | { action: 'delete_node'; nodeId: string }
  | { action: 'confirm_rx_evidence'; nodeId: string }
  | { action: 'toggle_link'; a: string; b: string };

interface BackendNodeRaw {
  nodeId: string;
  role: NodeRole;
  uplinkParent: string | null;
  depth: number;
  alive: boolean;
  txEnabled: boolean;
  epoch: number;
  maxChildren: number;
  x?: number;
  state: string;
  errorRate: number;
  delayPct?: number;
  customDelayPct?: number | null;
  flapCount: number;
  pdr: number;
  cb?: {
    state: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
    errorThreshold: number;
    cooldownTicks: number;
    openSince: number;
  };
  phi?: {
    status: 'WARMING_UP' | 'HEALTHY' | 'DEGRADED' | 'DEAD';
    phi: number;
  };
  localBufferCount?: number;
  lastAction?: string;
  adoptionBeaconActive?: boolean;
  parentClassification?: 'UNCONFIRMED' | 'CONFIRMED';
  independentEvidence?: boolean;
  timing?: MeshNode['timing'];
  rfRssi?: Record<string, number>;
  brokenLinks?: string[];
}

interface BackendLogRaw {
  id?: string;
  tick: number;
  type: string;
  nodeId?: string;
  message: string;
}

interface BackendSnapshotData {
  tick: number;
  nowMs?: number;
  nodes: BackendNodeRaw[];
  logs?: BackendLogRaw[];
  audit?: {
    isolates: string[];
    leaves: string[];
    componentCount: number;
    articulationPoints: string[];
  };
  operational?: {
    operationalCount: number;
    totalCount: number;
    operationalIds: string[];
    reachableNodeIds: string[];
  };
  metrics?: {
    operationalChildren: number;
    totalChildren: number;
  };
}

const SCENARIO_TO_BACKEND: Record<ScenarioId, string | null> = {
  NOMINAL: null,
  S1_BRIDGE: 's1_uplink_bridge',
  S2_SHORTCUT: 's2_shortcut_promote',
  S3_CASCADE: 's3_cascading_cb_reboot',
  S4_ISOLATED: 's4_isolated_local',
};

function mapLogTag(rawType: string): { tag: LogTag; severity: LogEntry['severity'] } {
  const t = rawType.toUpperCase();
  if (t.includes('CB_OPEN')) return { tag: 'CB_OPEN', severity: 'warn' };
  if (t.includes('SHORTCUT')) return { tag: 'SHORTCUT_PROMOTE', severity: 'ok' };
  if (t.includes('BRIDGE')) return { tag: 'UPLINK_BRIDGE', severity: 'warn' };
  if (t.includes('ISOLATED')) return { tag: 'ISOLATED_LOCAL', severity: 'warn' };
  if (t.includes('REPARENT')) return { tag: 'CHILD_REPARENT', severity: 'ok' };
  if (t.includes('ORPHAN')) return { tag: 'ORPHANED', severity: 'crit' };
  if (t.includes('COMPRESS')) return { tag: 'DEPTH_COMPRESS', severity: 'ok' };
  if (t.includes('FENCE') || t.includes('REBOOT')) return { tag: 'FENCE', severity: 'info' };
  if (t.includes('FAULT') || t.includes('CRASH') || t.includes('BREAK'))
    return { tag: 'FAULT_INJECT', severity: 'crit' };
  return { tag: 'SYSTEM', severity: 'info' };
}

function normalizeSnapshot(raw: BackendSnapshotData): MeshSnapshot {
  const nodesMap: Record<string, MeshNode> = {};

  // Compute deterministic xHint per depth tier from backend nodes
  const byDepth: Record<number, BackendNodeRaw[]> = {};
  for (const n of raw.nodes) {
    const d = Math.max(0, Math.min(3, n.depth));
    if (!byDepth[d]) byDepth[d] = [];
    byDepth[d].push(n);
  }

  for (const [idx, n] of raw.nodes.entries()) {
    const d = Math.max(0, Math.min(3, n.depth));
    const tier = byDepth[d] ?? [n];
    const posInTier = tier.findIndex((x) => x.nodeId === n.nodeId);
    const autoX =
      tier.length <= 1 ? 50 : 6 + (posInTier / (tier.length - 1)) * 88;
    const xHint =
      typeof n.x === 'number'
        ? n.x <= 100
          ? n.x
          : Math.max(4, Math.min(96, (n.x / 1000) * 100))
        : autoX;

    const lastPacketType: PacketType =
      n.role === 'CHILD_RX'
        ? 'PKT_BEACON_RX'
        : n.role === 'SOURCE'
        ? 'PKT_TOPOLOGY_UPDATE'
        : n.state === 'BRIDGED'
        ? 'PKT_UPLINK_BRIDGE_REQ'
        : 'PKT_HB';

    nodesMap[n.nodeId] = {
      nodeId: n.nodeId,
      numericId: n.nodeId === 'SRC' ? 0x0001 : 0x0100 + idx,
      role: n.role,
      uplinkParent: n.uplinkParent ?? null,
      depth: n.depth,
      alive: n.alive,
      txEnabled: n.txEnabled,
      epoch: n.epoch,
      seqNum: raw.tick + 100,
      maxChildren: n.maxChildren,
      rfRssi: n.rfRssi ?? {},
      brokenLinks: n.brokenLinks ?? [],
      state: (n.state as NodeState) ?? 'NORMAL',
      errorRate: n.errorRate ?? 0,
      delayPct:
        n.delayPct ??
        (n.alive
          ? Math.min(
              100,
              n.depth * 12 +
                (n.state === 'BRIDGED' ? 15 : 0) +
                Math.round((n.errorRate ?? 0) * 40)
            )
          : 100),
      customDelayPct: n.customDelayPct ?? null,
      flapCount: n.flapCount ?? 0,
      pdr: n.pdr ?? 1,
      phiValue: n.phi?.phi ?? 0.42,
      phiStatus: n.phi?.status ?? 'HEALTHY',
      cb: n.cb ?? {
        state: 'CLOSED',
        errorThreshold: 0.2,
        cooldownTicks: 3,
        openSince: 0,
      },
      localBufferCount: n.localBufferCount ?? 0,
      lastPacketType,
      lastAction: n.lastAction,
      adoptionBeaconActive: n.adoptionBeaconActive ?? false,
      parentClassification: n.parentClassification,
      independentEvidence: n.independentEvidence,
      timing: n.timing,
      xHint,
    };
  }

  const logs: LogEntry[] = (raw.logs ?? []).map((l, i) => {
    const mapped = mapLogTag(l.type || 'SYSTEM');
    return {
      id: l.id ?? `${l.tick}-${i}`,
      tick: l.tick,
      tag: mapped.tag,
      message: l.nodeId ? `[${l.nodeId}] ${l.message}` : l.message,
      severity: mapped.severity,
    };
  });

  return {
    tick: raw.tick,
    nowMs: raw.nowMs ?? (raw.tick ?? 0) * 1000,
    nodes: nodesMap,
    logs,
    audit: raw.audit ?? {
      isolates: [],
      leaves: [],
      componentCount: 1,
      articulationPoints: [],
    },
    operationalCount:
      raw.operational?.operationalCount ?? raw.metrics?.operationalChildren ?? 0,
    totalChildren:
      raw.operational?.totalCount ?? raw.metrics?.totalChildren ?? 0,
    operationalIds: raw.operational?.operationalIds ?? [],
    reachedIds: raw.operational?.reachableNodeIds ?? [],
  };
}

export function wsUrlToHttpBase(wsUrl: string): string {
  try {
    const u = new URL(wsUrl);
    const proto = u.protocol === 'wss:' ? 'https:' : 'http:';
    return `${proto}//${u.host}`;
  } catch {
    return 'http://localhost:8000';
  }
}

export class MeshBackendAdapter {
  private ws: WebSocket | null = null;
  private httpBase = 'http://localhost:8000';

  public connect(
    wsUrl: string,
    onSnapshot: (snap: MeshSnapshot) => void,
    onStatus: (status: WsStatus, detail?: string) => void
  ): void {
    this.disconnect();
    this.httpBase = wsUrlToHttpBase(wsUrl);
    onStatus('CONNECTING');
    try {
      const socket = new WebSocket(wsUrl);
      this.ws = socket;

      socket.onopen = () => {
        onStatus('CONNECTED', wsUrl);
      };

      socket.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as {
            type?: string;
            data?: BackendSnapshotData;
          };
          const payload = msg.data ?? (msg as unknown as BackendSnapshotData);
          if (payload && Array.isArray(payload.nodes)) {
            onSnapshot(normalizeSnapshot(payload));
          }
        } catch {
          // Ignore malformed frames
        }
      };

      socket.onerror = () => {
        onStatus(
          'ERROR',
          `Cannot reach ${wsUrl}. Run "npm.cmd start" inside backend/ first.`
        );
      };

      socket.onclose = () => {
        onStatus('DISCONNECTED');
      };
    } catch (err) {
      onStatus('ERROR', err instanceof Error ? err.message : 'Invalid WebSocket URL');
    }
  }

  public async sendRestCommand(
    cmd: BackendCommand,
    currentSnapshot: MeshSnapshot
  ): Promise<MeshSnapshot | null> {
    const post = async (path: string, body: unknown = {}) => {
      const res = await fetch(`${this.httpBase}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as BackendSnapshotData;
      return Array.isArray(data.nodes) ? normalizeSnapshot(data) : null;
    };

    const patch = async (path: string, body: unknown) => {
      const res = await fetch(`${this.httpBase}${path}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as BackendSnapshotData;
      return Array.isArray(data.nodes) ? normalizeSnapshot(data) : null;
    };

    switch (cmd.action) {
      case 'reset':
        return post('/api/simulation/reset', { preset: 'default' });
      case 'step_tick':
        return post('/api/simulation/step', { generateTraffic: true });
      case 'compress_depth':
        return post('/api/simulation/step', { runCompress: true });
      case 'run_scenario': {
        const scenarioKey = SCENARIO_TO_BACKEND[cmd.scenario];
        if (!scenarioKey) {
          return post('/api/simulation/reset', { preset: 'default' });
        }
        return post(`/api/scenarios/${scenarioKey}/run`, {});
      }
      case 'toggle_node': {
        const node = currentSnapshot.nodes[cmd.nodeId];
        if (!node) return null;
        return patch(`/api/nodes/${encodeURIComponent(cmd.nodeId)}`, {
          alive: !node.alive,
          mode: node.alive ? 'CRASH' : 'REBOOT',
        });
      }
      case 'toggle_degraded': {
        const node = currentSnapshot.nodes[cmd.nodeId];
        if (!node) return null;
        const nextErr = node.errorRate > 0.2 ? 0.0 : 0.4;
        return patch(`/api/nodes/${encodeURIComponent(cmd.nodeId)}`, {
          errorRate: nextErr,
          pdr: nextErr > 0.2 ? 0.6 : 1.0,
        });
      }
      case 'set_node_metrics': {
        return patch(`/api/nodes/${encodeURIComponent(cmd.nodeId)}`, {
          errorRate: cmd.errorRate,
          delayPct: cmd.delayPct,
        });
      }
      case 'add_node': {
        return post('/api/nodes', {
          nodeId: cmd.nodeId,
          role: cmd.role,
          x: cmd.x,
          y: cmd.y,
          autoConnect: true,
        });
      }
      case 'delete_node': {
        const res = await fetch(
          `${this.httpBase}/api/nodes/${encodeURIComponent(cmd.nodeId)}`,
          { method: 'DELETE' }
        );
        if (!res.ok) return null;
        const data = (await res.json()) as BackendSnapshotData;
        return Array.isArray(data.nodes) ? normalizeSnapshot(data) : null;
      }
      case 'confirm_rx_evidence': {
        return patch(`/api/nodes/${encodeURIComponent(cmd.nodeId)}`, {
          independentEvidence: true,
        });
      }
      case 'toggle_link': {
        const na = currentSnapshot.nodes[cmd.a];
        const nb = currentSnapshot.nodes[cmd.b];
        const broken = Boolean(
          na?.brokenLinks.includes(cmd.b) || nb?.brokenLinks.includes(cmd.a)
        );
        return post(broken ? '/api/links/heal' : '/api/links/break', {
          a: cmd.a,
          b: cmd.b,
          bidirectional: true,
        });
      }
    }
  }

  public disconnect(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}

export const BACKEND_WS_CONTRACT = `# Wired to Fatesplit Node.js Backend (backend/src/server.js)
# Start backend:
#   cd backend
#   npm.cmd start
#
# Endpoints used by LIVE WS mode:
#   WebSocket : ws://localhost:8000/ws   (receives { type: "SNAPSHOT", data: ... })
#   REST API  : http://localhost:8000/api/...
#     POST  /api/simulation/reset
#     POST  /api/simulation/step
#     POST  /api/scenarios/:id/run
#     PATCH /api/nodes/:id
#     POST  /api/links/break | /api/links/heal`;
