# RF Mesh Simulation Backend (v4)

Backend simulation server for the **Depth-Aware Fault-Tolerant Wireless RFID Mesh Topology (v4)**, built for real-time frontend integration over REST + WebSocket.

## Features Implemented
- **Minimum 10+ Node Multi-Layer RF Mesh**:
  - Default topology (`default`): **13 nodes** across 4 depth layers (`L0` Source → `L1` Backbone Parents → `L2` Sub-Parents & Edge Children → `L3` Leaf Children).
  - High-density preset (`high_density`): **16 nodes** across 4 depth layers.
- **Lesser-Depth-Preferred Parent Selection (`S(p)`)**:
  - `S(p) = 0.35 * LinkQuality + 0.30 * DepthBonus + 0.20 * LoadHeadroom + 0.15 * Stability`
  - Hard gates: `MAX_DEPTH = 3`, `RSSI > -85 dBm`, `CB != OPEN`, loop prevention, and `85%` load-shedding cap.
  - `preferShallow` sorting for parent-tier shortcut promotion & depth compression.
- **Fault Tolerance & Self-Healing**:
  - **Shortcut Promotion**: L2 parent promotes directly to `SRC` (`depth = 1`) when L1 parent dies and `SRC` is in range.
  - **Transparent Uplink Bridge**: When `SRC <-> Parent` link breaks while the parent is alive, it bridges via a peer parent without disturbing its children.
  - **Isolated Local Buffering**: Cut-off parents keep their subtree alive and buffer RFID tag reads locally.
  - **Phi Accrual Gray-Failure Detector** + **Adaptive Circuit Breaker** (`CLOSED` / `OPEN` / `HALF_OPEN`).
  - **Epoch Fencing** on node reboot (`REBOOTED`) + **Background Depth Compression**.
  - **Structural Topology Audit**: Isolates, leaves, connected components (BFS), and Tarjan's articulation points.

## Quick Start

```powershell
# Run automated tests
npm.cmd test

# Start backend server (default port 8000)
npm.cmd start
```

Server endpoints:
- HTTP REST API: `http://localhost:8000/api/...`
- WebSocket stream: `ws://localhost:8000/ws`

## REST & WebSocket API for Frontend

### WebSocket (`ws://localhost:8000/ws`)
On connect and on every simulation tick or fault injection, the server broadcasts:
```json
{
  "type": "SNAPSHOT",
  "autoRunning": false,
  "autoIntervalMs": 1500,
  "data": {
    "name": "default-13-node-mesh",
    "tick": 0,
    "metrics": {
      "totalNodes": 13,
      "aliveNodes": 13,
      "operationalChildren": 7,
      "totalChildren": 7,
      "operationalRatio": 1,
      "averageDepth": 2.17,
      "depthDistribution": { "0": 1, "1": 3, "2": 5, "3": 4, "other": 0 },
      "bridgedParents": 0,
      "isolatedParents": 0,
      "deliveredTagCount": 0
    },
    "audit": {
      "isolates": [],
      "leaves": [],
      "componentCount": 1,
      "articulationPoints": []
    },
    "nodes": [ ... ],
    "edges": [ ... ],
    "logs": [ ... ],
    "recentPackets": [ ... ],
    "recentRfidEvents": [ ... ]
  }
}
```

### REST Endpoints
| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Server health, tick, node count, WS client count |
| `GET` | `/api/simulation` | Current full topology snapshot |
| `GET` | `/api/presets` | List available topology presets (`default`, `high_density`) |
| `POST` | `/api/simulation/reset` | Reset topology (`{ "preset": "default" \| "high_density" }`) |
| `POST` | `/api/simulation/step` | Advance simulation by 1 tick (`{ "runCompress"?: bool, "generateTraffic"?: bool }`) |
| `POST` | `/api/simulation/auto` | Start/stop auto-tick loop (`{ "running": bool, "intervalMs"?: number }`) |
| `GET` | `/api/scenarios` | List the 4 cascading fault-tolerance scenarios |
| `POST` | `/api/scenarios/:id/run` | Reset & run scenario (`s1_uplink_bridge`, `s2_shortcut_promote`, `s3_cascading_cb_reboot`, `s4_isolated_local`) |
| `POST` | `/api/nodes` | Add a new node (`{ nodeId, role, uplinkParent?, maxChildren?, x?, y?, links? }`) |
| `PATCH` | `/api/nodes/:id` | Mutate node (`{ alive?, mode?: "CRASH"\|"REBOOT", errorRate?, pdr?, flapCount?, maxChildren?, x?, y? }`) |
| `DELETE` | `/api/nodes/:id` | Remove a non-SOURCE node |
| `GET` | `/api/nodes/:id/scores` | Inspect `S(p)` candidate parent scores & hard-gate eligibility for node `:id` |
| `POST` | `/api/links` | Connect/update RF link (`{ a, b, rssiDbm?, bidirectional? }`) |
| `POST` | `/api/links/break` | Simulate RF link outage (`{ a, b, bidirectional?, autoRecover? }`) |
| `POST` | `/api/links/heal` | Restore RF link (`{ a, b, bidirectional?, autoCompress? }`) |
