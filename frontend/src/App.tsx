import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DepthAwareRFIDEngine } from './sim/engine';
import {
  BackendCommand,
  ConnectionMode,
  MeshBackendAdapter,
  WsStatus,
} from './sim/backendAdapter';
import { MeshSnapshot, ScenarioId } from './types/mesh';
import { MeshCanvas } from './components/MeshCanvas';
import { InspectorPanel } from './components/InspectorPanel';
import { ContractModal } from './components/ContractModal';

const SCENARIOS: Array<{ id: ScenarioId; label: string }> = [
  { id: 'NOMINAL', label: 'Nominal (13 Nodes)' },
  { id: 'S1_BRIDGE', label: '1. Uplink Bridge' },
  { id: 'S2_SHORTCUT', label: '2. Shortcut Promote' },
  { id: 'S3_CASCADE', label: '3. Cascade CB + Fence' },
  { id: 'S4_ISOLATED', label: '4. Isolated Buffer' },
];

export const App: React.FC = () => {
  const engineRef = useRef<DepthAwareRFIDEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new DepthAwareRFIDEngine();
  }

  const inspectorEngineRef = useRef<DepthAwareRFIDEngine | null>(null);
  if (!inspectorEngineRef.current) {
    inspectorEngineRef.current = new DepthAwareRFIDEngine();
  }

  const adapterRef = useRef<MeshBackendAdapter | null>(null);
  if (!adapterRef.current) {
    adapterRef.current = new MeshBackendAdapter();
  }

  const [snapshot, setSnapshot] = useState<MeshSnapshot>(() =>
    engineRef.current!.getSnapshot()
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string>('P_A_SUB');
  const [activeScenario, setActiveScenario] = useState<ScenarioId>('NOMINAL');
  const [autoRun, setAutoRun] = useState<boolean>(false);

  // Dual-mode state
  const [mode, setMode] = useState<ConnectionMode>('LOCAL_TS');
  const [wsUrl, setWsUrl] = useState<string>('ws://localhost:8000/ws');
  const [wsStatus, setWsStatus] = useState<WsStatus>('DISCONNECTED');
  const [wsDetail, setWsDetail] = useState<string>('');
  const [contractOpen, setContractOpen] = useState<boolean>(false);

  const dispatchCommand = (cmd: BackendCommand) => {
    if (cmd.action === 'run_scenario') {
      setActiveScenario(cmd.scenario);
    } else if (cmd.action === 'reset') {
      setActiveScenario('NOMINAL');
    }

    if (mode === 'LIVE_WS') {
      void adapterRef.current!.sendRestCommand(cmd, snapshot).then((next) => {
        if (next) setSnapshot(next);
      });
      return;
    }

    const eng = engineRef.current!;
    let next: MeshSnapshot;
    switch (cmd.action) {
      case 'reset':
        next = eng.resetNominal();
        break;
      case 'step_tick':
        next = eng.stepTick();
        break;
      case 'compress_depth':
        next = eng.compressDepth();
        break;
      case 'run_scenario':
        next = eng.runScenario(cmd.scenario);
        break;
      case 'toggle_node':
        next = eng.toggleNodeAlive(cmd.nodeId);
        break;
      case 'toggle_degraded':
        next = eng.toggleNodeDegraded(cmd.nodeId);
        break;
      case 'toggle_link':
        next = eng.toggleLinkBroken(cmd.a, cmd.b);
        break;
    }
    setSnapshot(next);
  };

  const dispatchRef = useRef(dispatchCommand);
  dispatchRef.current = dispatchCommand;

  useEffect(() => {
    if (!autoRun) return;
    const id = window.setInterval(() => {
      dispatchRef.current({ action: 'step_tick' });
    }, 1200);
    return () => window.clearInterval(id);
  }, [autoRun]);

  useEffect(() => {
    return () => {
      adapterRef.current?.disconnect();
    };
  }, []);

  const handleModeSwitch = (nextMode: ConnectionMode) => {
    setMode(nextMode);
    if (nextMode === 'LOCAL_TS') {
      adapterRef.current?.disconnect();
      setWsStatus('DISCONNECTED');
      setSnapshot(engineRef.current!.getSnapshot());
    } else {
      adapterRef.current!.connect(
        wsUrl,
        (snap) => setSnapshot(snap),
        (st, detail) => {
          setWsStatus(st);
          setWsDetail(detail ?? '');
        }
      );
    }
  };

  const selectedNode = snapshot.nodes[selectedNodeId] ?? snapshot.nodes['SRC'];
  const nodeCount = Object.keys(snapshot.nodes).length;

  const candidates = useMemo(() => {
    if (mode === 'LIVE_WS') {
      inspectorEngineRef.current!.loadNodesFromSnapshot(snapshot.nodes);
      return inspectorEngineRef.current!.explainCandidates(selectedNode.nodeId);
    }
    return engineRef.current!.explainCandidates(selectedNode.nodeId);
  }, [snapshot, selectedNode.nodeId, mode]);

  const activeLoadRatio = useMemo(() => {
    const count = Object.values(snapshot.nodes).filter(
      (n) => n.alive && n.uplinkParent === selectedNode.nodeId
    ).length;
    return count / Math.max(selectedNode.maxChildren, 1);
  }, [snapshot.nodes, selectedNode]);

  const wireFrame = useMemo(() => {
    if (mode === 'LIVE_WS') {
      inspectorEngineRef.current!.loadNodesFromSnapshot(snapshot.nodes);
      return inspectorEngineRef.current!.buildWireFramePreview(selectedNode.nodeId);
    }
    return engineRef.current!.buildWireFramePreview(selectedNode.nodeId);
  }, [snapshot, selectedNode.nodeId, mode]);

  const opPct =
    snapshot.totalChildren > 0
      ? Math.round((snapshot.operationalCount / snapshot.totalChildren) * 100)
      : 100;

  return (
    <div className="analyzer-shell">
      {/* Top Instrument Bezel */}
      <header className="top-bezel">
        <div className="brand-block">
          <div className="brand-mark">RF</div>
          <div>
            <div className="brand-title">RFID-MESH v4 // SPECTRUM &amp; TREE ANALYZER</div>
            <div className="brand-sub">
              DEPTH-AWARE ACTIVE-ACTIVE · S(p) HYSTERESIS · ZERO DUMMY NODES
            </div>
          </div>
        </div>

        <div className="telemetry-strip">
          <div className="telem-pill">
            <span className="telem-label">Tick</span>
            <span className="telem-val cyan">{String(snapshot.tick).padStart(3, '0')}</span>
          </div>
          <div className="telem-pill">
            <span className="telem-label">Nodes</span>
            <span className="telem-val">{nodeCount}</span>
          </div>
          <div className="telem-pill">
            <span className="telem-label">Ops Children</span>
            <span
              className={`telem-val ${
                opPct === 100 ? 'ok' : opPct >= 50 ? 'warn' : 'crit'
              }`}
            >
              {snapshot.operationalCount}/{snapshot.totalChildren} ({opPct}%)
            </span>
          </div>
          <div className="telem-pill">
            <span className="telem-label">Components</span>
            <span
              className={`telem-val ${
                snapshot.audit.componentCount === 1 ? 'ok' : 'warn'
              }`}
            >
              {snapshot.audit.componentCount}
            </span>
          </div>
          <div className="telem-pill">
            <span className="telem-label">Articulation Pts</span>
            <span className="telem-val warn">
              {snapshot.audit.articulationPoints.length}
            </span>
          </div>
        </div>

        <div className="mode-cluster">
          <button
            className={`seg-btn ${mode === 'LOCAL_TS' ? 'active' : ''}`}
            onClick={() => handleModeSwitch('LOCAL_TS')}
          >
            LOCAL TS SIM
          </button>
          <button
            className={`seg-btn ${mode === 'LIVE_WS' ? 'active' : ''}`}
            onClick={() => handleModeSwitch('LIVE_WS')}
          >
            LIVE WS
          </button>
          {mode === 'LIVE_WS' && (
            <>
              <input
                className="ws-input"
                value={wsUrl}
                onChange={(e) => setWsUrl(e.target.value)}
                placeholder="ws://localhost:8000/ws"
                title={wsDetail || 'Fatesplit Node.js WebSocket endpoint'}
              />
              <span
                className={`led ${
                  wsStatus === 'CONNECTED'
                    ? 'ok'
                    : wsStatus === 'CONNECTING'
                    ? 'warn'
                    : wsStatus === 'ERROR'
                    ? 'crit'
                    : 'muted'
                }`}
                title={`WS: ${wsStatus}${wsDetail ? ` — ${wsDetail}` : ''}`}
              />
            </>
          )}
          <button className="seg-btn" onClick={() => setContractOpen(true)}>
            API Contract
          </button>
        </div>
      </header>

      {/* Scenario & Control Bar */}
      <div className="control-bar">
        <div className="scenario-group">
          <span className="bar-label">Scenarios</span>
          {SCENARIOS.map((sc) => (
            <button
              key={sc.id}
              className={`ctrl-btn ${activeScenario === sc.id ? 'active' : ''}`}
              onClick={() => dispatchCommand({ action: 'run_scenario', scenario: sc.id })}
            >
              {sc.label}
            </button>
          ))}
        </div>

        <div className="action-group">
          <button
            className="ctrl-btn primary"
            onClick={() => dispatchCommand({ action: 'step_tick' })}
          >
            Step Tick
          </button>
          <button
            className={`ctrl-btn ${autoRun ? 'active' : ''}`}
            onClick={() => setAutoRun((v) => !v)}
          >
            {autoRun ? 'Pause Auto' : 'Auto-Run'}
          </button>
          <button
            className="ctrl-btn"
            onClick={() => dispatchCommand({ action: 'compress_depth' })}
          >
            Compress Depth
          </button>
          <button
            className="ctrl-btn"
            onClick={() => dispatchCommand({ action: 'reset' })}
          >
            Reset
          </button>
        </div>
      </div>

      {/* Center RF Mesh Canvas */}
      <MeshCanvas
        snapshot={snapshot}
        selectedNodeId={selectedNode.nodeId}
        onSelectNode={setSelectedNodeId}
        onToggleLink={(a, b) => dispatchCommand({ action: 'toggle_link', a, b })}
      />

      {/* Right Telemetry & S(p) Inspector */}
      <InspectorPanel
        node={selectedNode}
        activeLoadRatio={activeLoadRatio}
        candidates={candidates}
        wireFrame={wireFrame}
        onToggleAlive={(nodeId) => dispatchCommand({ action: 'toggle_node', nodeId })}
        onToggleDegraded={(nodeId) => dispatchCommand({ action: 'toggle_degraded', nodeId })}
        onToggleUplink={(a, b) => dispatchCommand({ action: 'toggle_link', a, b })}
      />

      {/* Bottom Dock: Structural Audit + Protocol Event Stream */}
      <section className="bottom-dock">
        <div className="audit-panel">
          <div className="section-hdr" style={{ marginBottom: 6 }}>
            <span className="section-title">STRUCTURAL AUDIT (TARJAN + BFS)</span>
          </div>
          <div className="mono" style={{ fontSize: 10.5, display: 'grid', gap: 4 }}>
            <div>
              <span style={{ color: 'var(--text-muted)' }}>ARTICULATION: </span>
              <span style={{ color: 'var(--amber)' }}>
                {snapshot.audit.articulationPoints.length > 0
                  ? snapshot.audit.articulationPoints.join(', ')
                  : 'NONE'}
              </span>
            </div>
            <div>
              <span style={{ color: 'var(--text-muted)' }}>ISOLATES: </span>
              <span
                style={{
                  color:
                    snapshot.audit.isolates.length > 0
                      ? 'var(--crimson)'
                      : 'var(--emerald)',
                }}
              >
                {snapshot.audit.isolates.length > 0
                  ? snapshot.audit.isolates.join(', ')
                  : 'NONE'}
              </span>
            </div>
            <div>
              <span style={{ color: 'var(--text-muted)' }}>LEAVES: </span>
              <span style={{ color: 'var(--text-secondary)' }}>
                {snapshot.audit.leaves.join(', ') || 'NONE'}
              </span>
            </div>
          </div>
        </div>

        <div className="log-panel">
          <div className="log-header">
            <span className="section-title">PROTOCOL EVENT STREAM</span>
            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
              CLICK ANY NODE OR RF LINK TO INJECT FAULTS
            </span>
          </div>
          <div className="log-stream">
            {[...snapshot.logs].reverse().map((entry) => (
              <div key={entry.id} className="log-line">
                <span className="log-tick">t={String(entry.tick).padStart(3, '0')}</span>
                <span className={`log-tag ${entry.severity}`}>[{entry.tag}]</span>
                <span style={{ color: 'var(--text-primary)' }}>{entry.message}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <ContractModal open={contractOpen} onClose={() => setContractOpen(false)} />
    </div>
  );
};

export default App;
