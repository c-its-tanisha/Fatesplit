import React, { useMemo, useRef, useState } from 'react';
import { MeshNode, MeshSnapshot } from '../types/mesh';
import { depthBonus } from '../sim/engine';

interface MeshCanvasProps {
  snapshot: MeshSnapshot;
  selectedNodeId: string;
  onSelectNode: (nodeId: string) => void;
  onToggleLink: (a: string, b: string) => void;
}

const VIEW_W = 1140;
const VIEW_H = 540;
const DEPTH_Y: Record<number, number> = {
  0: 76,
  1: 204,
  2: 344,
  3: 472,
};

const DEPTH_LABELS: Array<{ depth: number; title: string }> = [
  { depth: 0, title: 'L0 · SOURCE' },
  { depth: 1, title: 'L1 · BACKBONE' },
  { depth: 2, title: 'L2 · EDGE' },
  { depth: 3, title: 'L3 · LEAF' },
];

function stateColor(node: MeshNode): string {
  if (!node.alive || node.state === 'DEAD') return '#EF4444';
  switch (node.state) {
    case 'BRIDGED':
      return '#F59E0B';
    case 'DEGRADED':
      return '#F59E0B';
    case 'ISOLATED_LOCAL':
      return '#A78BFA';
    case 'ORPHANED':
      return '#EF4444';
    default:
      return node.role === 'SOURCE' ? '#22D3EE' : '#10B981';
  }
}

export const MeshCanvas: React.FC<MeshCanvasProps> = ({
  snapshot,
  selectedNodeId,
  onSelectNode,
  onToggleLink,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [customPos, setCustomPos] = useState<Record<string, { x: number; y: number }>>({});

  const dragRef = useRef<{
    mode: 'none' | 'pan' | 'node';
    nodeId?: string;
    moved: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({ mode: 'none', moved: false, startX: 0, startY: 0, origX: 0, origY: 0 });

  const clampZoom = (z: number) => Math.max(0.55, Math.min(2.8, z));

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextZoom = clampZoom(zoom * factor);
    if (nextZoom === zoom || !svgRef.current) return;

    const rect = svgRef.current.getBoundingClientRect();
    const cx = ((e.clientX - rect.left) / rect.width) * VIEW_W;
    const cy = ((e.clientY - rect.top) / rect.height) * VIEW_H;
    const ratio = nextZoom / zoom;

    setPan((prev) => ({
      x: cx - (cx - prev.x) * ratio,
      y: cy - (cy - prev.y) * ratio,
    }));
    setZoom(nextZoom);
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    dragRef.current = {
      mode: 'pan',
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  const handleNodeMouseDown = (
    e: React.MouseEvent<SVGGElement>,
    nodeId: string,
    curX: number,
    curY: number
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelectNode(nodeId);
    dragRef.current = {
      mode: 'node',
      nodeId,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origX: curX,
      origY: curY,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (dragRef.current.mode === 'none' || !svgRef.current) return;
    const dxPx = e.clientX - dragRef.current.startX;
    const dyPx = e.clientY - dragRef.current.startY;
    if (Math.hypot(dxPx, dyPx) > 4) {
      dragRef.current.moved = true;
    }
    const rect = svgRef.current.getBoundingClientRect();
    const scaleX = VIEW_W / rect.width;
    const scaleY = VIEW_H / rect.height;

    if (dragRef.current.mode === 'pan') {
      setPan({
        x: dragRef.current.origX + dxPx * scaleX,
        y: dragRef.current.origY + dyPx * scaleY,
      });
    } else if (dragRef.current.mode === 'node' && dragRef.current.nodeId) {
      const targetId = dragRef.current.nodeId;
      setCustomPos((prev) => ({
        ...prev,
        [targetId]: {
          x: dragRef.current.origX + (dxPx * scaleX) / zoom,
          y: dragRef.current.origY + (dyPx * scaleY) / zoom,
        },
      }));
    }
  };

  const endDrag = () => {
    dragRef.current.mode = 'none';
    dragRef.current.nodeId = undefined;
  };

  const resetCamera = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const resetLayout = () => {
    setCustomPos({});
  };

  const nodes = Object.values(snapshot.nodes);
  const reachedSet = useMemo(() => new Set(snapshot.reachedIds), [snapshot.reachedIds]);
  const apSet = useMemo(
    () => new Set(snapshot.audit.articulationPoints),
    [snapshot.audit.articulationPoints]
  );

  // Compute non-overlapping SVG coordinates per depth tier, overridden by manual drags
  const coords = useMemo(() => {
    const map: Record<string, { x: number; y: number }> = {};
    const byDepth: Record<number, MeshNode[]> = {};
    for (const n of nodes) {
      const d = Math.max(0, Math.min(3, n.depth));
      if (!byDepth[d]) byDepth[d] = [];
      byDepth[d].push(n);
    }

    const minSpacing = 128;
    const leftBound = 168;
    const rightBound = VIEW_W - 68;

    for (const [dStr, tier] of Object.entries(byDepth)) {
      const d = Number(dStr);
      const sorted = [...tier].sort((a, b) => a.xHint - b.xHint || a.nodeId.localeCompare(b.nodeId));
      const rawXs = sorted.map((n) => leftBound + (n.xHint / 100) * (rightBound - leftBound));

      // Forward pass: push overlapping neighbors apart
      for (let i = 1; i < rawXs.length; i++) {
        if (rawXs[i] - rawXs[i - 1] < minSpacing) {
          rawXs[i] = rawXs[i - 1] + minSpacing;
        }
      }
      // Backward pass: keep within rightBound if possible
      const overflow = rawXs[rawXs.length - 1] - rightBound;
      if (overflow > 0) {
        for (let i = rawXs.length - 1; i >= 0; i--) {
          rawXs[i] -= overflow;
          if (i > 0 && rawXs[i] - rawXs[i - 1] < minSpacing) {
            rawXs[i - 1] = rawXs[i] - minSpacing;
          }
        }
      }

      sorted.forEach((n, idx) => {
        const autoPos = {
          x: Math.max(leftBound, rawXs[idx]),
          y: DEPTH_Y[d] ?? 472,
        };
        map[n.nodeId] = customPos[n.nodeId] ?? autoPos;
      });
    }
    return map;
  }, [nodes, customPos]);

  // Unique undirected RF links
  const rfLinks = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ a: string; b: string; rssi: number; broken: boolean }> = [];
    for (const n of nodes) {
      for (const [nbr, rssi] of Object.entries(n.rfRssi)) {
        if (!snapshot.nodes[nbr]) continue;
        const key = [n.nodeId, nbr].sort().join('::');
        if (seen.has(key)) continue;
        seen.add(key);
        const broken =
          n.brokenLinks.includes(nbr) || snapshot.nodes[nbr].brokenLinks.includes(n.nodeId);
        list.push({ a: n.nodeId, b: nbr, rssi, broken });
      }
    }
    return list;
  }, [nodes, snapshot.nodes]);

  return (
    <div className="canvas-viewport">
      {/* Camera Zoom/Pan HUD */}
      <div className="camera-hud">
        <button
          className="ctrl-btn"
          onClick={() => setZoom((z) => clampZoom(z * 1.18))}
          title="Zoom In"
        >
          +
        </button>
        <span className="mono" style={{ fontSize: 10, minWidth: 38, textAlign: 'center', color: 'var(--text-secondary)' }}>
          {Math.round(zoom * 100)}%
        </span>
        <button
          className="ctrl-btn"
          onClick={() => setZoom((z) => clampZoom(z / 1.18))}
          title="Zoom Out"
        >
          −
        </button>
        <button className="ctrl-btn" onClick={resetCamera} title="Reset Camera">
          Fit
        </button>
        {Object.keys(customPos).length > 0 && (
          <button className="ctrl-btn" onClick={resetLayout} title="Snap Nodes Back to Depth Grid">
            Auto-Align
          </button>
        )}
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        preserveAspectRatio="xMidYMid meet"
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
          cursor: dragRef.current.mode === 'pan' ? 'grabbing' : 'grab',
        }}
        onWheel={handleWheel}
        onMouseDown={handleCanvasMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={endDrag}
        onMouseLeave={endDrag}
      >
        <defs>
          <marker
            id="arrow-cyan"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#22D3EE" />
          </marker>
          <marker
            id="arrow-amber"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#F59E0B" />
          </marker>
        </defs>

        <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>

        {/* Depth Rank Bands */}
        {DEPTH_LABELS.map(({ depth, title }) => {
          const y = DEPTH_Y[depth];
          return (
            <g key={depth}>
              <line
                x1={0}
                y1={y - 54}
                x2={VIEW_W}
                y2={y - 54}
                stroke="#1E242B"
                strokeWidth={1}
                strokeDasharray="3 5"
              />
              <rect
                x={10}
                y={y - 22}
                width={94}
                height={44}
                fill="#111418"
                stroke="#1E242B"
                strokeWidth={1}
              />
              <text
                x={18}
                y={y - 5}
                fill="#8B949E"
                fontSize={9.5}
                fontFamily="IBM Plex Mono, monospace"
                fontWeight={600}
              >
                {title}
              </text>
              <text
                x={18}
                y={y + 11}
                fill="#22D3EE"
                fontSize={9}
                fontFamily="IBM Plex Mono, monospace"
              >
                bonus: {depthBonus(depth)}
              </text>
            </g>
          );
        })}

        {/* RF Links Layer */}
        {rfLinks.map(({ a, b, rssi, broken }) => {
          const pa = coords[a];
          const pb = coords[b];
          if (!pa || !pb) return null;

          const na = snapshot.nodes[a];
          const nb = snapshot.nodes[b];
          const isActiveUplink =
            (na.uplinkParent === b && na.alive && nb.alive) ||
            (nb.uplinkParent === a && na.alive && nb.alive);
          const touchesSelected = a === selectedNodeId || b === selectedNodeId;

          const mx = (pa.x + pb.x) / 2;
          const my = (pa.y + pb.y) / 2;

          let stroke = '#232B35';
          let strokeWidth = 1;
          let dash: string | undefined = '4 4';
          let opacity = touchesSelected ? 0.85 : 0.4;

          if (broken) {
            stroke = '#EF4444';
            strokeWidth = 1.5;
            dash = '5 4';
            opacity = 0.85;
          } else if (isActiveUplink) {
            const childNode = na.uplinkParent === b ? na : nb;
            if (childNode.state === 'BRIDGED') stroke = '#F59E0B';
            else if (childNode.state === 'ISOLATED_LOCAL') stroke = '#A78BFA';
            else stroke = reachedSet.has(childNode.nodeId) ? '#22D3EE' : '#56606B';
            strokeWidth = 2.2;
            dash = undefined;
            opacity = 0.95;
          } else if (touchesSelected) {
            stroke = '#475569';
            strokeWidth = 1.3;
          }

          return (
            <g
              key={`${a}-${b}`}
              style={{ cursor: 'pointer' }}
              onClick={() => {
                if (!dragRef.current.moved) onToggleLink(a, b);
              }}
            >
              {/* Invisible wider hit target */}
              <line x1={pa.x} y1={pa.y} x2={pb.x} y2={pb.y} stroke="transparent" strokeWidth={12} />
              <line
                x1={pa.x}
                y1={pa.y}
                x2={pb.x}
                y2={pb.y}
                stroke={stroke}
                strokeWidth={strokeWidth}
                strokeDasharray={dash}
                opacity={opacity}
              />

              {/* Animated packet flow on healthy active uplinks */}
              {isActiveUplink && !broken && (
                <line
                  x1={pa.x}
                  y1={pa.y}
                  x2={pb.x}
                  y2={pb.y}
                  stroke={stroke}
                  strokeWidth={2}
                  opacity={0.75}
                  className="rf-flow-line"
                />
              )}

              {/* RSSI or Broken Badge */}
              {(isActiveUplink || touchesSelected || broken) && (
                <g transform={`translate(${mx}, ${my})`}>
                  <rect
                    x={-22}
                    y={-9}
                    width={44}
                    height={16}
                    fill="#0B0D0F"
                    stroke={broken ? '#EF4444' : '#1E242B'}
                    strokeWidth={1}
                  />
                  <text
                    x={0}
                    y={2.5}
                    textAnchor="middle"
                    fill={broken ? '#EF4444' : '#8B949E'}
                    fontSize={8.5}
                    fontFamily="IBM Plex Mono, monospace"
                  >
                    {broken ? '× CUT' : `${rssi}dBm`}
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {/* Nodes Layer */}
        {nodes.map((node) => {
          const pos = coords[node.nodeId];
          if (!pos) return null;
          const isSelected = node.nodeId === selectedNodeId;
          const color = stateColor(node);
          const isAp = apSet.has(node.nodeId);
          const w = node.role === 'SOURCE' ? 128 : 118;
          const h = 60;

          return (
            <g
              key={node.nodeId}
              transform={`translate(${pos.x - w / 2}, ${pos.y - h / 2})`}
              style={{ cursor: 'move' }}
              onMouseDown={(e) => handleNodeMouseDown(e, node.nodeId, pos.x, pos.y)}
            >
              {/* Selection Reticle */}
              {isSelected && (
                <rect
                  x={-4}
                  y={-4}
                  width={w + 8}
                  height={h + 8}
                  fill="none"
                  stroke="#22D3EE"
                  strokeWidth={1}
                  strokeDasharray="4 2"
                />
              )}

              {/* Node Body */}
              <rect
                x={0}
                y={0}
                width={w}
                height={h}
                fill={node.alive ? '#111418' : '#160D10'}
                stroke={isSelected ? '#22D3EE' : color}
                strokeWidth={isSelected ? 1.6 : 1.1}
                opacity={node.alive ? 1 : 0.65}
              />

              {/* Left Status Accent Bar */}
              <rect x={0} y={0} width={4} height={h} fill={color} />

              {/* Node ID & Depth */}
              <text
                x={11}
                y={16}
                fill={node.alive ? '#E6EDF3' : '#EF4444'}
                fontSize={11}
                fontWeight={600}
                fontFamily="IBM Plex Mono, monospace"
              >
                {node.nodeId}
              </text>
              <text
                x={w - 7}
                y={16}
                textAnchor="end"
                fill="#8B949E"
                fontSize={9.5}
                fontFamily="IBM Plex Mono, monospace"
              >
                d={node.depth}
              </text>

              {/* Role & State */}
              <text
                x={11}
                y={31}
                fill="#8B949E"
                fontSize={8.5}
                fontFamily="IBM Plex Mono, monospace"
              >
                {node.role === 'CHILD_RX'
                  ? 'RX-ONLY'
                  : node.role === 'CHILD_BIDIR'
                  ? 'TX/RX'
                  : node.role}
              </text>

              <text
                x={w - 7}
                y={31}
                textAnchor="end"
                fill={color}
                fontSize={8.5}
                fontWeight={600}
                fontFamily="IBM Plex Mono, monospace"
              >
                {node.state}
              </text>

              {/* Bottom Telemetry Strip: CB / BUF */}
              <text
                x={11}
                y={42}
                fill="#56606B"
                fontSize={8}
                fontFamily="IBM Plex Mono, monospace"
              >
                e={node.epoch}
                {node.cb.state !== 'CLOSED' ? ` · CB:${node.cb.state}` : ''}
                {node.localBufferCount > 0 ? ` · BUF:${node.localBufferCount}` : ''}
              </text>

              {/* Error % and Delay % on every node */}
              {(() => {
                const errPct = node.alive ? Math.round(node.errorRate * 100) : 100;
                const delayPct =
                  node.delayPct ??
                  (node.alive
                    ? Math.min(
                        100,
                        node.depth * 12 +
                          (node.state === 'BRIDGED' ? 15 : 0) +
                          Math.round(node.errorRate * 40)
                      )
                    : 100);
                return (
                  <g>
                    <text
                      x={11}
                      y={54}
                      fill={errPct > 20 ? '#EF4444' : errPct > 0 ? '#F59E0B' : '#94A3B8'}
                      fontSize={8}
                      fontWeight={600}
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      ERR:{errPct}%
                    </text>
                    <text
                      x={w - 7}
                      y={54}
                      textAnchor="end"
                      fill={delayPct >= 50 ? '#EF4444' : delayPct >= 25 ? '#F59E0B' : '#22D3EE'}
                      fontSize={8}
                      fontWeight={600}
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      DLY:{delayPct}%
                    </text>
                  </g>
                );
              })()}

              {/* Tarjan Articulation Point Badge */}
              {isAp && (
                <g transform={`translate(${w - 22}, -8)`}>
                  <rect width={22} height={13} fill="#F59E0B" />
                  <text
                    x={11}
                    y={9.5}
                    textAnchor="middle"
                    fill="#0B0D0F"
                    fontSize={8}
                    fontWeight={700}
                    fontFamily="IBM Plex Mono, monospace"
                  >
                    AP
                  </text>
                </g>
              )}
            </g>
          );
        })}
        </g>
      </svg>

      {/* Canvas Legend */}
      <div className="canvas-legend">
        <div className="legend-item">
          <span className="legend-swatch" style={{ background: '#22D3EE' }} />
          <span>Active Uplink</span>
        </div>
        <div className="legend-item">
          <span className="legend-swatch" style={{ background: '#F59E0B' }} />
          <span>Bridged / Degraded</span>
        </div>
        <div className="legend-item">
          <span className="legend-swatch" style={{ background: '#A78BFA' }} />
          <span>Isolated Local Buffer</span>
        </div>
        <div className="legend-item">
          <span className="legend-swatch" style={{ background: '#EF4444' }} />
          <span>Dead / Cut Link (click link to toggle)</span>
        </div>
        <div className="legend-item">
          <span style={{ color: '#F59E0B', fontWeight: 700 }}>AP</span>
          <span>Tarjan Articulation Point</span>
        </div>
      </div>
    </div>
  );
};
