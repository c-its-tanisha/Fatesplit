# RFID-MESH v4 // Spectrum & Tree Analyzer

Frontend visualization & fault-injection console for the **Fault-Tolerant Wireless RFID Network Simulator (v4)**.

## Quick Start (VS Code)

1. Open this folder (`rfid-mesh-viz`) in VS Code (or copy it into your shared hackathon repo as `frontend/`).
2. Install dependencies and start the dev server:
   ```bash
   npm install
   npm run dev
   ```
3. Open `http://localhost:5173`.

## Features

- **13-Node Depth-Tiered RF Mesh (`L0` → `L3`)**: Visualizes `SRC` (L0), backbone parents (`P_A`, `P_B`, `P_C` at L1), edge relays (`P_A_SUB`, `P_B_SUB` at L2), and `CHILD_BIDIR` / `CHILD_RX` leaf nodes.
- **Precision RF Spectrum Analyzer Aesthetic**: Warm obsidian (`#0B0D0F`), 1px CAD hairlines, monospace telemetry, animated RF uplink vectors, and Tarjan Articulation Point (`AP`) badges.
- **Interactive Fault Injection**:
  - Click any **node** to inspect its `S(p)` Parent Stability Score breakdown (`0.35·LinkQ + 0.30·DepthBonus + 0.20·LoadHeadroom + 0.15·Stability`), `+15` hysteresis margin, hard-gate rejections, and 15-byte `rfid_mesh_protocol.h` wire frame.
  - Kill/Reboot nodes (`BOOT_SYNC` epoch fencing), trip Circuit Breakers (`40%` error rate), or click any **RF link** on the canvas to sever/heal it.
- **Dual-Mode Engine**: Runs a faithful TypeScript port of `DepthAwareRFIDNetwork` locally (`LOCAL TS SIM`), or connects to your friend's Python FastAPI WebSocket server (`LIVE WS` at `ws://localhost:8000/ws/mesh`). Click **API Contract** in the top bar for the exact JSON/WebSocket schema.
