/**
 * Protocol & v4 Depth-Aware RF Mesh Simulator Constants
 * Mirrors rfid_mesh_protocol.h & network_simulator.py
 */

export const MAX_DEPTH = 3;
export const RSSI_MIN_DBM = -85.0;
export const SOURCE_MIN_RSSI_DBM = -72.0;
export const HYSTERESIS_MARGIN = 15.0;
export const HYSTERESIS_CONSECUTIVE_BEACONS = 3;
export const LOAD_SHED_RATIO = 0.85;
export const DEFAULT_HB_INTERVAL_MS = 2000;
export const HB_JITTER_MS = 150;
export const BEACON_INTERVAL_MS = 1000;
export const CHILD_WATCHDOG_MS = 12000;
export const HB_MISS_THRESHOLD = 3;
export const PHI_DEGRADED_THRESHOLD = 3.0;
export const PHI_DEAD_THRESHOLD = 8.0;
export const CB_ERROR_THRESHOLD = 0.20;
export const CB_ERROR_WINDOW_MS = 10000;
export const CB_RECOVERY_DELAY_MS = 30000;
export const DEPTH_COMPRESS_INTERVAL_MS = 60000;
export const MIN_RECOMMENDED_NODES = 10;

export const NODE_ROLE = Object.freeze({
  SOURCE: "SOURCE",
  PARENT: "PARENT",
  CHILD_BIDIR: "CHILD_BIDIR",
  CHILD_RX: "CHILD_RX",
});

export const NODE_STATE = Object.freeze({
  NORMAL: "NORMAL",
  DEGRADED: "DEGRADED",
  DEAD: "DEAD",
  BRIDGED: "BRIDGED",
  ISOLATED_LOCAL: "ISOLATED_LOCAL",
  ORPHANED: "ORPHANED",
  ORPHAN_RECOVERY: "ORPHAN_RECOVERY",
  UNCONFIRMED: "UNCONFIRMED",
  UNKNOWN: "UNKNOWN",
  FENCED: "FENCED",
  REBOOTED: "REBOOTED",
});

export const CB_STATE = Object.freeze({
  CLOSED: "CLOSED",
  OPEN: "OPEN",
  HALF_OPEN: "HALF_OPEN",
});

export const PKT_TYPE = Object.freeze({
  PKT_HB: 0x01,
  PKT_BEACON_RX: 0x02,
  PKT_DATA_RFID: 0x03,
  PKT_ACK: 0x04,
  PKT_PING_REQ: 0x05,
  PKT_PING_RESP: 0x06,
  PKT_TOPOLOGY_UPDATE: 0x07,
  PKT_ADOPTION_BEACON: 0x08,
  PKT_REPARENT_REQ: 0x09,
  PKT_REPARENT_ACK: 0x0a,
  PKT_FENCE_DEMOTE: 0x0b,
  PKT_ALERT: 0x0c,
  PKT_STATE_MIRROR: 0x0d,
  PKT_LOAD_SHED_ALERT: 0x0e,
  PKT_UPLINK_BRIDGE_REQ: 0x0f,
  PKT_UPLINK_BRIDGE_ACK: 0x10,
});

export const DEPTH_BONUS_MAP = Object.freeze({
  0: 100.0,
  1: 80.0,
  2: 55.0,
  3: 30.0,
});

export function depthBonus(depth) {
  return DEPTH_BONUS_MAP[depth] ?? 10.0;
}

export function normalizeRssi(rssiDbm) {
  // Maps -90 dBm -> 0, -50 dBm -> 100 (clamped)
  return Math.max(0.0, Math.min(100.0, (rssiDbm + 90.0) * 2.5));
}

/**
 * Complementary error function erfc(x) using Abramowitz & Stegun 7.1.26
 * Max error ~1.5e-7, sufficient for Phi Accrual normal tail probability.
 */
export function erfc(x) {
  const z = Math.abs(x);
  const t = 1.0 / (1.0 + 0.3275911 * z);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t);
  const res = poly * Math.exp(-z * z);
  return x >= 0 ? res : 2.0 - res;
}
