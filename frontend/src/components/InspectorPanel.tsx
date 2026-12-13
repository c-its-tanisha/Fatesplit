import React from 'react';
import { CandidateScore, MeshNode, WireFramePreview } from '../types/mesh';

interface InspectorPanelProps {
  node: MeshNode | null;
  activeLoadRatio: number;
  candidates: CandidateScore[];
  wireFrame: WireFramePreview | null;
  onToggleAlive: (nodeId: string) => void;
  onToggleDegraded: (nodeId: string) => void;
  onUpdateMetrics: (nodeId: string, errorRate: number, delayPct: number | null) => void;
  onToggleUplink: (a: string, b: string) => void;
  onDeleteNode?: (nodeId: string) => void;
  onConfirmEvidence?: (nodeId: string) => void;
}

function formatStateLabel(state: string): string {
  switch (state) {
    case 'NORMAL':
      return 'Healthy';
    case 'DEGRADED':
      return 'Unstable';
    case 'DEAD':
      return 'Offline';
    case 'BRIDGED':
      return 'Rerouted';
    case 'ISOLATED_LOCAL':
      return 'Saving locally';
    case 'ORPHANED':
      return 'No parent';
    case 'REBOOTED':
      return 'Restarting';
    case 'FENCED':
      return 'Syncing';
    default:
      return state
        .toLowerCase()
        .replace(/_/g, ' ')
        .replace(/^\w/, (c) => c.toUpperCase());
  }
}

function formatRoleLabel(role: string): string {
  switch (role) {
    case 'SOURCE':
      return 'Main hub';
    case 'PARENT':
      return 'Relay parent';
    case 'CHILD_BIDIR':
      return 'Send & receive';
    case 'CHILD_RX':
      return 'Receive only';
    default:
      return role;
  }
}

function formatBreakerLabel(state: string): string {
  switch (state) {
    case 'CLOSED':
      return 'Allowing';
    case 'OPEN':
      return 'Paused';
    case 'HALF_OPEN':
      return 'Testing';
    default:
      return state;
  }
}

function formatRejectReason(reason?: string): string {
  if (!reason) return 'Unavailable';
  if (reason === 'NODE_DEAD') return 'Offline';
  if (reason === 'CB_OPEN') return 'Paused (errors)';
  if (reason.startsWith('DEPTH>=')) return 'Too far from hub';
  if (reason === 'LOOP_DETECTED') return 'Would cause loop';
  if (reason === 'LINK_BROKEN' || reason === 'UPLINK_BROKEN') return 'Link cut';
  if (reason.startsWith('RSSI')) return 'Signal too weak';
  if (reason.startsWith('LOAD')) return 'Too full (85%+)';
  return reason;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  node,
  activeLoadRatio,
  candidates,
  wireFrame,
  onToggleAlive,
  onToggleDegraded,
  onUpdateMetrics,
  onToggleUplink,
  onDeleteNode,
  onConfirmEvidence,
}) => {
  if (!node) {
    return (
      <aside className="inspector-pane">
        <div className="pane-section">
          <div className="inspector-node-title">Device details</div>
          <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 8, lineHeight: 1.55 }}>
            Click any device on the map to see how healthy it is, which parent it connects through,
            and what backup paths it can use if something fails.
          </p>
          <p style={{ color: 'var(--text-muted)', fontSize: 12.5, marginTop: 10, lineHeight: 1.55 }}>
            Tip: hover over any line to cut or restore that connection with the scissor tool.
          </p>
        </div>
      </aside>
    );
  }

  const errPct = node.alive ? Math.round(node.errorRate * 100) : 100;
  const effDelayPct =
    node.delayPct ??
    (node.alive
      ? Math.min(
          100,
          node.depth * 12 +
            (node.state === 'BRIDGED' ? 15 : 0) +
            Math.round(node.errorRate * 40)
        )
      : 100);
  const isCustomDelay = node.customDelayPct !== null && node.customDelayPct !== undefined;
  const loadPct = Math.round(activeLoadRatio * 100);
  const loadColor =
    loadPct >= 85 ? 'var(--fault)' : loadPct >= 65 ? 'var(--warn)' : 'var(--ok)';

  const statusDotColor =
    !node.alive || node.state === 'DEAD' || node.state === 'ORPHANED'
      ? 'var(--fault)'
      : node.state === 'BRIDGED' || node.state === 'DEGRADED' || node.state === 'ISOLATED_LOCAL'
      ? 'var(--warn)'
      : 'var(--ok)';

  const phiDotColor =
    node.phiStatus === 'DEAD'
      ? 'var(--fault)'
      : node.phiStatus === 'DEGRADED'
      ? 'var(--warn)'
      : 'var(--ok)';

  const cbDotColor =
    node.cb.state === 'OPEN'
      ? 'var(--fault)'
      : node.cb.state === 'HALF_OPEN'
      ? 'var(--warn)'
      : 'var(--ok)';

  const pdrDotColor =
    node.pdr < 0.7 ? 'var(--fault)' : node.pdr < 0.9 ? 'var(--warn)' : 'var(--ok)';

  const uplinkBroken =
    node.uplinkParent !== null &&
    (node.brokenLinks.includes(node.uplinkParent) || false);

  return (
    <aside className="inspector-pane">
      {/* Header: Large name, muted mono address, plain-English status pill */}
      <div className="pane-section">
        <div className="section-hdr" style={{ alignItems: 'flex-start', marginBottom: 10 }}>
          <div>
            <div className="inspector-node-title">{node.nodeId}</div>
            <div className="inspector-addr">
              ID 0x{node.numericId.toString(16).padStart(4, '0').toUpperCase()}
            </div>
          </div>
          <span className="status-pill">
            <span className="status-dot" style={{ background: statusDotColor }} />
            <span>{formatStateLabel(node.state)}</span>
          </span>
        </div>

        {node.role !== 'SOURCE' && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              className={`ctrl-btn ${node.alive ? 'danger' : 'primary'}`}
              onClick={() => onToggleAlive(node.nodeId)}
            >
              {node.alive ? 'Simulate crash' : 'Restart device'}
            </button>
            {node.role === 'PARENT' && node.alive && (
              <button
                className={`ctrl-btn ${node.errorRate > 0.2 ? 'primary' : ''}`}
                onClick={() => onToggleDegraded(node.nodeId)}
              >
                {node.errorRate > 0.2 ? 'Fix errors' : 'Simulate high errors'}
              </button>
            )}
            {node.uplinkParent && (
              <button
                className="ctrl-btn"
                onClick={() => onToggleUplink(node.uplinkParent!, node.nodeId)}
              >
                {uplinkBroken ? 'Reconnect' : 'Cut link'} to {node.uplinkParent}
              </button>
            )}
            {onDeleteNode && (
              <button
                className="ctrl-btn danger"
                onClick={() => onDeleteNode(node.nodeId)}
                title="Delete this node from the mesh"
              >
                Delete node
              </button>
            )}
            {node.role === 'CHILD_RX' && !node.independentEvidence && onConfirmEvidence && (
              <button
                className="ctrl-btn primary"
                onClick={() => onConfirmEvidence(node.nodeId)}
                title="Confirm independent operational evidence for this RX-only leaf"
              >
                Confirm evidence
              </button>
            )}
          </div>
        )}

        {node.alive && node.role !== 'SOURCE' && (
          <div
            style={{
              marginTop: 10,
              paddingTop: 8,
              borderTop: '1px solid var(--border-hairline)',
              display: 'grid',
              gap: 8,
            }}
          >
            <div>
              <div
                className="mono"
                style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, marginBottom: 3 }}
              >
                <span style={{ color: 'var(--text-secondary)' }}>ERROR % (&gt;20% TRIPS CB)</span>
                <span style={{ color: errPct > 20 ? 'var(--crimson)' : 'var(--emerald)' }}>
                  {errPct}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={errPct}
                onChange={(e) =>
                  onUpdateMetrics(
                    node.nodeId,
                    Number(e.target.value) / 100,
                    node.customDelayPct ?? null
                  )
                }
                style={{ width: '100%', accentColor: 'var(--crimson)', cursor: 'pointer' }}
              />
            </div>

            <div>
              <div
                className="mono"
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: 10,
                  marginBottom: 3,
                }}
              >
                <span style={{ color: 'var(--text-secondary)' }}>
                  DELAY % {isCustomDelay ? '(CUSTOM)' : '(AUTO)'}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span
                    style={{
                      color:
                        effDelayPct >= 75
                          ? 'var(--crimson)'
                          : effDelayPct >= 45
                          ? 'var(--amber)'
                          : 'var(--cyan)',
                    }}
                  >
                    {effDelayPct}%
                  </span>
                  {isCustomDelay && (
                    <button
                      className="ctrl-btn"
                      style={{ padding: '1px 5px', fontSize: 9 }}
                      onClick={() => onUpdateMetrics(node.nodeId, node.errorRate, null)}
                    >
                      Auto
                    </button>
                  )}
                </div>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={effDelayPct}
                onChange={(e) =>
                  onUpdateMetrics(node.nodeId, node.errorRate, Number(e.target.value))
                }
                style={{ width: '100%', accentColor: 'var(--amber)', cursor: 'pointer' }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Health Summary: 3 plain-English hero metrics + compact KV list */}
      <div className="pane-section">
        <div className="section-hdr">
          <span className="section-title">Device health</span>
          <span className="section-meta">
            {node.flapCount === 0
              ? 'Stable'
              : `Switched ${node.flapCount} ${node.flapCount === 1 ? 'time' : 'times'}`}
          </span>
        </div>

        <div className="hero-metrics">
          <div
            className="hero-metric"
            title="Packet Delivery Rate: percentage of messages delivered cleanly"
          >
            <div className="hero-metric-label">
              <span className="status-dot" style={{ background: pdrDotColor }} />
              <span>Delivery</span>
            </div>
            <div className="hero-metric-val">{Math.round(node.pdr * 100)}%</div>
          </div>

          <div
            className="hero-metric"
            title="Phi Accrual score: higher numbers mean missed check-ins (8+ = offline)"
          >
            <div className="hero-metric-label">
              <span className="status-dot" style={{ background: phiDotColor }} />
              <span>Heartbeat</span>
            </div>
            <div className="hero-metric-val" style={{ fontSize: 16, paddingTop: 4 }}>
              {node.phiStatus === 'DEAD'
                ? 'Offline'
                : node.phiStatus === 'DEGRADED'
                ? 'Slow'
                : 'Good'}
            </div>
          </div>

          <div
            className="hero-metric"
            title="Circuit breaker: automatically pauses new connections if errors exceed 20%"
          >
            <div className="hero-metric-label">
              <span className="status-dot" style={{ background: cbDotColor }} />
              <span>Traffic</span>
            </div>
            <div className="hero-metric-val" style={{ fontSize: 16, paddingTop: 4 }}>
              {formatBreakerLabel(node.cb.state)}
            </div>
          </div>
        </div>

        <div className="kv-list">
          <div className="kv-item">
            <span className="kv-k">Role / layer</span>
            <span className="kv-v">
              {formatRoleLabel(node.role)} · L{node.depth}
            </span>
          </div>
          {node.role === 'CHILD_RX' && (
            <div className="kv-item">
              <span className="kv-k">Parent / Net status</span>
              <span className="kv-v" style={{ color: node.independentEvidence ? 'var(--ok)' : 'var(--warn)' }}>
                {node.parentClassification ?? 'UNCONFIRMED'} / {node.independentEvidence ? 'CONFIRMED' : 'UNKNOWN'}
              </span>
            </div>
          )}
          <div className="kv-item">
            <span className="kv-k">Connected via</span>
            <span className="kv-v">{node.uplinkParent ?? 'Main hub'}</span>
          </div>
          <div className="kv-item">
            <span className="kv-k">Errors / delay</span>
            <span className="kv-v">
              {node.alive ? Math.round(node.errorRate * 100) : 100}% ·{' '}
              {node.delayPct ??
                (node.alive
                  ? Math.min(
                      100,
                      node.depth * 12 +
                        (node.state === 'BRIDGED' ? 15 : 0) +
                        Math.round(node.errorRate * 40)
                    )
                  : 100)}
              %
            </span>
          </div>
          <div className="kv-item">
            <span className="kv-k">Saved offline</span>
            <span
              className="kv-v"
              style={{ color: node.localBufferCount > 0 ? 'var(--warn)' : 'var(--text)' }}
            >
              {node.localBufferCount} msgs
            </span>
          </div>
        </div>

        {(node.role === 'SOURCE' || node.role === 'PARENT') && (
          <div style={{ marginTop: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
              <span style={{ color: 'var(--text-muted)' }}>Connected load (pauses at 85%)</span>
              <span className="mono" style={{ color: loadColor, fontWeight: 600 }}>
                {loadPct}%
              </span>
            </div>
            <div className="load-bar-track">
              <div
                className="load-bar-fill"
                style={{ width: `${Math.min(100, loadPct)}%`, background: loadColor }}
              />
              <div className="load-bar-limit" title="85% capacity limit" />
            </div>
          </div>
        )}

        {/* Timing & Watchdog Parameters */}
        <div
          style={{
            marginTop: 12,
            paddingTop: 10,
            borderTop: '1px solid var(--border)',
            display: 'grid',
            gap: 4,
            fontSize: 11,
          }}
        >
          <div className="section-title" style={{ marginBottom: 2 }}>
            TIMING &amp; WATCHDOG
          </div>
          <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)' }}>
            <span>Heartbeat (2s ±150ms):</span>
            <span style={{ color: 'var(--text)' }}>
              Missed {node.timing?.hbMissCount ?? 0}/{node.timing?.hbMissThreshold ?? 3}
            </span>
          </div>
          <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)' }}>
            <span>Beacon (1s) / Watchdog:</span>
            <span style={{ color: 'var(--text)' }}>
              {Math.round((node.timing?.watchdogRemainingMs ?? 12000) / 1000)}s / 12s
            </span>
          </div>
          <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)' }}>
            <span>Phi (&gt;3 DEG / &gt;8 DEAD):</span>
            <span style={{ color: phiDotColor }}>{node.phiValue.toFixed(2)}</span>
          </div>
          <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)' }}>
            <span>CB (20%/10s · Rec 30s):</span>
            <span style={{ color: cbDotColor }}>{node.cb.state}</span>
          </div>
          <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)' }}>
            <span>Hysteresis (+15 × 3 bcn):</span>
            <span style={{ color: 'var(--text)' }}>
              {node.timing?.hysteresisStreak ?? 0}/3
              {node.timing?.hysteresisCandidateId ? ` → ${node.timing.hysteresisCandidateId}` : ''}
            </span>
          </div>
          <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)' }}>
            <span>Depth Compress:</span>
            <span style={{ color: 'var(--text)' }}>every 60s</span>
          </div>
        </div>
      </div>

      {/* Backup Parent Options */}
      {node.role !== 'SOURCE' && (
        <div className="pane-section">
          <div className="section-hdr">
            <span className="section-title">Backup parent options</span>
            <span className="section-meta">Best score wins</span>
          </div>
          {candidates.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              No other parent devices are in range right now.
            </div>
          ) : (
            candidates.map((c) => (
              <div
                key={c.candId}
                className={`cand-card ${c.isCurrent ? 'current' : ''} ${
                  !c.eligible ? 'rejected' : ''
                }`}
              >
                <div className="cand-top">
                  <div style={{ fontSize: 13, fontWeight: 600 }}>
                    <span className="mono">{c.candId}</span>{' '}
                    <span
                      className="mono"
                      style={{ color: 'var(--text-muted)', fontWeight: 400, fontSize: 12 }}
                    >
                      L{c.candDepth} · {c.rssiDbm} dBm
                    </span>
                  </div>
                  {c.eligible ? (
                    <span
                      className="mono"
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: c.isCurrent ? 'var(--accent)' : 'var(--ok)',
                      }}
                    >
                      {c.score.toFixed(1)} pts
                      {c.isCurrent ? ' · Active' : c.beatsHysteresis ? ' · Better' : ''}
                    </span>
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--fault)' }}>
                      {formatRejectReason(c.rejectReason)}
                    </span>
                  )}
                </div>

                {c.eligible && (
                  <div className="cand-bars">
                    <div>
                      <div>Signal {c.linkQ.toFixed(0)}</div>
                      <div className="mini-bar">
                        <div style={{ width: `${c.linkQ}%`, background: 'var(--accent)' }} />
                      </div>
                    </div>
                    <div>
                      <div>Layer {c.depthBonus.toFixed(0)}</div>
                      <div className="mini-bar">
                        <div style={{ width: `${c.depthBonus}%`, background: 'var(--ok)' }} />
                      </div>
                    </div>
                    <div>
                      <div>Room {c.loadHeadroom.toFixed(0)}</div>
                      <div className="mini-bar">
                        <div style={{ width: `${c.loadHeadroom}%`, background: 'var(--warn)' }} />
                      </div>
                    </div>
                    <div>
                      <div>Steady {c.stability.toFixed(0)}</div>
                      <div className="mini-bar">
                        <div style={{ width: `${c.stability}%`, background: 'var(--text-muted)' }} />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Latest Message Details */}
      {wireFrame && (
        <div className="pane-section">
          <div className="section-hdr">
            <span className="section-title">Latest message</span>
            <span className="mono section-meta">{wireFrame.totalBytes} bytes</span>
          </div>
          <div className="wire-box">
            <div className="wire-row">
              <span>Type</span>
              <span className="mono" style={{ color: 'var(--text)' }}>
                {wireFrame.type}
              </span>
            </div>
            <div className="wire-row">
              <span>Path</span>
              <span className="mono" style={{ color: 'var(--text)' }}>
                {wireFrame.srcId} → {wireFrame.dstId}
              </span>
            </div>
            <div className="wire-row">
              <span>Version / msg #</span>
              <span className="mono">
                v{wireFrame.epoch} · #{wireFrame.seqNum}
              </span>
            </div>
            <div className="wire-row">
              <span>Flags</span>
              <span className="mono" style={{ color: 'var(--warn)' }}>
                {wireFrame.flags.join(', ')}
              </span>
            </div>
            <div className="wire-row">
              <span>Checksum</span>
              <span className="mono" style={{ color: 'var(--ok)' }}>
                {wireFrame.crc16Hex}
              </span>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
