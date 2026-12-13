import http from "node:http";
import { pathToFileURL } from "node:url";
import { NODE_ROLE } from "./simulation/constants.js";
import { PRESETS, SCENARIOS, buildDefaultMeshNetwork } from "./simulation/presets.js";
import { WebSocketHub } from "./ws.js";

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(body);
}

export function createSimulationServer() {
  let network = buildDefaultMeshNetwork();
  const wsHub = new WebSocketHub();
  let autoTimer = null;
  let autoIntervalMs = 1500;

  function broadcastState() {
    const snapshot = network.getSnapshot();
    wsHub.broadcast({
      type: "SNAPSHOT",
      autoRunning: autoTimer !== null,
      autoIntervalMs,
      data: snapshot,
    });
    return snapshot;
  }

  function stopAuto() {
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
  }

  function startAuto(intervalMs = 1500) {
    stopAuto();
    autoIntervalMs = Math.max(250, Math.min(10000, Number(intervalMs) || 1500));
    autoTimer = setInterval(() => {
      network.stepTick();
      broadcastState();
    }, autoIntervalMs);
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      res.end();
      return;
    }

    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;

    try {
      // Health check
      if (req.method === "GET" && pathname === "/api/health") {
        return sendJson(res, 200, {
          status: "ok",
          tick: network.tick,
          nodeCount: network.nodes.size,
          wsClients: wsHub.clients.size,
          autoRunning: autoTimer !== null,
        });
      }

      // Get full simulation snapshot
      if (req.method === "GET" && pathname === "/api/simulation") {
        return sendJson(res, 200, {
          autoRunning: autoTimer !== null,
          autoIntervalMs,
          ...network.getSnapshot(),
        });
      }

      // List presets
      if (req.method === "GET" && pathname === "/api/presets") {
        const list = Object.values(PRESETS).map(({ id, name, description }) => ({
          id,
          name,
          description,
        }));
        return sendJson(res, 200, { presets: list });
      }

      // Reset simulation
      if (req.method === "POST" && pathname === "/api/simulation/reset") {
        const body = await readJsonBody(req);
        const presetId = body.preset || "default";
        const preset = PRESETS[presetId];
        if (!preset) {
          return sendJson(res, 404, { error: `Unknown preset: ${presetId}` });
        }
        stopAuto();
        network = preset.build();
        const snapshot = broadcastState();
        return sendJson(res, 200, { autoRunning: false, ...snapshot });
      }

      // Step simulation by 1 tick
      if (req.method === "POST" && pathname === "/api/simulation/step") {
        const body = await readJsonBody(req);
        network.stepTick({
          runCompress: Boolean(body.runCompress),
          generateTraffic: body.generateTraffic !== false,
        });
        const snapshot = broadcastState();
        return sendJson(res, 200, { autoRunning: autoTimer !== null, ...snapshot });
      }

      // Advance simulation clock in milliseconds (Scenario 5: custom HB & packet streams)
      if (req.method === "POST" && pathname === "/api/simulation/clock") {
        const body = await readJsonBody(req);
        const totalMs = Math.max(100, Math.min(30000, Number(body.totalMs) || 1000));
        const dtMs = Math.max(50, Math.min(1000, Number(body.dtMs) || 100));
        network.stepClock(totalMs, dtMs);
        const snapshot = broadcastState();
        return sendJson(res, 200, { autoRunning: autoTimer !== null, ...snapshot });
      }

      // Set custom heartbeat interval for a node
      const hbMatch = pathname.match(/^\/api\/nodes\/([^/]+)\/heartbeat$/);
      if (req.method === "POST" && hbMatch) {
        const nodeId = decodeURIComponent(hbMatch[1]);
        const body = await readJsonBody(req);
        const node = network.setHeartbeatInterval(nodeId, Number(body.intervalMs) || 2000);
        if (!node) return sendJson(res, 404, { error: `Unknown node: ${nodeId}` });
        const snapshot = broadcastState();
        return sendJson(res, 200, { node: node.toJSON(network), ...snapshot });
      }

      // Schedule periodic custom packet stream
      if (req.method === "POST" && pathname === "/api/packets/schedule") {
        const body = await readJsonBody(req);
        if (!body.srcId || !body.dstId) {
          return sendJson(res, 400, { error: "srcId and dstId are required" });
        }
        const sched = network.scheduleCustomPacket(
          body.srcId,
          body.dstId,
          body.pktType || "DATA_RFID",
          body.payload || "",
          Number(body.intervalMs) || 1000
        );
        const snapshot = broadcastState();
        return sendJson(res, 201, { schedule: sched, ...snapshot });
      }

      // Send a single custom packet immediately
      if (req.method === "POST" && pathname === "/api/packets/send") {
        const body = await readJsonBody(req);
        if (!body.srcId || !body.dstId) {
          return sendJson(res, 400, { error: "srcId and dstId are required" });
        }
        const delivered = network.sendPacket(
          body.srcId,
          body.dstId,
          body.pktType || "CUSTOM_CMD",
          body.payload || ""
        );
        const snapshot = broadcastState();
        return sendJson(res, 200, { delivered, ...snapshot });
      }

      // Auto-tick control
      if (req.method === "POST" && pathname === "/api/simulation/auto") {
        const body = await readJsonBody(req);
        if (body.running) {
          startAuto(body.intervalMs);
        } else {
          stopAuto();
        }
        const snapshot = broadcastState();
        return sendJson(res, 200, {
          autoRunning: autoTimer !== null,
          autoIntervalMs,
          ...snapshot,
        });
      }

      // List scenarios
      if (req.method === "GET" && pathname === "/api/scenarios") {
        const list = Object.values(SCENARIOS).map(({ id, title, description }) => ({
          id,
          title,
          description,
        }));
        return sendJson(res, 200, { scenarios: list });
      }

      // Run a preset scenario
      const scenarioMatch = pathname.match(/^\/api\/scenarios\/([^/]+)\/run$/);
      if (req.method === "POST" && scenarioMatch) {
        const scenarioId = decodeURIComponent(scenarioMatch[1]);
        const scenario = SCENARIOS[scenarioId];
        if (!scenario) {
          return sendJson(res, 404, { error: `Unknown scenario: ${scenarioId}` });
        }
        stopAuto();
        network = buildDefaultMeshNetwork();
        scenario.run(network);
        const snapshot = broadcastState();
        return sendJson(res, 200, {
          scenario: { id: scenario.id, title: scenario.title },
          autoRunning: false,
          ...snapshot,
        });
      }

      // Add a node
      if (req.method === "POST" && pathname === "/api/nodes") {
        const body = await readJsonBody(req);
        if (!body.nodeId || !body.role) {
          return sendJson(res, 400, { error: "nodeId and role are required" });
        }
        if (!Object.values(NODE_ROLE).includes(body.role)) {
          return sendJson(res, 400, { error: `Invalid role: ${body.role}` });
        }
        if (network.nodes.has(body.nodeId)) {
          return sendJson(res, 409, { error: `Node ${body.nodeId} already exists` });
        }
        let node;
        if (body.autoConnect || !Array.isArray(body.links)) {
          node = network.addNodeAutoConnect({
            nodeId: body.nodeId,
            role: body.role,
            x: body.x ?? null,
            y: body.y ?? null,
            maxChildren: body.maxChildren ?? 4,
          });
        } else {
          const parentNode = body.uplinkParent
            ? network.nodes.get(body.uplinkParent)
            : null;
          const depth =
            body.depth ?? (parentNode ? parentNode.depth + 1 : body.role === "SOURCE" ? 0 : 1);

          node = network.addNode({
            nodeId: body.nodeId,
            label: body.label || body.nodeId,
            role: body.role,
            uplinkParent: body.uplinkParent ?? null,
            depth,
            maxChildren: body.maxChildren ?? 4,
            x: body.x ?? null,
            y: body.y ?? null,
          });

          for (const link of body.links) {
            if (network.nodes.has(link.targetId)) {
              network.connectRf(
                link.targetId,
                node.nodeId,
                link.rssiDbm ?? -65,
                link.bidirectional ?? node.role !== NODE_ROLE.CHILD_RX
              );
            }
          }
          network.syncSubparentRoles();
        }
        const snapshot = broadcastState();
        return sendJson(res, 201, { node: node.toJSON(network), ...snapshot });
      }

      // Node candidate S(p) scores
      const scoreMatch = pathname.match(/^\/api\/nodes\/([^/]+)\/scores$/);
      if (req.method === "GET" && scoreMatch) {
        const nodeId = decodeURIComponent(scoreMatch[1]);
        if (!network.nodes.has(nodeId)) {
          return sendJson(res, 404, { error: `Unknown node: ${nodeId}` });
        }
        return sendJson(res, 200, {
          nodeId,
          candidates: network.getCandidateScores(nodeId),
        });
      }

      // Update or delete a node
      const nodeMatch = pathname.match(/^\/api\/nodes\/([^/]+)$/);
      if (nodeMatch) {
        const nodeId = decodeURIComponent(nodeMatch[1]);
        const node = network.nodes.get(nodeId);
        if (!node) {
          return sendJson(res, 404, { error: `Unknown node: ${nodeId}` });
        }

        if (req.method === "PATCH") {
          const body = await readJsonBody(req);
          if (typeof body.alive === "boolean") {
            network.setNodeAlive(nodeId, body.alive, body.mode || (body.alive ? "REBOOT" : "CRASH"));
          }
          if (typeof body.errorRate === "number") {
            node.errorRate = Math.max(0, Math.min(1, body.errorRate));
            if (typeof body.pdr !== "number") {
              node.pdr = Math.max(0.05, Math.round((1 - node.errorRate) * 100) / 100);
            }
            if (node.errorRate <= 0.2 && node.cb.state !== "CLOSED") {
              node.cb.state = "CLOSED";
              if (node.state === "DEGRADED") node.state = "NORMAL";
            }
          }
          if (body.delayPct === null) {
            node.customDelayPct = null;
          } else if (typeof body.delayPct === "number") {
            node.customDelayPct = Math.max(0, Math.min(100, Math.round(body.delayPct)));
          }
          if (typeof body.pdr === "number") {
            node.pdr = Math.max(0, Math.min(1, body.pdr));
          }
          if (typeof body.flapCount === "number") {
            node.flapCount = Math.max(0, body.flapCount);
          }
          if (typeof body.maxChildren === "number") {
            node.maxChildren = Math.max(1, body.maxChildren);
          }
          if (typeof body.x === "number") node.x = body.x;
          if (typeof body.y === "number") node.y = body.y;
          if (typeof body.independentEvidence === "boolean") {
            node.independentEvidence = body.independentEvidence;
            node.parentClassification = body.independentEvidence ? "CONFIRMED" : "UNCONFIRMED";
            if (body.independentEvidence && node.state === "UNKNOWN") {
              node.state = "NORMAL";
              node.lastAction = "EVIDENCE CONFIRMED";
            }
          }

          if (body.autoRecover !== false) {
            network.handleFailuresAndRecover();
          }
          const snapshot = broadcastState();
          return sendJson(res, 200, { node: node.toJSON(network), ...snapshot });
        }

        if (req.method === "DELETE") {
          if (node.role === NODE_ROLE.SOURCE) {
            return sendJson(res, 400, { error: "Cannot delete SOURCE node" });
          }
          network.removeNode(nodeId);
          network.handleFailuresAndRecover();
          const snapshot = broadcastState();
          return sendJson(res, 200, { deleted: nodeId, ...snapshot });
        }
      }

      // Connect or update RF link
      if (req.method === "POST" && pathname === "/api/links") {
        const body = await readJsonBody(req);
        if (!body.a || !body.b) {
          return sendJson(res, 400, { error: "a and b node IDs are required" });
        }
        network.connectRf(
          body.a,
          body.b,
          body.rssiDbm ?? -65,
          body.bidirectional !== false
        );
        const snapshot = broadcastState();
        return sendJson(res, 200, snapshot);
      }

      // Break RF link
      if (req.method === "POST" && pathname === "/api/links/break") {
        const body = await readJsonBody(req);
        if (!body.a || !body.b) {
          return sendJson(res, 400, { error: "a and b node IDs are required" });
        }
        network.breakLink(body.a, body.b, body.bidirectional !== false);
        if (body.autoRecover !== false) {
          network.handleFailuresAndRecover();
        }
        const snapshot = broadcastState();
        return sendJson(res, 200, snapshot);
      }

      // Heal RF link
      if (req.method === "POST" && pathname === "/api/links/heal") {
        const body = await readJsonBody(req);
        if (!body.a || !body.b) {
          return sendJson(res, 400, { error: "a and b node IDs are required" });
        }
        network.healLink(body.a, body.b, body.bidirectional !== false);
        if (body.autoCompress !== false) {
          network.compressDepth();
        }
        const snapshot = broadcastState();
        return sendJson(res, 200, snapshot);
      }

      return sendJson(res, 404, { error: `Route not found: ${req.method} ${pathname}` });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || "Bad request" });
    }
  });

  server.on("upgrade", (req, socket) => {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (url.pathname === "/ws") {
      wsHub.handleUpgrade(req, socket);
      // Send initial snapshot immediately upon WebSocket connection
      const latestClient = Array.from(wsHub.clients).at(-1);
      if (latestClient) {
        wsHub.sendTo(latestClient, {
          type: "SNAPSHOT",
          autoRunning: autoTimer !== null,
          autoIntervalMs,
          data: network.getSnapshot(),
        });
      }
    } else {
      socket.destroy();
    }
  });

  server.on("close", () => {
    stopAuto();
  });

  return server;
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const PORT = Number(process.env.PORT) || 8000;
  const server = createSimulationServer();
  server.listen(PORT, "0.0.0.0", () => {
    console.log(
      `RF Mesh Simulation Backend listening on http://localhost:${PORT} (WS: ws://localhost:${PORT}/ws)`
    );
  });
}
