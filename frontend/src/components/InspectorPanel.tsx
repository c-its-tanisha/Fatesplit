import React from 'react';
import { CandidateScore, MeshNode, WireFramePreview } from '../types/mesh';

interface InspectorPanelProps {
  node: MeshNode;
  activeLoadRatio: number;
  candidates: CandidateScore[];
  wireFrame: WireFramePreview | null;
  onToggleAlive: (nodeId: string) => void;
  onToggleDegraded: (nodeId: string) => void;
  onToggleUplink: (a: string, b: string) => void;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  node,
  activeLoadRatio,
  candidates,
  wireFrame,
  onToggleAlive,
  onToggleDegraded,
  onToggleUplink,
}) => {
  const loadPct = Math.round(activeLoadRatio * 100);
  const loadColor =
    loadPct >= 85 ? 'var(--crimson)' : loadPct >= 65 ? 'var(--amber)' : 'var(--emerald)';

  return (
    <aside className="inspector-pane">
      {/* Node Header & Fault Injection */}
      <div className="pane-section">
        <div className="section-hdr">
          <div>
            <div className="section-title">NODE INSPECTOR</div>
            <div className="mono" style={{ fontSize: 15, fontWeight: 600, marginTop: 2 }}>
              {node.nodeId}{' '}
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                (0x{node.numericId.toString(16).padStart(4, '0').toUpperCase()})
              </span>
            </div>
          </div>
          <span
            className="mono"
            style={{
              fontSize: 10,
              padding: '2px 7px',
              border: '1px solid var(--border-strong)',
              color: node.alive ? 'var(--emerald)' : 'var(--crimson)',
            }}
          >
            {node.state}
          </span>
        </div>

        {node.role !== 'SOURCE' && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
            <button
              className={`ctrl-btn ${node.alive ? 'danger' : 'primary'}`}
              onClick={() => onToggleAlive(node.nodeId)}
            >
              {node.alive ? 'Kill Node' : 'Reboot (BOOT_SYNC)'}
            </button>
            {node.role === 'PARENT' && node.alive && (
              <button
                className={`ctrl-btn ${node.errorRate > 0.2 ? 'primary' : ''}`}
                onClick={() => onToggleDegraded(node.nodeId)}
              >
                {node.errorRate > 0.2 ? 'Clear 40% Err' : 'Trip CB (40% Err)'}
              </button>
            )}
            {node.uplinkParent && (
              <button
                className="ctrl-btn"
                onClick={() => onToggleUplink(node.uplinkParent!, node.nodeId)}
              >
                Toggle {node.uplinkParent}↔{node.nodeId}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Telemetry Grid */}
      <div className="pane-section">
        <div className="section-hdr">
          <span className="section-title">RF &amp; RESILIENCE TELEMETRY</span>
          <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
            UPLINK: {node.uplinkParent ?? 'ROOT'}
          </span>
        </div>
        <div className="kv-grid">
          <div className="kv-cell">
            <div className="kv-k">Role / Rank</div>
            <div className="kv-v">
              {node.role} · d={node.depth}
            </div>
          </div>
          <div className="kv-cell">
            <div className="kv-k">Epoch / Seq</div>
            <div className="kv-v">
              e={node.epoch} · #{node.seqNum}
            </div>
          </div>
          <div className="kv-cell">
            <div className="kv-k">Phi Accrual (φ)</div>
            <div
              className="kv-v"
              style={{
                color:
                  node.phiStatus === 'DEAD'
                    ? 'var(--crimson)'
                    : node.phiStatus === 'DEGRADED'
                    ? 'var(--amber)'
                    : 'var(--emerald)',
              }}
            >
              {node.phiValue.toFixed(2)} ({node.phiStatus})
            </div>
          </div>
          <div className="kv-cell">
            <div className="kv-k">Circuit Breaker</div>
            <div
              className="kv-v"
              style={{
                color:
                  node.cb.state === 'OPEN'
                    ? 'var(--crimson)'
                    : node.cb.state === 'HALF_OPEN'
                    ? 'var(--amber)'
                    : 'var(--emerald)',
              }}
            >
              {node.cb.state} ({Math.round(node.errorRate * 100)}% err)
            </div>
          </div>
          <div className="kv-cell">
            <div className="kv-k">Error / Delay %</div>
            <div className="kv-v">
              {node.alive ? Math.round(node.errorRate * 100) : 100}% err ·{' '}
              {node.delayPct ??
                (node.alive
                  ? Math.min(
                      100,
                      node.depth * 12 +
                        (node.state === 'BRIDGED' ? 15 : 0) +
                        Math.round(node.errorRate * 40)
                    )
                  : 100)}
              % dly
            </div>
          </div>
          <div className="kv-cell">
            <div className="kv-k">PDR / Flaps</div>
            <div className="kv-v">
              {Math.round(node.pdr * 100)}% · {node.flapCount}
            </div>
          </div>
          <div className="kv-cell">
            <div className="kv-k">Local NVM Buffer</div>
            <div
              className="kv-v"
              style={{ color: node.localBufferCount > 0 ? 'var(--violet)' : 'var(--text-primary)' }}
            >
              {node.localBufferCount} frames
            </div>
          </div>
        </div>

        {(node.role === 'SOURCE' || node.role === 'PARENT') && (
          <div style={{ marginTop: 10 }}>
            <div
              className="mono"
              style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10 }}
            >
              <span style={{ color: 'var(--text-secondary)' }}>CHILD LOAD / 85% SHED GATE</span>
              <span style={{ color: loadColor }}>{loadPct}%</span>
            </div>
            <div className="load-bar-track">
              <div
                className="load-bar-fill"
                style={{ width: `${Math.min(100, loadPct)}%`, background: loadColor }}
              />
              <div className="load-bar-limit" title="85% Load Shedding Threshold" />
            </div>
          </div>
        )}
      </div>

      {/* S(p) Parent Stability Score Breakdown */}
      {node.role !== 'SOURCE' && (
        <div className="pane-section">
          <div className="section-hdr">
            <span className="section-title">S(p) PARENT CANDIDATES</span>
            <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>
              +15 HYSTERESIS
            </span>
          </div>
          {candidates.length === 0 ? (
            <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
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
                  <div className="mono" style={{ fontSize: 11, fontWeight: 600 }}>
                    {c.candId}{' '}
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 400 }}>
                      (d={c.candDepth} · {c.rssiDbm}dBm)
                    </span>
                  </div>
                  {c.eligible ? (
                    <span
                      className="mono"
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: c.isCurrent ? 'var(--cyan)' : 'var(--emerald)',
                      }}
                    >
                      S={c.score.toFixed(1)}
                      {c.isCurrent ? ' · CUR' : c.beatsHysteresis ? ' · +15↑' : ''}
                    </span>
                  ) : (
                    <span className="mono" style={{ fontSize: 10, color: 'var(--crimson)' }}>
                      GATE: {c.rejectReason}
                    </span>
                  )}
                </div>

                {c.eligible && (
                  <div className="cand-bars">
                    <div>
                      <div>LQ {c.linkQ.toFixed(0)}</div>
                      <div className="mini-bar">
                        <div style={{ width: `${c.linkQ}%`, background: 'var(--cyan)' }} />
                      </div>
                    </div>
                    <div>
                      <div>DPT {c.depthBonus.toFixed(0)}</div>
                      <div className="mini-bar">
                        <div style={{ width: `${c.depthBonus}%`, background: 'var(--emerald)' }} />
                      </div>
                    </div>
                    <div>
                      <div>LD {c.loadHeadroom.toFixed(0)}</div>
                      <div className="mini-bar">
                        <div style={{ width: `${c.loadHeadroom}%`, background: 'var(--amber)' }} />
                      </div>
                    </div>
                    <div>
                      <div>STB {c.stability.toFixed(0)}</div>
                      <div className="mini-bar">
                        <div style={{ width: `${c.stability}%`, background: 'var(--violet)' }} />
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
            <span className="section-title">WIRE FRAME (rfid_mesh_protocol.h)</span>
            <span className="mono" style={{ fontSize: 10, color: 'var(--cyan)' }}>
              {wireFrame.totalBytes} B
            </span>
          </div>
          <div className="wire-box">
            <div className="wire-row">
              <span>VER / TYPE</span>
              <span style={{ color: 'var(--text-primary)' }}>
                {wireFrame.version} · {wireFrame.type} ({wireFrame.typeHex})
              </span>
            </div>
            <div className="wire-row">
              <span>SRC → DST</span>
              <span style={{ color: 'var(--text-primary)' }}>
                {wireFrame.srcId} → {wireFrame.dstId}
              </span>
            </div>
            <div className="wire-row">
              <span>EPOCH / SEQ</span>
              <span>
                e={wireFrame.epoch} · seq={wireFrame.seqNum}
              </span>
            </div>
            <div className="wire-row">
              <span>FLAGS</span>
              <span style={{ color: 'var(--amber)' }}>{wireFrame.flags.join(' | ')}</span>
            </div>
            <div className="wire-row">
              <span>HMAC8</span>
              <span>{wireFrame.hmacHex}</span>
            </div>
            <div className="wire-row">
              <span>CRC-16/CCITT</span>
              <span style={{ color: 'var(--emerald)' }}>{wireFrame.crc16Hex}</span>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
