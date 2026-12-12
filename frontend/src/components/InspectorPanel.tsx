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
}

function formatStateLabel(state: string): string {
  return state
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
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
}) => {
  if (!node) {
    return (
      <aside className="inspector-pane">
        <div className="pane-section">
          <div className="inspector-node-title">Node inspector</div>
          <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 8, lineHeight: 1.5 }}>
            Click any node on the topology canvas to inspect its telemetry, uplink path, S(p) parent
            candidates, and wire frame.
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

  return (
    <aside className="inspector-pane">
      {/* Header: Large name, muted mono address, small dot-pill */}
      <div className="pane-section">
        <div className="section-hdr" style={{ alignItems: 'flex-start', marginBottom: 10 }}>
          <div>
            <div className="inspector-node-title">{node.nodeId}</div>
            <div className="inspector-addr">
              0x{node.numericId.toString(16).padStart(4, '0').toUpperCase()}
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
              {node.alive ? 'Kill node' : 'Reboot node'}
            </button>
            {node.role === 'PARENT' && node.alive && (
              <button
                className={`ctrl-btn ${node.errorRate > 0.2 ? 'primary' : ''}`}
                onClick={() => onToggleDegraded(node.nodeId)}
              >
                {node.errorRate > 0.2 ? 'Clear 40% error' : 'Trip circuit breaker'}
              </button>
            )}
            {node.uplinkParent && (
              <button
                className="ctrl-btn"
                onClick={() => onToggleUplink(node.uplinkParent!, node.nodeId)}
              >
                Toggle {node.uplinkParent} ↔ {node.nodeId}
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

      {/* Telemetry Hierarchy: 3 Hero Metrics + Compact 2-Col KV List */}
      <div className="pane-section">
        <div className="section-hdr">
          <span className="section-title">Node telemetry</span>
          <span className="section-meta">{node.flapCount} flaps</span>
        </div>

        <div className="hero-metrics">
          <div className="hero-metric">
            <div className="hero-metric-label">
              <span className="status-dot" style={{ background: pdrDotColor }} />
              <span>PDR</span>
            </div>
            <div className="hero-metric-val">{Math.round(node.pdr * 100)}%</div>
          </div>

          <div className="hero-metric">
            <div className="hero-metric-label">
              <span className="status-dot" style={{ background: phiDotColor }} />
              <span>Phi accrual</span>
            </div>
            <div className="hero-metric-val">{node.phiValue.toFixed(2)}</div>
          </div>

          <div className="hero-metric">
            <div className="hero-metric-label">
              <span className="status-dot" style={{ background: cbDotColor }} />
              <span>Breaker</span>
            </div>
            <div className="hero-metric-val" style={{ fontSize: 16, paddingTop: 4 }}>
              {formatStateLabel(node.cb.state)}
            </div>
          </div>
        </div>

        <div className="kv-list">
          <div className="kv-item">
            <span className="kv-k">Role and depth</span>
            <span className="kv-v">
              {formatStateLabel(node.role)} · d{node.depth}
            </span>
          </div>
          <div className="kv-item">
            <span className="kv-k">Uplink parent</span>
            <span className="kv-v">{node.uplinkParent ?? 'Root'}</span>
          </div>
          <div className="kv-item">
            <span className="kv-k">Epoch / sequence</span>
            <span className="kv-v">
              e{node.epoch} · #{node.seqNum}
            </span>
          </div>
          <div className="kv-item">
            <span className="kv-k">Local NVM buffer</span>
            <span
              className="kv-v"
              style={{ color: node.localBufferCount > 0 ? 'var(--warn)' : 'var(--text)' }}
            >
              {node.localBufferCount} frames
            </span>
          </div>
          <div className="kv-item">
            <span className="kv-k">Error / delay</span>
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
        </div>

        {(node.role === 'SOURCE' || node.role === 'PARENT') && (
          <div style={{ marginTop: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
              <span style={{ color: 'var(--text-muted)' }}>Child load (85% shed gate)</span>
              <span className="mono" style={{ color: loadColor, fontWeight: 600 }}>
                {loadPct}%
              </span>
            </div>
            <div className="load-bar-track">
              <div
                className="load-bar-fill"
                style={{ width: `${Math.min(100, loadPct)}%`, background: loadColor }}
              />
              <div className="load-bar-limit" title="85% load shedding threshold" />
            </div>
          </div>
        )}
      </div>

      {/* S(p) Parent Candidates */}
      {node.role !== 'SOURCE' && (
        <div className="pane-section">
          <div className="section-hdr">
            <span className="section-title">Parent candidates S(p)</span>
            <span className="section-meta">+15 hysteresis</span>
          </div>
          {candidates.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              No RF parent candidates in range.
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
                    <span className="mono" style={{ color: 'var(--text-muted)', fontWeight: 400, fontSize: 12 }}>
                      d{c.candDepth} · {c.rssiDbm} dBm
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
                      {c.score.toFixed(1)}
                      {c.isCurrent ? ' · Current' : c.beatsHysteresis ? ' · +15' : ''}
                    </span>
                  ) : (
                    <span className="mono" style={{ fontSize: 12, color: 'var(--fault)' }}>
                      {c.rejectReason}
                    </span>
                  )}
                </div>

                {c.eligible && (
                  <div className="cand-bars">
                    <div>
                      <div>Link {c.linkQ.toFixed(0)}</div>
                      <div className="mini-bar">
                        <div style={{ width: `${c.linkQ}%`, background: 'var(--accent)' }} />
                      </div>
                    </div>
                    <div>
                      <div>Depth {c.depthBonus.toFixed(0)}</div>
                      <div className="mini-bar">
                        <div style={{ width: `${c.depthBonus}%`, background: 'var(--ok)' }} />
                      </div>
                    </div>
                    <div>
                      <div>Load {c.loadHeadroom.toFixed(0)}</div>
                      <div className="mini-bar">
                        <div style={{ width: `${c.loadHeadroom}%`, background: 'var(--warn)' }} />
                      </div>
                    </div>
                    <div>
                      <div>Stab {c.stability.toFixed(0)}</div>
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

      {/* Wire Frame Inspector */}
      {wireFrame && (
        <div className="pane-section">
          <div className="section-hdr">
            <span className="section-title">Wire frame</span>
            <span className="mono section-meta">{wireFrame.totalBytes} B</span>
          </div>
          <div className="wire-box">
            <div className="wire-row">
              <span>Version / type</span>
              <span className="mono" style={{ color: 'var(--text)' }}>
                {wireFrame.version} · {wireFrame.type} ({wireFrame.typeHex})
              </span>
            </div>
            <div className="wire-row">
              <span>Route</span>
              <span className="mono" style={{ color: 'var(--text)' }}>
                {wireFrame.srcId} → {wireFrame.dstId}
              </span>
            </div>
            <div className="wire-row">
              <span>Epoch / seq</span>
              <span className="mono">
                e{wireFrame.epoch} · #{wireFrame.seqNum}
              </span>
            </div>
            <div className="wire-row">
              <span>Flags</span>
              <span className="mono" style={{ color: 'var(--warn)' }}>
                {wireFrame.flags.join(' | ')}
              </span>
            </div>
            <div className="wire-row">
              <span>HMAC-8</span>
              <span className="mono">{wireFrame.hmacHex}</span>
            </div>
            <div className="wire-row">
              <span>CRC-16</span>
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
