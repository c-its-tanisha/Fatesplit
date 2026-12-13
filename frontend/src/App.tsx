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
import { RealLifeAntennaDemo } from './components/RealLifeAntennaDemo';

const SCENARIOS: Array<{ id: ScenarioId; label: string }> = [
  { id: 'NOMINAL', label: 'Normal (13 devices)' },
  { id: 'S1_BRIDGE', label: '1. Link cut (reroute)' },
  { id: 'S2_SHORTCUT', label: '2. Parent crash (shortcut)' },
  { id: 'S3_CASCADE', label: '3. Crash + bad parent' },
  { id: 'S4_ISOLATED', label: '4. Cut-off island' },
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
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [activeScenario, setActiveScenario] = useState<ScenarioId>('NOMINAL');
  const [autoRun, setAutoRun] = useState<boolean>(false);

  // Dual-mode state
  const [mode, setMode] = useState<ConnectionMode>('LOCAL_TS');
  const [wsUrl, setWsUrl] = useState<string>('ws://localhost:8000/ws');
  const [wsStatus, setWsStatus] = useState<WsStatus>('DISCONNECTED');
  const [wsDetail, setWsDetail] = useState<string>('');
  const [contractOpen, setContractOpen] = useState<boolean>(false);
  const [antennaDemoOpen, setAntennaDemoOpen] = useState<boolean>(false);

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
      case 'set_node_metrics':
        next = eng.setNodeMetrics(cmd.nodeId, cmd.errorRate, cmd.delayPct);
        break;
      case 'add_node':
        next = eng.addNodeAutoConnect(cmd.nodeId, cmd.role, cmd.x, cmd.y);
        setSelectedNodeId(cmd.nodeId);
        break;
      case 'delete_node':
        next = eng.removeNode(cmd.nodeId);
        if (selectedNodeId === cmd.nodeId) setSelectedNodeId(null);
        break;
      case 'confirm_rx_evidence':
        next = eng.confirmRxEvidence(cmd.nodeId);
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

  const selectedNode = selectedNodeId ? snapshot.nodes[selectedNodeId] ?? null : null;
  const nodeCount = Object.keys(snapshot.nodes).length;

  const candidates = useMemo(() => {
    if (!selectedNode) return [];
    if (mode === 'LIVE_WS') {
      inspectorEngineRef.current!.loadNodesFromSnapshot(snapshot.nodes);
      return inspectorEngineRef.current!.explainCandidates(selectedNode.nodeId);
    }
    return engineRef.current!.explainCandidates(selectedNode.nodeId);
  }, [snapshot, selectedNode, mode]);

  const activeLoadRatio = useMemo(() => {
    if (!selectedNode) return 0;
    const count = Object.values(snapshot.nodes).filter(
      (n) => n.alive && n.uplinkParent === selectedNode.nodeId
    ).length;
    return count / Math.max(selectedNode.maxChildren, 1);
  }, [snapshot.nodes, selectedNode]);

  const wireFrame = useMemo(() => {
    if (!selectedNode) return null;
    if (mode === 'LIVE_WS') {
      inspectorEngineRef.current!.loadNodesFromSnapshot(snapshot.nodes);
      return inspectorEngineRef.current!.buildWireFramePreview(selectedNode.nodeId);
    }
    return engineRef.current!.buildWireFramePreview(selectedNode.nodeId);
  }, [snapshot, selectedNode, mode]);

  const opPct =
    snapshot.totalChildren > 0
      ? Math.round((snapshot.operationalCount / snapshot.totalChildren) * 100)
      : 100;

  return (
    <div className="analyzer-shell">
      {/* Top Identity & Status Header */}
      <header className="top-bezel">
        <div className="brand-block">
          <svg
            width="28"
            height="28"
            viewBox="0 0 28 28"
            fill="none"
            aria-hidden="true"
            style={{ flexShrink: 0 }}
          >
            <rect
              x="1"
              y="1"
              width="26"
              height="26"
              rx="6"
              fill="var(--panel-raised)"
              stroke="var(--border)"
            />
            <line x1="14" y1="8" x2="8.5" y2="19" stroke="var(--accent)" strokeWidth="1.6" />
            <line x1="14" y1="8" x2="19.5" y2="19" stroke="var(--accent)" strokeWidth="1.6" />
            <line x1="8.5" y1="19" x2="19.5" y2="19" stroke="var(--border)" strokeWidth="1.4" />
            <circle cx="14" cy="8" r="2.6" fill="var(--accent)" />
            <circle cx="8.5" cy="19" r="2.3" fill="var(--ok)" />
            <circle cx="19.5" cy="19" r="2.3" fill="var(--ok)" />
          </svg>
          <div>
            <div className="brand-title">FateSplit</div>
            <div className="brand-sub">RFID mesh network monitor</div>
          </div>
        </div>

        <div className="telemetry-strip">
          <div className="telem-pill">
            <span className="telem-label">Step</span>
            <span className="telem-val accent">{String(snapshot.tick).padStart(3, '0')}</span>
          </div>
          <div className="telem-pill">
            <span className="telem-label">Sim Time</span>
            <span className="telem-val">
              {Math.round((snapshot.nowMs ?? snapshot.tick * 1000) / 1000)}s
            </span>
          </div>
          <div className="telem-pill">
            <span className="telem-label">Devices</span>
            <span className="telem-val">{nodeCount}</span>
          </div>
          <div className="telem-pill">
            <span className="telem-label">Online</span>
            <span
              className={`telem-val ${
                opPct === 100 ? 'ok' : opPct >= 50 ? 'warn' : 'crit'
              }`}
            >
              {snapshot.operationalCount}/{snapshot.totalChildren} ({opPct}%)
            </span>
          </div>
          <div className="telem-pill">
            <span className="telem-label">Groups</span>
            <span
              className={`telem-val ${
                snapshot.audit.componentCount === 1 ? 'ok' : 'warn'
              }`}
            >
              {snapshot.audit.componentCount}
            </span>
          </div>
          <div
            className="telem-pill"
            title="Critical devices whose failure would split the network"
          >
            <span className="telem-label">Critical</span>
            <span className="telem-val warn">
              {snapshot.audit.articulationPoints.length}
            </span>
          </div>
        </div>

        <div className="mode-cluster">
          <div className="segmented-group">
            <button
              className={`seg-btn ${mode === 'LOCAL_TS' ? 'active' : ''}`}
              onClick={() => handleModeSwitch('LOCAL_TS')}
            >
              Local sim
            </button>
            <button
              className={`seg-btn ${mode === 'LIVE_WS' ? 'active' : ''}`}
              onClick={() => handleModeSwitch('LIVE_WS')}
            >
              Live WS
            </button>
          </div>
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
          <button className="ctrl-btn primary" onClick={() => setAntennaDemoOpen(true)}>
            5-Node RF Demo
          </button>
          <button className="ctrl-btn" onClick={() => setContractOpen(true)}>
            API contract
          </button>
        </div>
      </header>

      {/* Scenario & Transport Bar */}
      <div className="control-bar">
        <div className="scenario-group">
          <span className="bar-label">Scenarios</span>
          <div className="scenario-strip">
            {SCENARIOS.map((sc) => (
              <button
                key={sc.id}
                className={`scenario-btn ${activeScenario === sc.id ? 'active' : ''}`}
                onClick={() => dispatchCommand({ action: 'run_scenario', scenario: sc.id })}
              >
                {sc.label}
              </button>
            ))}
          </div>
        </div>

        <div className="transport-cluster">
          <button
            className="transport-btn primary"
            onClick={() => dispatchCommand({ action: 'step_tick' })}
          >
            Next step
          </button>
          <button
            className={`transport-btn ${autoRun ? 'active' : ''}`}
            onClick={() => setAutoRun((v) => !v)}
          >
            {autoRun ? 'Pause auto' : 'Auto-run'}
          </button>
          <button
            className="transport-btn"
            onClick={() => dispatchCommand({ action: 'compress_depth' })}
          >
            Shorten paths
          </button>
          <button
            className="transport-btn"
            onClick={() => dispatchCommand({ action: 'reset' })}
          >
            Reset
          </button>
        </div>
      </div>

      {/* Center RF Mesh Canvas */}
      <MeshCanvas
        snapshot={snapshot}
        selectedNodeId={selectedNode?.nodeId ?? null}
        onSelectNode={setSelectedNodeId}
        onToggleLink={(a, b) => dispatchCommand({ action: 'toggle_link', a, b })}
        onAddNode={(nodeId, role, x, y) => {
          dispatchCommand({ action: 'add_node', nodeId, role, x, y });
          setSelectedNodeId(nodeId);
        }}
      />

      {/* Right Telemetry & S(p) Inspector */}
      <InspectorPanel
        node={selectedNode}
        activeLoadRatio={activeLoadRatio}
        candidates={candidates}
        wireFrame={wireFrame}
        onToggleAlive={(nodeId) => dispatchCommand({ action: 'toggle_node', nodeId })}
        onToggleDegraded={(nodeId) => dispatchCommand({ action: 'toggle_degraded', nodeId })}
        onUpdateMetrics={(nodeId, errorRate, delayPct) =>
          dispatchCommand({ action: 'set_node_metrics', nodeId, errorRate, delayPct })
        }
        onToggleUplink={(a, b) => dispatchCommand({ action: 'toggle_link', a, b })}
        onDeleteNode={(nodeId) => {
          dispatchCommand({ action: 'delete_node', nodeId });
          if (selectedNodeId === nodeId) setSelectedNodeId(null);
        }}
        onConfirmEvidence={(nodeId) =>
          dispatchCommand({ action: 'confirm_rx_evidence', nodeId })
        }
      />

      {/* Bottom Dock: Network Health Check + Activity Log */}
      <section className="bottom-dock">
        <div className="audit-panel">
          <div className="section-hdr" style={{ marginBottom: 6 }}>
            <span className="section-title">Network health check</span>
          </div>
          <div className="audit-row">
            <span style={{ color: 'var(--text-muted)' }}>Critical devices</span>
            <span className="mono" style={{ color: 'var(--warn)', fontWeight: 600 }}>
              {snapshot.audit.articulationPoints.length > 0
                ? snapshot.audit.articulationPoints.join(', ')
                : 'None'}
            </span>
          </div>
          <div className="audit-row">
            <span style={{ color: 'var(--text-muted)' }}>Disconnected</span>
            <span
              className="mono"
              style={{
                color: snapshot.audit.isolates.length > 0 ? 'var(--fault)' : 'var(--ok)',
              }}
            >
              {snapshot.audit.isolates.length > 0
                ? snapshot.audit.isolates.join(', ')
                : 'None'}
            </span>
          </div>
          <div className="audit-row">
            <span style={{ color: 'var(--text-muted)' }}>End devices</span>
            <span className="mono" style={{ color: 'var(--text)' }}>
              {snapshot.audit.leaves.length > 0
                ? snapshot.audit.leaves.join(', ')
                : 'None'}
            </span>
          </div>
        </div>

        <div className="log-panel">
          <div className="log-header">
            <span className="section-title">Activity log</span>
            <span className="section-meta">
              {snapshot.logs.length} events
            </span>
          </div>
          <div className="log-stream">
            {[...snapshot.logs].reverse().map((entry) => (
              <div key={entry.id} className="log-line">
                <span className="log-tick">t={String(entry.tick).padStart(3, '0')}</span>
                <span className={`log-tag ${entry.severity}`}>[{entry.tag}]</span>
                <span style={{ color: 'var(--text)' }}>{entry.message}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <ContractModal open={contractOpen} onClose={() => setContractOpen(false)} />
      {antennaDemoOpen && <RealLifeAntennaDemo onClose={() => setAntennaDemoOpen(false)} />}
    </div>
  );
};

export default App;
