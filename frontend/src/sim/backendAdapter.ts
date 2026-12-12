import { MeshSnapshot, ScenarioId } from '../types/mesh';

export type ConnectionMode = 'LOCAL_TS' | 'LIVE_WS';
export type WsStatus = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'ERROR';

export type BackendCommand =
  | { action: 'reset' }
  | { action: 'step_tick' }
  | { action: 'compress_depth' }
  | { action: 'run_scenario'; scenario: ScenarioId }
  | { action: 'toggle_node'; nodeId: string }
  | { action: 'toggle_degraded'; nodeId: string }
  | { action: 'toggle_link'; a: string; b: string };

export class MeshBackendAdapter {
  private ws: WebSocket | null = null;

  public connect(
    url: string,
    onSnapshot: (snap: MeshSnapshot) => void,
    onStatus: (status: WsStatus, detail?: string) => void
  ): void {
    this.disconnect();
    onStatus('CONNECTING');
    try {
      const socket = new WebSocket(url);
      this.ws = socket;

      socket.onopen = () => {
        onStatus('CONNECTED', url);
      };

      socket.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(ev.data) as MeshSnapshot;
          if (parsed && parsed.nodes && typeof parsed.tick === 'number') {
            onSnapshot(parsed);
          }
        } catch {
          // Ignore malformed frames
        }
      };

      socket.onerror = () => {
        onStatus('ERROR', 'WebSocket handshake failed. Ensure Python FastAPI WS server is running.');
      };

      socket.onclose = () => {
        onStatus('DISCONNECTED');
      };
    } catch (err) {
      onStatus('ERROR', err instanceof Error ? err.message : 'Invalid WebSocket URL');
    }
  }

  public sendCommand(cmd: BackendCommand): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(cmd));
      return true;
    }
    return false;
  }

  public disconnect(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}

export const BACKEND_WS_CONTRACT = `# FastAPI WebSocket Adapter for network_simulator.py
# Install: pip install fastapi uvicorn
# Run:     uvicorn ws_server:app --host 0.0.0.0 --port 8000

@app.websocket("/ws/mesh")
async def mesh_ws(ws: WebSocket):
    await ws.accept()
    await ws.send_json(serialize_snapshot(net))
    while True:
        cmd = await ws.receive_json()
        # cmd["action"] in:
        #   "reset" | "step_tick" | "compress_depth"
        #   "run_scenario" (scenario: S1_BRIDGE..S4_ISOLATED)
        #   "toggle_node" (nodeId)
        #   "toggle_degraded" (nodeId)
        #   "toggle_link" (a, b)
        apply_command(net, cmd)
        await ws.send_json(serialize_snapshot(net))

# Expected JSON Snapshot Shape:
# {
#   "tick": 1,
#   "nodes": { "SRC": { "nodeId": "SRC", "role": "SOURCE", "depth": 0, ... } },
#   "logs": [{ "id": "...", "tick": 1, "tag": "UPLINK_BRIDGE", "message": "...", "severity": "warn" }],
#   "audit": { "isolates": [], "leaves": [...], "componentCount": 1, "articulationPoints": ["P_A"] },
#   "operationalCount": 7, "totalChildren": 7,
#   "operationalIds": [...], "reachedIds": [...]
# }`;
