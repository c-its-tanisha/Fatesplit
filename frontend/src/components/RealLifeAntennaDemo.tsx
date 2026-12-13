import React, { useEffect, useState } from 'react';

type DemoScenario = 'NOMINAL' | 'BRIDGE' | 'CRASH_PA';

interface RealLifeAntennaDemoProps {
  onClose: () => void;
}

interface DeviceDef {
  id: string;
  name: string;
  subtitle: string;
  x: number;
  y: number;
  kind: 'GATEWAY' | 'RELAY' | 'HANDHELD' | 'SHELF_RX';
}

const DEVICES: DeviceDef[] = [
  {
    id: 'SRC',
    name: 'Gateway Base Station',
    subtitle: 'L0 · Central Collector',
    x: 460,
    y: 95,
    kind: 'GATEWAY',
  },
  {
    id: 'P_A',
    name: 'Aisle A Repeater',
    subtitle: 'L1 · TX/RX Transceiver',
    x: 240,
    y: 255,
    kind: 'RELAY',
  },
  {
    id: 'P_B',
    name: 'Aisle B Repeater',
    subtitle: 'L1 · Peer Backup Relay',
    x: 680,
    y: 255,
    kind: 'RELAY',
  },
  {
    id: 'C_1',
    name: 'Handheld RFID Reader',
    subtitle: 'L2 · Bidirectional (TX/RX)',
    x: 190,
    y: 430,
    kind: 'HANDHELD',
  },
  {
    id: 'C_2_RX',
    name: 'Shelf Tag Sensor',
    subtitle: 'L2 · Receive-Only (RX)',
    x: 410,
    y: 430,
    kind: 'SHELF_RX',
  },
];

const DEV_MAP = Object.fromEntries(DEVICES.map((d) => [d.id, d]));

function curvePath(a: DeviceDef, b: DeviceDef, bend = -28): string {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2 + bend;
  return `M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`;
}

export const RealLifeAntennaDemo: React.FC<RealLifeAntennaDemoProps> = ({ onClose }) => {
  const [scenario, setScenario] = useState<DemoScenario>('NOMINAL');
  const [scanPulse, setScanPulse] = useState<number>(0);
  const [tagsDelivered, setTagsDelivered] = useState<number>(12);

  useEffect(() => {
    const id = window.setInterval(() => {
      setTagsDelivered((c) => c + 1);
    }, 2400);
    return () => window.clearInterval(id);
  }, [scenario]);

  const paAlive = scenario !== 'CRASH_PA';
  const srcPaBroken = scenario === 'BRIDGE';

  const activePaths: Array<{
    id: string;
    from: DeviceDef;
    to: DeviceDef;
    color: string;
    label: string;
    bend?: number;
  }> = [];

  if (scenario === 'NOMINAL') {
    activePaths.push(
      { id: 'c1-pa', from: DEV_MAP.C_1, to: DEV_MAP.P_A, color: '#22d3ee', label: 'RFID Scan (-58dBm)', bend: -18 },
      { id: 'c2-pa', from: DEV_MAP.C_2_RX, to: DEV_MAP.P_A, color: '#22d3ee', label: 'Beacon Sync (-55dBm)', bend: 18 },
      { id: 'pa-src', from: DEV_MAP.P_A, to: DEV_MAP.SRC, color: '#10b981', label: 'Uplink (-60dBm)', bend: -26 },
      { id: 'pb-src', from: DEV_MAP.P_B, to: DEV_MAP.SRC, color: '#334155', label: 'Standby HB (-62dBm)', bend: -26 }
    );
  } else if (scenario === 'BRIDGE') {
    activePaths.push(
      { id: 'c1-pa', from: DEV_MAP.C_1, to: DEV_MAP.P_A, color: '#22d3ee', label: 'Untouched (-58dBm)', bend: -18 },
      { id: 'c2-pa', from: DEV_MAP.C_2_RX, to: DEV_MAP.P_A, color: '#22d3ee', label: 'Untouched (-55dBm)', bend: 18 },
      { id: 'pa-pb', from: DEV_MAP.P_A, to: DEV_MAP.P_B, color: '#f59e0b', label: 'Transparent Bridge (-64dBm)', bend: -32 },
      { id: 'pb-src', from: DEV_MAP.P_B, to: DEV_MAP.SRC, color: '#f59e0b', label: 'Relayed Uplink (-62dBm)', bend: -26 }
    );
  } else {
    activePaths.push(
      { id: 'c1-pb', from: DEV_MAP.C_1, to: DEV_MAP.P_B, color: '#10b981', label: 'REPARENT_REQ S(p) (-68dBm)', bend: 35 },
      { id: 'c2-pb', from: DEV_MAP.C_2_RX, to: DEV_MAP.P_B, color: '#10b981', label: 'Watchdog+Beacon (-66dBm)', bend: 20 },
      { id: 'pb-src', from: DEV_MAP.P_B, to: DEV_MAP.SRC, color: '#10b981', label: 'Active Uplink (-62dBm)', bend: -26 }
    );
  }

  const statusBanner =
    scenario === 'NOMINAL'
      ? 'NOMINAL: Edge RFID readers stream tags to Aisle A Repeater (P_A) → Gateway (SRC) in 2 hops.'
      : scenario === 'BRIDGE'
      ? 'UPLINK BRIDGE: Metal obstacle blocks P_A ↔ SRC! P_A keeps C_1 & C_2_RX untouched and bridges via P_B.'
      : 'FAILOVER: P_A lost power! C_1 & C_2_RX automatically re-aim their RF beams to P_B via S(p) scoring.';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        background: 'rgba(7, 10, 14, 0.92)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        flexDirection: 'column',
        padding: 20,
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 12,
          paddingBottom: 10,
          borderBottom: '1px solid var(--border)',
        }}
      >
        <div>
          <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text)' }}>
            Real-Life RF Antenna &amp; Transceiver Field Demo (5 Nodes)
          </div>
          <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
            {statusBanner}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span
            className="mono"
            style={{
              fontSize: 11,
              padding: '4px 10px',
              borderRadius: 6,
              background: 'rgba(16, 185, 129, 0.14)',
              color: '#10b981',
              border: '1px solid rgba(16, 185, 129, 0.35)',
            }}
          >
            TAGS DELIVERED: {tagsDelivered} · 2/2 READERS ONLINE
          </span>
          <button className="ctrl-btn" onClick={onClose}>
            Back to NOC Analyzer
          </button>
        </div>
      </div>

      {/* Controls */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
        <button
          className={`scenario-btn ${scenario === 'NOMINAL' ? 'active' : ''}`}
          onClick={() => setScenario('NOMINAL')}
        >
          1. Normal RF Operation
        </button>
        <button
          className={`scenario-btn ${scenario === 'BRIDGE' ? 'active' : ''}`}
          onClick={() => setScenario('BRIDGE')}
        >
          2. Block Line-of-Sight (Transparent Bridge)
        </button>
        <button
          className={`scenario-btn ${scenario === 'CRASH_PA' ? 'active' : ''}`}
          onClick={() => setScenario('CRASH_PA')}
        >
          3. Power Off Repeater P_A (Auto Reparent)
        </button>
        <button
          className="transport-btn primary"
          style={{ marginLeft: 'auto' }}
          onClick={() => {
            setScanPulse((p) => p + 1);
            setTagsDelivered((c) => c + 1);
          }}
        >
          Trigger RFID Tag Scan
        </button>
      </div>

      {/* Animated Field Canvas */}
      <div
        style={{
          flex: 1,
          borderRadius: 12,
          border: '1px solid var(--border)',
          background:
            'radial-gradient(circle at 50% 25%, rgba(34, 211, 238, 0.08), rgba(11, 15, 20, 0.98) 70%)',
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        <svg viewBox="0 0 920 520" style={{ width: '100%', height: '100%' }}>
          <defs>
            <filter id="rfGlow" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Floor Warehouse Grid */}
          <g opacity={0.14} stroke="#64748b" strokeWidth={1}>
            {[120, 220, 320, 420].map((y) => (
              <line key={`h-${y}`} x1={40} y1={y} x2={880} y2={y} strokeDasharray="4 6" />
            ))}
            {[160, 310, 460, 610, 760].map((x) => (
              <line key={`v-${x}`} x1={x} y1={40} x2={x} y2={480} strokeDasharray="4 6" />
            ))}
          </g>

          {/* Broken SRC <-> P_A Obstacle */}
          {srcPaBroken && (
            <g>
              <line
                x1={DEV_MAP.P_A.x}
                y1={DEV_MAP.P_A.y}
                x2={DEV_MAP.SRC.x}
                y2={DEV_MAP.SRC.y}
                stroke="#ef4444"
                strokeWidth={2}
                strokeDasharray="6 6"
                opacity={0.75}
              />
              <g transform="translate(335, 165)">
                <rect
                  x={-52}
                  y={-15}
                  width={104}
                  height={30}
                  rx={6}
                  fill="#1f0d11"
                  stroke="#ef4444"
                  strokeWidth={1.5}
                />
                <text
                  x={0}
                  y={4}
                  textAnchor="middle"
                  fill="#fca5a5"
                  fontSize={10.5}
                  fontWeight={700}
                  fontFamily="var(--font-mono)"
                >
                  RF OBSTACLE ×
                </text>
              </g>
            </g>
          )}

          {/* Active RF Transmission Arcs + Animated Data Packets */}
          {activePaths.map((p) => {
            const d = curvePath(p.from, p.to, p.bend ?? -24);
            const mx = (p.from.x + p.to.x) / 2;
            const my = (p.from.y + p.to.y) / 2 + (p.bend ?? -24) * 0.5;
            const isStandby = p.color === '#334155';

            return (
              <g key={p.id}>
                <path
                  d={d}
                  fill="none"
                  stroke={p.color}
                  strokeWidth={isStandby ? 1.5 : 2.6}
                  strokeDasharray={isStandby ? '5 5' : undefined}
                  opacity={isStandby ? 0.55 : 0.85}
                />
                {!isStandby && (
                  <>
                    <circle r={5.5} fill={p.color} filter="url(#rfGlow)">
                      <animateMotion dur="1.7s" repeatCount="indefinite" path={d} />
                    </circle>
                    <circle r={3} fill="#ffffff">
                      <animateMotion
                        dur="1.7s"
                        begin="0.85s"
                        repeatCount="indefinite"
                        path={d}
                      />
                    </circle>
                  </>
                )}
                <g transform={`translate(${mx}, ${my})`}>
                  <rect
                    x={-68}
                    y={-10}
                    width={136}
                    height={18}
                    rx={4}
                    fill="#0b0f14"
                    stroke={p.color}
                    strokeWidth={0.8}
                    opacity={0.9}
                  />
                  <text
                    x={0}
                    y={2.5}
                    textAnchor="middle"
                    fill={isStandby ? '#94a3b8' : '#e2e8f0'}
                    fontSize={9.5}
                    fontFamily="var(--font-mono)"
                  >
                    {p.label}
                  </text>
                </g>
              </g>
            );
          })}

          {/* Physical Antenna / Transceiver Device Models */}
          {DEVICES.map((dev) => {
            const isDead = dev.id === 'P_A' && !paAlive;
            const isBridged = dev.id === 'P_A' && scenario === 'BRIDGE';
            const accent = isDead
              ? '#ef4444'
              : isBridged
              ? '#f59e0b'
              : dev.kind === 'GATEWAY'
              ? '#22d3ee'
              : '#10b981';

            return (
              <g key={`${dev.id}-${scanPulse}`} transform={`translate(${dev.x}, ${dev.y})`}>
                {/* Expanding Concentric RF Wave Rings */}
                {!isDead && (
                  <g fill="none" stroke={accent} strokeWidth={1.4}>
                    <circle cx={0} cy={-26} r={14} opacity={0.6}>
                      <animate
                        attributeName="r"
                        from="10"
                        to="48"
                        dur="2.2s"
                        repeatCount="indefinite"
                      />
                      <animate
                        attributeName="opacity"
                        from="0.65"
                        to="0"
                        dur="2.2s"
                        repeatCount="indefinite"
                      />
                    </circle>
                    <circle cx={0} cy={-26} r={14} opacity={0.45}>
                      <animate
                        attributeName="r"
                        from="10"
                        to="48"
                        dur="2.2s"
                        begin="1.1s"
                        repeatCount="indefinite"
                      />
                      <animate
                        attributeName="opacity"
                        from="0.55"
                        to="0"
                        dur="2.2s"
                        begin="1.1s"
                        repeatCount="indefinite"
                      />
                    </circle>
                  </g>
                )}

                {/* Hardware Silhouette by Device Type */}
                {dev.kind === 'GATEWAY' && (
                  <g>
                    {/* Tall Gateway Base Station + Lattice Antenna Mast */}
                    <line x1={0} y1={-46} x2={0} y2={-14} stroke="#cbd5e1" strokeWidth={3} />
                    <circle cx={0} cy={-48} r={5} fill={accent} filter="url(#rfGlow)" />
                    <path d="M -10 -24 L 0 -38 L 10 -24" fill="none" stroke="#94a3b8" strokeWidth={1.6} />
                    <rect
                      x={-34}
                      y={-14}
                      width={68}
                      height={36}
                      rx={6}
                      fill="#111827"
                      stroke={accent}
                      strokeWidth={2}
                    />
                    <rect x={-22} y={-4} width={28} height={6} rx={2} fill="#1e293b" />
                    <circle cx={18} cy={-1} r={3.5} fill={accent} />
                  </g>
                )}

                {dev.kind === 'RELAY' && (
                  <g>
                    {/* Dual-Whip Repeater Transceiver */}
                    <line x1={-14} y1={-38} x2={-14} y2={-14} stroke="#cbd5e1" strokeWidth={2.2} />
                    <line x1={14} y1={-38} x2={14} y2={-14} stroke="#cbd5e1" strokeWidth={2.2} />
                    <circle cx={-14} cy={-40} r={3.5} fill={accent} />
                    <circle cx={14} cy={-40} r={3.5} fill={accent} />
                    <rect
                      x={-28}
                      y={-14}
                      width={56}
                      height={32}
                      rx={6}
                      fill={isDead ? '#1a0c0f' : '#111827'}
                      stroke={accent}
                      strokeWidth={2}
                    />
                    <circle cx={-14} cy={2} r={3.5} fill={accent} />
                    <rect x={-4} y={-2} width={22} height={8} rx={2} fill="#1e293b" />
                  </g>
                )}

                {dev.kind === 'HANDHELD' && (
                  <g>
                    {/* Handheld RFID Scanner */}
                    <line x1={0} y1={-36} x2={0} y2={-14} stroke="#cbd5e1" strokeWidth={2} />
                    <circle cx={0} cy={-38} r={3.5} fill={accent} />
                    <rect
                      x={-22}
                      y={-14}
                      width={44}
                      height={28}
                      rx={8}
                      fill="#111827"
                      stroke={accent}
                      strokeWidth={2}
                    />
                    <rect x={-14} y={-8} width={28} height={12} rx={2} fill="#0f172a" stroke="#334155" />
                  </g>
                )}

                {dev.kind === 'SHELF_RX' && (
                  <g>
                    {/* Passive Shelf RX-Only Sensor */}
                    <path d="M -12 -30 Q 0 -40 12 -30" fill="none" stroke={accent} strokeWidth={2.2} />
                    <rect
                      x={-24}
                      y={-14}
                      width={48}
                      height={28}
                      rx={4}
                      fill="#111827"
                      stroke={accent}
                      strokeWidth={2}
                    />
                    <text
                      x={0}
                      y={4}
                      textAnchor="middle"
                      fill="#94a3b8"
                      fontSize={9}
                      fontWeight={700}
                      fontFamily="var(--font-mono)"
                    >
                      RX-ONLY
                    </text>
                  </g>
                )}

                {/* Label Plate */}
                <g transform="translate(0, 36)">
                  <rect
                    x={-84}
                    y={-11}
                    width={168}
                    height={34}
                    rx={6}
                    fill="rgba(15, 23, 42, 0.92)"
                    stroke="#334155"
                    strokeWidth={1}
                  />
                  <text
                    x={0}
                    y={2}
                    textAnchor="middle"
                    fill="#f8fafc"
                    fontSize={11}
                    fontWeight={700}
                    fontFamily="var(--font-mono)"
                  >
                    {dev.id} · {dev.name}
                  </text>
                  <text
                    x={0}
                    y={16}
                    textAnchor="middle"
                    fill={isDead ? '#fca5a5' : '#94a3b8'}
                    fontSize={9.5}
                    fontFamily="var(--font-sans)"
                  >
                    {isDead ? 'OFFLINE (POWER LOSS)' : dev.subtitle}
                  </text>
                </g>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};
