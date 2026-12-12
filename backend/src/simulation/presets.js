import { NODE_ROLE, NODE_STATE } from "./constants.js";
import { DepthAwareRFIDNetwork } from "./network.js";

/**
 * Default 13-node RF Mesh Topology (>= 10 nodes, 4 depth layers L0..L3):
 * - L0 (d=0): SRC (Source)
 * - L1 (d=1): P_A, P_B, P_C (Backbone Parents)
 * - L2 (d=2): P_A_SUB, P_B_SUB (Sub-Parents), C_A1, C_A2_RX, C_B1 (L2 Children)
 * - L3 (d=3): C_SUB1, C_SUB2_RX, C_B_SUB1, C_B_SUB2_RX (L3 Leaf Children)
 */
export function buildDefaultMeshNetwork() {
  const net = new DepthAwareRFIDNetwork("default-13-node-mesh");

  // L0: Source
  net.addNode({
    nodeId: "SRC",
    label: "SRC (Gateway)",
    role: NODE_ROLE.SOURCE,
    depth: 0,
    maxChildren: 6,
    x: 450,
    y: 70,
  });

  // L1: Backbone Parents
  net.addNode({
    nodeId: "P_A",
    label: "P_A (Backbone)",
    role: NODE_ROLE.PARENT,
    uplinkParent: "SRC",
    depth: 1,
    maxChildren: 4,
    x: 200,
    y: 200,
  });
  net.addNode({
    nodeId: "P_B",
    label: "P_B (Backbone)",
    role: NODE_ROLE.PARENT,
    uplinkParent: "SRC",
    depth: 1,
    maxChildren: 4,
    x: 450,
    y: 200,
  });
  net.addNode({
    nodeId: "P_C",
    label: "P_C (Backbone)",
    role: NODE_ROLE.PARENT,
    uplinkParent: "SRC",
    depth: 1,
    maxChildren: 4,
    x: 700,
    y: 200,
  });

  // L2: Sub-Parents & Edge Children
  net.addNode({
    nodeId: "P_A_SUB",
    label: "P_A_SUB (Sub-Parent)",
    role: NODE_ROLE.PARENT,
    uplinkParent: "P_A",
    depth: 2,
    maxChildren: 4,
    x: 140,
    y: 350,
  });
  net.addNode({
    nodeId: "P_B_SUB",
    label: "P_B_SUB (Sub-Parent)",
    role: NODE_ROLE.PARENT,
    uplinkParent: "P_B",
    depth: 2,
    maxChildren: 4,
    x: 520,
    y: 350,
  });

  net.addNode({
    nodeId: "C_A1",
    label: "C_A1 (Bidir)",
    role: NODE_ROLE.CHILD_BIDIR,
    uplinkParent: "P_A",
    depth: 2,
    x: 280,
    y: 350,
  });
  net.addNode({
    nodeId: "C_A2_RX",
    label: "C_A2_RX (RX-Only)",
    role: NODE_ROLE.CHILD_RX,
    uplinkParent: "P_A",
    depth: 2,
    x: 370,
    y: 350,
  });
  net.addNode({
    nodeId: "C_B1",
    label: "C_B1 (Bidir)",
    role: NODE_ROLE.CHILD_BIDIR,
    uplinkParent: "P_B",
    depth: 2,
    x: 680,
    y: 350,
  });

  // L3: Leaf Children
  net.addNode({
    nodeId: "C_SUB1",
    label: "C_SUB1 (Bidir)",
    role: NODE_ROLE.CHILD_BIDIR,
    uplinkParent: "P_A_SUB",
    depth: 3,
    x: 80,
    y: 500,
  });
  net.addNode({
    nodeId: "C_SUB2_RX",
    label: "C_SUB2_RX (RX-Only)",
    role: NODE_ROLE.CHILD_RX,
    uplinkParent: "P_A_SUB",
    depth: 3,
    x: 200,
    y: 500,
  });
  net.addNode({
    nodeId: "C_B_SUB1",
    label: "C_B_SUB1 (Bidir)",
    role: NODE_ROLE.CHILD_BIDIR,
    uplinkParent: "P_B_SUB",
    depth: 3,
    x: 460,
    y: 500,
  });
  net.addNode({
    nodeId: "C_B_SUB2_RX",
    label: "C_B_SUB2_RX (RX-Only)",
    role: NODE_ROLE.CHILD_RX,
    uplinkParent: "P_B_SUB",
    depth: 3,
    x: 590,
    y: 500,
  });

  // Backbone RF links
  net.connectRf("SRC", "P_A", -60);
  net.connectRf("SRC", "P_B", -62);
  net.connectRf("SRC", "P_C", -65);
  net.connectRf("SRC", "P_A_SUB", -70); // Direct shortcut path to Source (passes SOURCE_MIN_RSSI_DBM = -72)
  net.connectRf("SRC", "P_B_SUB", -81); // Weak direct link (rejected by SOURCE_MIN_RSSI_DBM)

  net.connectRf("P_A", "P_B", -64);
  net.connectRf("P_B", "P_C", -66);
  net.connectRf("P_A", "P_C", -74);
  net.connectRf("P_A", "P_A_SUB", -58);
  net.connectRf("P_B", "P_A_SUB", -70);
  net.connectRf("P_B", "P_B_SUB", -57);
  net.connectRf("P_C", "P_B_SUB", -68);

  // Child links (with backup RSSI options so S(p) scoring & reparenting work)
  net.connectRf("P_A", "C_A1", -58, true);
  net.connectRf("P_B", "C_A1", -68, true);
  net.connectRf("P_C", "C_A1", -60, true);

  net.connectRf("P_A", "C_A2_RX", -55, false);
  net.connectRf("P_B", "C_A2_RX", -66, false);
  net.connectRf("P_C", "C_A2_RX", -79, false);

  net.connectRf("P_B", "C_B1", -56, true);
  net.connectRf("P_C", "C_B1", -61, true);
  net.connectRf("P_A", "C_B1", -73, true);

  net.connectRf("P_A_SUB", "C_SUB1", -52, true);
  net.connectRf("P_B", "C_SUB1", -74, true);

  net.connectRf("P_A_SUB", "C_SUB2_RX", -54, false);
  net.connectRf("P_B_SUB", "C_SUB2_RX", -77, false);

  net.connectRf("P_B_SUB", "C_B_SUB1", -53, true);
  net.connectRf("P_C", "C_B_SUB1", -71, true);

  net.connectRf("P_B_SUB", "C_B_SUB2_RX", -55, false);
  net.connectRf("P_C", "C_B_SUB2_RX", -72, false);

  return net;
}

/**
 * High-density 16-node topology for load-shedding (85%) and multi-parent failover
 */
export function buildHighDensityNetwork() {
  const net = buildDefaultMeshNetwork();
  net.name = "high-density-16-node-mesh";

  net.addNode({
    nodeId: "P_C_SUB",
    label: "P_C_SUB (Sub-Parent)",
    role: NODE_ROLE.PARENT,
    uplinkParent: "P_C",
    depth: 2,
    maxChildren: 4,
    x: 780,
    y: 350,
  });
  net.addNode({
    nodeId: "C_C1",
    label: "C_C1 (Bidir)",
    role: NODE_ROLE.CHILD_BIDIR,
    uplinkParent: "P_C_SUB",
    depth: 3,
    x: 740,
    y: 500,
  });
  net.addNode({
    nodeId: "C_C2_RX",
    label: "C_C2_RX (RX-Only)",
    role: NODE_ROLE.CHILD_RX,
    uplinkParent: "P_C_SUB",
    depth: 3,
    x: 850,
    y: 500,
  });

  net.connectRf("P_C", "P_C_SUB", -56);
  net.connectRf("P_B", "P_C_SUB", -69);
  net.connectRf("SRC", "P_C_SUB", -80);
  net.connectRf("P_C_SUB", "C_C1", -54, true);
  net.connectRf("P_B_SUB", "C_C1", -73, true);
  net.connectRf("P_C_SUB", "C_C2_RX", -55, false);
  net.connectRf("P_C", "C_C2_RX", -70, false);

  return net;
}

export const PRESETS = {
  default: {
    id: "default",
    name: "Default 13-Node Depth-Aware Mesh",
    description:
      "1 Source (L0), 3 Backbone Parents (L1), 2 Sub-Parents + 3 Children (L2), 4 Leaf Children (L3).",
    build: buildDefaultMeshNetwork,
  },
  high_density: {
    id: "high_density",
    name: "High-Density 16-Node Mesh",
    description:
      "16-node multi-tier RF mesh for testing 85% load-shedding and multi-branch failover.",
    build: buildHighDensityNetwork,
  },
};

export const SCENARIOS = {
  s1_uplink_bridge: {
    id: "s1_uplink_bridge",
    title: "1. SRC<->P_A Link Break -> Transparent Uplink Bridge + Compress",
    description:
      "Breaks SRC<->P_A link while P_A stays alive (bridges via P_B with children untouched), then heals link and runs depth compression.",
    run(net) {
      net.breakLink("SRC", "P_A");
      net.handleFailuresAndRecover(1);
      net.healLink("SRC", "P_A");
      net.compressDepth();
      return net;
    },
  },
  s2_shortcut_promote: {
    id: "s2_shortcut_promote",
    title: "2. P_A Crash -> L2 P_A_SUB Shortcuts to SRC (d=1); Orphans Use S(p)",
    description:
      "P_A crashes completely. P_A_SUB promotes directly to SRC (depth 1) keeping its L3 subtree alive, while C_A1 and C_A2_RX reparent via S(p).",
    run(net) {
      net.setNodeAlive("P_A", false, "CRASH");
      net.handleFailuresAndRecover(1);
      return net;
    },
  },
  s3_cascading_cb_reboot: {
    id: "s3_cascading_cb_reboot",
    title: "3. Cascading Multi-Stage: P_A Dead + P_B CB_OPEN -> Steer to P_C/SRC + Safe Reboot",
    description:
      "P_A dies and P_B experiences 40% packet error rate (Circuit Breaker trips OPEN). Traffic steers to P_C/SRC; then P_A reboots with epoch fencing.",
    run(net) {
      net.setNodeAlive("P_A", false, "CRASH");
      const pb = net.nodes.get("P_B");
      if (pb) pb.errorRate = 0.4;
      net.handleFailuresAndRecover(1);
      net.setNodeAlive("P_A", true, "REBOOT");
      net.handleFailuresAndRecover(2);
      return net;
    },
  },
  s4_isolated_local: {
    id: "s4_isolated_local",
    title: "4. Fully Detached P_A -> Keeps Children Alive in ISOLATED_LOCAL Buffer Mode",
    description:
      "Severs all uplinks for P_A and removes P_A_SUB shortcuts so P_A enters ISOLATED_LOCAL mode and buffers RFID events locally.",
    run(net) {
      net.breakLink("SRC", "P_A");
      net.breakLink("P_B", "P_A");
      net.breakLink("P_C", "P_A");
      const sub = net.nodes.get("P_A_SUB");
      if (sub) {
        delete sub.rfRssi["SRC"];
        delete sub.rfRssi["P_B"];
      }
      net.handleFailuresAndRecover(1);
      net.simulateRfidTraffic();
      return net;
    },
  },
};
