export type NodeRole = 'SOURCE' | 'PARENT' | 'CHILD_BIDIR' | 'CHILD_RX';

export type NodeState =
  | 'NORMAL'
  | 'DEGRADED'
  | 'DEAD'
  | 'BRIDGED'
  | 'ISOLATED_LOCAL'
  | 'ORPHANED'
  | 'ORPHAN_RECOVERY'
  | 'UNCONFIRMED'
  | 'UNKNOWN'
  | 'REBOOTED'
  | 'FENCED';

export type CircuitBreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export type PhiStatus = 'WARMING_UP' | 'HEALTHY' | 'DEGRADED' | 'DEAD';

export type PacketType =
  | 'PKT_HB'
  | 'PKT_BEACON_RX'
  | 'PKT_DATA_RFID'
  | 'PKT_ACK'
  | 'PKT_TOPOLOGY_UPDATE'
  | 'PKT_ADOPTION_BEACON'
  | 'PKT_REPARENT_REQ'
  | 'PKT_REPARENT_ACK'
  | 'PKT_FENCE_DEMOTE'
  | 'PKT_STATE_MIRROR'
  | 'PKT_LOAD_SHED_ALERT'
  | 'PKT_UPLINK_BRIDGE_REQ'
  | 'PKT_UPLINK_BRIDGE_ACK';

export interface CircuitBreakerModel {
  state: CircuitBreakerState;
  errorThreshold: number;
  cooldownTicks: number;
  openSince: number;
}

export interface MeshNode {
  nodeId: string;
  numericId: number;
  role: NodeRole;
  uplinkParent: string | null;
  depth: number;
  alive: boolean;
  txEnabled: boolean;
  epoch: number;
  seqNum: number;
  maxChildren: number;
  rfRssi: Record<string, number>;
  brokenLinks: string[];
  state: NodeState;
  errorRate: number;
  delayPct?: number;
  customDelayPct?: number | null;
  flapCount: number;
  pdr: number;
  phiValue: number;
  phiStatus: PhiStatus;
  cb: CircuitBreakerModel;
  localBufferCount: number;
  lastPacketType: PacketType;
  lastAction?: string;
  adoptionBeaconActive?: boolean;
  parentClassification?: 'UNCONFIRMED' | 'CONFIRMED';
  independentEvidence?: boolean;
  timing?: {
    hbIntervalMs: number;
    hbJitterMs: number;
    hbMissCount: number;
    hbMissThreshold: number;
    beaconIntervalMs: number;
    lastBeaconMs: number;
    watchdogRemainingMs: number;
    watchdogTimeoutMs: number;
    hysteresisCandidateId: string | null;
    hysteresisStreak: number;
    hysteresisRequired: number;
  };
  /** Normalized 0..100 horizontal anchor hint for deterministic CAD layout */
  xHint: number;
}

export interface CandidateScore {
  candId: string;
  candDepth: number;
  eligible: boolean;
  rejectReason?: string;
  score: number;
  linkQ: number;
  depthBonus: number;
  loadHeadroom: number;
  stability: number;
  rssiDbm: number;
  isCurrent: boolean;
  beatsHysteresis: boolean;
}

export interface TopologyAudit {
  isolates: string[];
  leaves: string[];
  componentCount: number;
  articulationPoints: string[];
}

export type LogTag =
  | 'CB_OPEN'
  | 'SHORTCUT_PROMOTE'
  | 'UPLINK_BRIDGE'
  | 'ISOLATED_LOCAL'
  | 'CHILD_REPARENT'
  | 'ORPHANED'
  | 'DEPTH_COMPRESS'
  | 'FENCE'
  | 'FAULT_INJECT'
  | 'SYSTEM';

export interface LogEntry {
  id: string;
  tick: number;
  tag: LogTag;
  message: string;
  severity: 'info' | 'ok' | 'warn' | 'crit';
}

export interface WireFramePreview {
  version: string;
  type: PacketType;
  typeHex: string;
  srcId: string;
  dstId: string;
  origId: string;
  epoch: number;
  seqNum: number;
  flags: string[];
  payloadLen: number;
  hmacHex: string;
  crc16Hex: string;
  totalBytes: number;
}

export interface MeshSnapshot {
  tick: number;
  nowMs?: number;
  nodes: Record<string, MeshNode>;
  logs: LogEntry[];
  audit: TopologyAudit;
  operationalCount: number;
  totalChildren: number;
  operationalIds: string[];
  reachedIds: string[];
}

export type ScenarioId = 'NOMINAL' | 'S1_BRIDGE' | 'S2_SHORTCUT' | 'S3_CASCADE' | 'S4_ISOLATED';
