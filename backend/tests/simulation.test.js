import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import crypto from "node:crypto";
import { createSimulationServer } from "../src/server.js";
import {
  buildDefaultMeshNetwork,
  buildHighDensityNetwork,
  SCENARIOS,
} from "../src/simulation/presets.js";
import {
  CircuitBreaker,
  PhiAccrualMonitor,
  auditTopology,
  claimBeats,
} from "../src/simulation/monitors.js";
import { NODE_STATE } from "../src/simulation/constants.js";

test("Default topology has >= 10 nodes, 1 source, and 4 depth layers (0..3)", () => {
  const mesh = buildDefaultMeshNetwork();
  const snap = mesh.getSnapshot();

  assert.ok(snap.metrics.totalNodes >= 10, `Expected >=10 nodes, got ${snap.metrics.totalNodes}`);
  assert.equal(snap.metrics.totalNodes, 13);

  const sources = snap.nodes.filter((n) => n.role === "SOURCE");
  assert.equal(sources.length, 1);
  assert.equal(sources[0].nodeId, "SRC");
  assert.equal(sources[0].depth, 0);

  assert.ok(snap.metrics.depthDistribution[0] === 1);
  assert.ok(snap.metrics.depthDistribution[1] >= 1);
  assert.ok(snap.metrics.depthDistribution[2] >= 1);
  assert.ok(snap.metrics.depthDistribution[3] >= 1);
  assert.equal(snap.metrics.operationalChildren, snap.metrics.totalChildren);
});

test("High-density preset has 16 nodes and 100% operational children initially", () => {
  const mesh = buildHighDensityNetwork();
  const snap = mesh.getSnapshot();
  assert.equal(snap.metrics.totalNodes, 16);
  assert.equal(snap.metrics.operationalChildren, snap.metrics.totalChildren);
});

test("Scenario 1: SRC<->P_A link break -> Transparent Uplink Bridge + Depth Compress", () => {
  const mesh = buildDefaultMeshNetwork();
  mesh.breakLink("SRC", "P_A");
  mesh.handleFailuresAndRecover(1);

  const pa = mesh.nodes.get("P_A");
  assert.equal(pa.state, NODE_STATE.BRIDGED);
  assert.notEqual(pa.uplinkParent, "SRC");
  // All children remain operational
  const opsAfterBridge = mesh.operationalChildren();
  assert.equal(opsAfterBridge.operationalCount, opsAfterBridge.totalCount);

  mesh.healLink("SRC", "P_A");
  mesh.compressDepth();
  assert.equal(pa.uplinkParent, "SRC");
  assert.equal(pa.depth, 1);
  assert.equal(pa.state, NODE_STATE.NORMAL);
});

test("Scenario 2: P_A crash -> L2 P_A_SUB shortcuts to SRC (depth 1) & orphans reparent", () => {
  const mesh = buildDefaultMeshNetwork();
  SCENARIOS.s2_shortcut_promote.run(mesh);

  const sub = mesh.nodes.get("P_A_SUB");
  assert.equal(sub.uplinkParent, "SRC");
  assert.equal(sub.depth, 1);

  const ops = mesh.operationalChildren();
  assert.equal(ops.operationalCount, ops.totalCount);
});

test("Scenario 3: Cascading P_A dead + P_B CB_OPEN + P_A safe reboot with epoch fencing", () => {
  const mesh = buildDefaultMeshNetwork();
  SCENARIOS.s3_cascading_cb_reboot.run(mesh);

  const pb = mesh.nodes.get("P_B");
  assert.equal(pb.cb.state, "OPEN");
  assert.equal(pb.state, NODE_STATE.DEGRADED);

  const pa = mesh.nodes.get("P_A");
  assert.equal(pa.alive, true);
  assert.equal(pa.epoch, 2);
  assert.ok(mesh.logs.some((l) => l.type === "FENCE"));
});

test("Scenario 4: Detached P_A enters ISOLATED_LOCAL and buffers RFID traffic", () => {
  const mesh = buildDefaultMeshNetwork();
  SCENARIOS.s4_isolated_local.run(mesh);

  const pa = mesh.nodes.get("P_A");
  assert.equal(pa.state, NODE_STATE.ISOLATED_LOCAL);
  assert.ok(pa.localBufferCount >= 1);
});

test("Monitors: PhiAccrualMonitor, CircuitBreaker, auditTopology, claimBeats", () => {
  const phi = new PhiAccrualMonitor();
  assert.equal(phi.evaluate(2000).status, "WARMING_UP");
  for (let i = 0; i < 6; i++) phi.recordHeartbeat(2000 + (i % 2 ? 10 : -10));
  assert.equal(phi.evaluate(2005).status, "HEALTHY");
  assert.equal(phi.evaluate(5000).status, "DEAD");

  const cb = new CircuitBreaker(0.2, 3);
  assert.equal(cb.update(0.35, 1), "OPEN");
  assert.equal(cb.update(0.0, 4), "HALF_OPEN");
  assert.equal(cb.update(0.0, 5), "CLOSED");

  const audit = auditTopology({
    A: new Set(["B"]),
    B: new Set(["A", "C"]),
    C: new Set(["B"]),
    D: new Set(),
  });
  assert.deepEqual(audit.isolates, ["D"]);
  assert.deepEqual(audit.articulationPoints, ["B"]);
  assert.equal(audit.componentCount, 2);

  assert.equal(
    claimBeats({ epoch: 2, score: 50, nodeId: "P_B" }, { epoch: 1, score: 90, nodeId: "P_A" }),
    true
  );
  assert.equal(
    claimBeats({ epoch: 2, score: 80, nodeId: "P_B" }, { epoch: 2, score: 80, nodeId: "P_A" }),
    false
  );
});

test("Scenario 5: Custom heartbeat pinging, custom scheduled packets & stepClock", () => {
  const mesh = buildDefaultMeshNetwork();
  mesh.setHeartbeatInterval("P_A", 1000);
  mesh.setHeartbeatInterval("P_B", 2000);
  mesh.scheduleCustomPacket("C_A1", "SRC", "DATA_RFID", "TAG:E2003412", 500);
  mesh.scheduleCustomPacket("SRC", "C_A2_RX", "CUSTOM_CMD", "LED=GREEN", 1500);

  const snap = mesh.stepClock(3000, 100);
  assert.equal(snap.nowMs, 3000);
  assert.ok(snap.stats.hbDelivered >= 3);
  assert.ok(snap.stats.customDelivered >= 6);
  assert.equal(snap.stats.customDropped, 0);

  // Verify SOURCE_MIN_RSSI_DBM (-72 dBm) blocks P_B_SUB (-81 dBm) from attaching directly to SRC
  assert.equal(mesh.scoreCandidateParent("P_B_SUB", "SRC"), null);
  assert.ok(mesh.scoreCandidateParent("P_A_SUB", "SRC") !== null);
});

test("P_A >25% error reroutes P_A_SUB directly to SRC, and 100% error disconnects P_A", () => {
  const mesh = buildDefaultMeshNetwork();
  mesh.nodes.get("P_A").errorRate = 0.25;
  mesh.handleFailuresAndRecover(1);

  assert.equal(mesh.nodes.get("P_A").cb.state, "OPEN");
  assert.equal(mesh.nodes.get("P_A_SUB").uplinkParent, "SRC");
  assert.equal(mesh.nodes.get("P_A_SUB").depth, 1);
  assert.notEqual(mesh.nodes.get("C_A1").uplinkParent, "P_A");
  assert.notEqual(mesh.nodes.get("C_A2_RX").uplinkParent, "P_A");

  mesh.nodes.get("P_A").errorRate = 1.0;
  mesh.handleFailuresAndRecover(2);
  assert.equal(mesh.nodes.get("P_A").alive, false);
  assert.equal(mesh.nodes.get("P_A").state, "DEAD");
  assert.equal(mesh.nodes.get("P_A").uplinkParent, null);
});

test("Delay thresholds: >30% reroutes 50% of traffic, >=70% and 100% reroute 100%", () => {
  const mesh = buildDefaultMeshNetwork();
  const pa = mesh.nodes.get("P_A");

  // Initially P_A has 3 dependents: C_A1, C_A2_RX, P_A_SUB
  assert.equal(mesh.directChildCount("P_A"), 3);

  // At 35% delay (>30%, <70%): 50% (ceil(3*0.5) = 2) rerouted, 1 remains
  pa.customDelayPct = 35;
  mesh.handleFailuresAndRecover(1);
  assert.equal(mesh.directChildCount("P_A"), 1);

  // At 70% delay: 100% rerouted (0 remain on P_A)
  pa.customDelayPct = 70;
  mesh.handleFailuresAndRecover(2);
  assert.equal(mesh.directChildCount("P_A"), 0);
  assert.equal(mesh.nodes.get("P_A_SUB").uplinkParent, "SRC");

  // Reset and test 100% delay directly: 100% rerouted
  const mesh2 = buildDefaultMeshNetwork();
  mesh2.nodes.get("P_A").customDelayPct = 100;
  mesh2.handleFailuresAndRecover(1);
  assert.equal(mesh2.directChildCount("P_A"), 0);
});

test("REST API & WebSocket server integration", async (t) => {
  const server = createSimulationServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // 1. Health check
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.status, "ok");
  assert.equal(health.nodeCount, 13);

  // 2. Step simulation
  const stepRes = await fetch(`${baseUrl}/api/simulation/step`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ generateTraffic: true }),
  });
  assert.equal(stepRes.status, 200);
  const stepData = await stepRes.json();
  assert.equal(stepData.tick, 1);
  assert.ok(stepData.metrics.deliveredTagCount >= 1);

  // 3. Candidate scores S(p)
  const scoresRes = await fetch(`${baseUrl}/api/nodes/C_A1/scores`);
  assert.equal(scoresRes.status, 200);
  const scoresData = await scoresRes.json();
  assert.ok(scoresData.candidates.length >= 3);

  // 4. Add a new node
  const addRes = await fetch(`${baseUrl}/api/nodes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      nodeId: "C_NEW",
      role: "CHILD_BIDIR",
      uplinkParent: "P_C",
      links: [{ targetId: "P_C", rssiDbm: -60 }],
    }),
  });
  assert.equal(addRes.status, 201);
  const addData = await addRes.json();
  assert.equal(addData.snapshot.metrics.totalNodes, 14);

  // 5. Custom errorRate & delayPct via PATCH /api/nodes/:id causes model reaction
  const customRes = await fetch(`${baseUrl}/api/nodes/P_A`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ errorRate: 0.45, delayPct: 80 }),
  });
  assert.equal(customRes.status, 200);
  const customData = await customRes.json();
  const paCustom = customData.nodes.find((n) => n.nodeId === "P_A");
  const subAfterDelay = customData.nodes.find((n) => n.nodeId === "P_A_SUB");
  assert.equal(paCustom.delayPct, 80);
  assert.equal(paCustom.phi.status, "DEAD");
  assert.equal(subAfterDelay.uplinkParent, "SRC");
  assert.equal(subAfterDelay.depth, 1);

  // 6. Run scenario via API
  const scenRes = await fetch(`${baseUrl}/api/scenarios/s2_shortcut_promote/run`, {
    method: "POST",
  });
  assert.equal(scenRes.status, 200);
  const scenData = await scenRes.json();
  const subNode = scenData.nodes.find((n) => n.nodeId === "P_A_SUB");
  assert.equal(subNode.uplinkParent, "SRC");
  assert.equal(subNode.depth, 1);

  // 6. WebSocket handshake & initial SNAPSHOT frame
  const wsPayload = await new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      const key = crypto.randomBytes(16).toString("base64");
      socket.write(
        [
          "GET /ws HTTP/1.1",
          `Host: 127.0.0.1:${port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${key}`,
          "Sec-WebSocket-Version: 13",
          "",
          "",
        ].join("\r\n")
      );
    });

    let buf = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const headerEnd = buf.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const frame = buf.subarray(headerEnd + 4);
      if (frame.length < 2) return;
      let len = frame[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (frame.length < 4) return;
        len = frame.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (frame.length < 10) return;
        len = Number(frame.readBigUInt64BE(2));
        offset = 10;
      }
      if (frame.length < offset + len) return;
      const text = frame.subarray(offset, offset + len).toString("utf8");
      socket.destroy();
      resolve(JSON.parse(text));
    });
    socket.on("error", reject);
  });

  assert.equal(wsPayload.type, "SNAPSHOT");
  assert.equal(wsPayload.data.metrics.totalNodes, 13);
});
