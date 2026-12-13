import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MeshNode, MeshSnapshot } from '../types/mesh';
import { depthBonus } from '../sim/engine';

interface MeshCanvasProps {
  snapshot: MeshSnapshot;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  onToggleLink: (a: string, b: string) => void;
  onAddNode?: (nodeId: string, role: 'CHILD_BIDIR' | 'CHILD_RX', x: number, y: number) => void;
}

const BASE_W = 1120;
const BASE_H = 560;
const NODE_W = 136;
const NODE_H = 66;
const SCISSOR_CURSOR =
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='%23FF5C5C' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='6' cy='6' r='3'/%3E%3Ccircle cx='6' cy='18' r='3'/%3E%3Cline x1='20' y1='4' x2='8.12' y2='15.88'/%3E%3Cline x1='14.47' y1='14.48' x2='20' y2='20'/%3E%3Cline x1='8.12' y1='8.12' x2='12' y2='12'/%3E%3C/svg%3E") 12 12, crosshair`;
const DEPTH_Y: Record<number, number> = {
  0: 70,
  1: 196,
  2: 326,
  3: 454,
};

const DEPTH_LABELS: Array<{ depth: number; title: string }> = [
  { depth: 0, title: 'L0 Source' },
  { depth: 1, title: 'L1 Backbone' },
  { depth: 2, title: 'L2 Edge' },
  { depth: 3, title: 'L3 Leaf' },
];

interface NodeVisual {
  border: string;
  fill: string;
  dot: string;
  dashed?: boolean;
}

function getNodeVisual(node: MeshNode): NodeVisual {
  if (!node.alive || node.state === 'DEAD' || node.state === 'ORPHANED') {
    return {
      border: 'var(--fault)',
      fill: 'var(--fault-tint)',
      dot: 'var(--fault)',
    };
  }
  if (node.state === 'ISOLATED_LOCAL') {
    return {
      border: 'var(--text-muted)',
      fill: 'var(--isolated-tint)',
      dot: 'var(--warn)',
      dashed: true,
    };
  }
  if (
    node.state === 'BRIDGED' ||
    node.state === 'DEGRADED' ||
    node.state === 'ORPHAN_RECOVERY' ||
    node.state === 'UNKNOWN' ||
    node.state === 'UNCONFIRMED'
  ) {
    return {
      border: 'var(--warn)',
      fill: 'var(--warn-tint)',
      dot: 'var(--warn)',
      dashed: node.state === 'ORPHAN_RECOVERY' || node.state === 'UNKNOWN',
    };
  }
  return {
    border: 'var(--ok)',
    fill: 'var(--ok-tint)',
    dot: 'var(--ok)',
  };
}

type TooltipData =
  | {
      kind: 'node';
      x: number;
      y: number;
      node: MeshNode;
      uplinkRssi?: number;
    }
  | {
      kind: 'link';
      x: number;
      y: number;
      a: string;
      b: string;
      rssi: number;
      broken: boolean;
      parentDepth: number;
      pdr: number;
    };

export const MeshCanvas: React.FC<MeshCanvasProps> = ({
  snapshot,
  selectedNodeId,
  onSelectNode,
  onToggleLink,
  onAddNode,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({
    w: BASE_W,
    h: BASE_H,
  });
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [customPos, setCustomPos] = useState<Record<string, { x: number; y: number }>>({});
  const [helpOpen, setHelpOpen] = useState<boolean>(false);
  const [hoveredLinkKey, setHoveredLinkKey] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<TooltipData | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(false);
  const hasAutoFitRef = useRef<boolean>(false);

  const dragRef = useRef<{
    mode: 'none' | 'pan' | 'node';
    nodeId?: string;
    moved: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({ mode: 'none', moved: false, startX: 0, startY: 0, origX: 0, origY: 0 });

  const nodes = Object.values(snapshot.nodes);
  const reachedSet = useMemo(() => new Set(snapshot.reachedIds), [snapshot.reachedIds]);
  const apSet = useMemo(
    () => new Set(snapshot.audit.articulationPoints),
    [snapshot.audit.articulationPoints]
  );

  // Respect prefers-reduced-motion
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Track canvas container dimensions on load and resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setViewportSize({ w: width, h: height });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Non-overlapping coordinates per depth tier
  const coords = useMemo(() => {
    const map: Record<string, { x: number; y: number }> = {};
    const byDepth: Record<number, MeshNode[]> = {};
    for (const n of nodes) {
      const d = Math.max(0, Math.min(3, n.depth));
      if (!byDepth[d]) byDepth[d] = [];
      byDepth[d].push(n);
    }

    const minSpacing = 148;
    const leftBound = 165;
    const rightBound = BASE_W - 60;

    for (const [dStr, tier] of Object.entries(byDepth)) {
      const d = Number(dStr);
      const sorted = [...tier].sort(
        (a, b) => a.xHint - b.xHint || a.nodeId.localeCompare(b.nodeId)
      );
      const rawXs = sorted.map((n) => leftBound + (n.xHint / 100) * (rightBound - leftBound));

      for (let i = 1; i < rawXs.length; i++) {
        if (rawXs[i] - rawXs[i - 1] < minSpacing) {
          rawXs[i] = rawXs[i - 1] + minSpacing;
        }
      }
      const overflow = rawXs[rawXs.length - 1] - rightBound;
      if (overflow > 0) {
        const shift = Math.min(overflow, Math.max(0, rawXs[0] - leftBound));
        for (let i = 0; i < rawXs.length; i++) {
          rawXs[i] -= shift;
        }
      }

      sorted.forEach((n, idx) => {
        const autoPos = {
          x: Math.max(leftBound, rawXs[idx]),
          y: DEPTH_Y[d] ?? 454,
        };
        map[n.nodeId] = customPos[n.nodeId] ?? autoPos;
      });
    }
    return map;
  }, [nodes, customPos]);

  // Fit tree nicely inside the current viewport (leaving room for bottom-left legend)
  const fitTreeToCanvas = useCallback(() => {
    const pts = Object.values(coords);
    if (pts.length === 0) return;

    let minX = 12;
    let maxX = Math.max(...pts.map((p) => p.x + NODE_W / 2));
    let minY = Math.min(...pts.map((p) => p.y - NODE_H / 2));
    let maxY = Math.max(...pts.map((p) => p.y + NODE_H / 2));

    const padX = 36;
    const padTop = 36;
    const padBottom = 64;
    const contentW = Math.max(1, maxX - minX + padX * 2);
    const contentH = Math.max(1, maxY - minY + padTop + padBottom);

    const scale = Math.max(
      0.55,
      Math.min(1.6, Math.min(viewportSize.w / contentW, viewportSize.h / contentH))
    );

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    setZoom(scale);
    setPan({
      x: viewportSize.w / 2 - cx * scale,
      y: (viewportSize.h - 24) / 2 - cy * scale,
    });
  }, [coords, viewportSize]);

  // Auto-fit on load and on viewport resize only (never on node drag)
  const fitRef = useRef(fitTreeToCanvas);
  fitRef.current = fitTreeToCanvas;

  useEffect(() => {
    if (viewportSize.w > 0 && viewportSize.h > 0) {
      fitRef.current();
      hasAutoFitRef.current = true;
    }
  }, [viewportSize.w, viewportSize.h]);

  // Selected node's uplink links to SRC
  const pathLinks = useMemo(() => {
    const pNodes = new Set<string>();
    const pLinks = new Set<string>();
    if (!selectedNodeId || !snapshot.nodes[selectedNodeId]) {
      return pLinks;
    }
    let cur: string | null = selectedNodeId;
    while (cur && !pNodes.has(cur)) {
      pNodes.add(cur);
      const parentId: string | null = snapshot.nodes[cur]?.uplinkParent ?? null;
      if (parentId && snapshot.nodes[parentId]) {
        pLinks.add([cur, parentId].sort().join('::'));
      }
      cur = parentId;
    }
    return pLinks;
  }, [selectedNodeId, snapshot.nodes]);

  const rfLinks = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ a: string; b: string; key: string; rssi: number; broken: boolean }> = [];
    for (const n of nodes) {
      for (const [nbr, rssi] of Object.entries(n.rfRssi)) {
        if (!snapshot.nodes[nbr]) continue;
        const key = [n.nodeId, nbr].sort().join('::');
        if (seen.has(key)) continue;
        seen.add(key);
        const broken =
          n.brokenLinks.includes(nbr) || snapshot.nodes[nbr].brokenLinks.includes(n.nodeId);
        list.push({ a: n.nodeId, b: nbr, key, rssi, broken });
      }
    }
    return list;
  }, [nodes, snapshot.nodes]);

  const clampZoom = (z: number) => Math.max(0.45, Math.min(2.6, z));

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextZoom = clampZoom(zoom * factor);
    if (nextZoom === zoom || !svgRef.current) return;

    const rect = svgRef.current.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const ratio = nextZoom / zoom;

    setPan((prev) => ({
      x: cx - (cx - prev.x) * ratio,
      y: cy - (cy - prev.y) * ratio,
    }));
    setZoom(nextZoom);
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    e.preventDefault();
    setHelpOpen(false);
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
    e.preventDefault();
    e.stopPropagation();
    setHelpOpen(false);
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
    if (dragRef.current.mode === 'none') return;
    const dxPx = e.clientX - dragRef.current.startX;
    const dyPx = e.clientY - dragRef.current.startY;
    if (Math.hypot(dxPx, dyPx) > 4) {
      dragRef.current.moved = true;
    }

    if (dragRef.current.mode === 'pan') {
      setPan({
        x: dragRef.current.origX + dxPx,
        y: dragRef.current.origY + dyPx,
      });
    } else if (dragRef.current.mode === 'node' && dragRef.current.nodeId) {
      const targetId = dragRef.current.nodeId;
      setCustomPos((prev) => ({
        ...prev,
        [targetId]: {
          x: dragRef.current.origX + dxPx / zoom,
          y: dragRef.current.origY + dyPx / zoom,
        },
      }));
    }
  };

  const endDrag = () => {
    dragRef.current.mode = 'none';
    dragRef.current.nodeId = undefined;
  };

  const handleCanvasClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (dragRef.current.moved) return;
    if (e.target === svgRef.current) {
      onSelectNode(null);
    }
  };

  const localMousePos = (e: React.MouseEvent) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: Math.min(rect.width - 190, Math.max(12, e.clientX - rect.left + 14)),
      y: Math.min(rect.height - 96, Math.max(12, e.clientY - rect.top + 14)),
    };
  };

  const childCountMap = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const n of nodes) {
      if (n.alive && n.uplinkParent) {
        counts[n.uplinkParent] = (counts[n.uplinkParent] ?? 0) + 1;
      }
    }
    return counts;
  }, [nodes]);

  const nextNewNodeId = useCallback(
    (role: 'CHILD_BIDIR' | 'CHILD_RX') => {
      let idx = nodes.length + 1;
      const prefix = role === 'CHILD_RX' ? 'N_RX_' : 'N_';
      while (snapshot.nodes[`${prefix}${idx}`]) {
        idx += 1;
      }
      return `${prefix}${idx}`;
    },
    [nodes.length, snapshot.nodes]
  );

  const handleCanvasDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const role = e.dataTransfer.getData('application/fatesplit-node-role') as
      | 'CHILD_BIDIR'
      | 'CHILD_RX'
      | '';
    if (!role || !onAddNode) return;
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const wx = (e.clientX - rect.left - pan.x) / zoom;
    const wy = (e.clientY - rect.top - pan.y) / zoom;
    const newId = nextNewNodeId(role);
    setCustomPos((prev) => ({ ...prev, [newId]: { x: wx, y: wy } }));
    onAddNode(newId, role, wx, wy);
  };

  return (
    <div
      ref={containerRef}
      className="canvas-viewport"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/fatesplit-node-role')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDrop={handleCanvasDrop}
    >
      {/* Drag-and-Drop New Node Palette */}
      {onAddNode && (
        <div
          style={{
            position: 'absolute',
            top: 12,
            left: 12,
            zIndex: 12,
            display: 'flex',
            gap: 6,
            alignItems: 'center',
            background: 'rgba(15, 20, 26, 0.9)',
            border: '1px solid var(--border)',
            borderRadius: 8,
            padding: '5px 8px',
            backdropFilter: 'blur(6px)',
          }}
        >
          <span
            className="mono"
            style={{ fontSize: 10, color: 'var(--text-muted)', marginRight: 2 }}
          >
            ADD NODE (DRAG):
          </span>
          <button
            type="button"
            className="hud-btn"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('application/fatesplit-node-role', 'CHILD_BIDIR');
              e.dataTransfer.effectAllowed = 'copy';
            }}
            onClick={() => {
              const id = nextNewNodeId('CHILD_BIDIR');
              onAddNode(id, 'CHILD_BIDIR', 560, 326);
            }}
            title="Drag onto canvas (or click) to add a new Bidirectional node"
            style={{ cursor: 'grab' }}
          >
            + Bidir
          </button>
          <button
            type="button"
            className="hud-btn"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('application/fatesplit-node-role', 'CHILD_RX');
              e.dataTransfer.effectAllowed = 'copy';
            }}
            onClick={() => {
              const id = nextNewNodeId('CHILD_RX');
              onAddNode(id, 'CHILD_RX', 660, 454);
            }}
            title="Drag onto canvas (or click) to add a new RX-Only node"
            style={{ cursor: 'grab' }}
          >
            + RX
          </button>
        </div>
      )}

      {/* Compact Floating Zoom Toolbar */}
      <div className="camera-hud">
        <button
          className="hud-btn"
          onClick={() => setZoom((z) => clampZoom(z * 1.18))}
          title="Zoom in"
        >
          +
        </button>
        <span className="hud-zoom-readout">{Math.round(zoom * 100)}%</span>
        <button
          className="hud-btn"
          onClick={() => setZoom((z) => clampZoom(z / 1.18))}
          title="Zoom out"
        >
          −
        </button>
        <button className="hud-btn" onClick={fitTreeToCanvas} title="Fit topology">
          Fit
        </button>
        {Object.keys(customPos).length > 0 && (
          <button
            className="hud-btn active"
            onClick={() => setCustomPos({})}
            title="Reset node positions"
          >
            Auto-align
          </button>
        )}
        <button
          className={`hud-btn ${helpOpen ? 'active' : ''}`}
          onClick={() => setHelpOpen((v) => !v)}
          title="Canvas controls"
        >
          ?
        </button>
      </div>

      {/* Interaction Help Popover */}
      {helpOpen && (
        <div className="help-popover">
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Topology controls</div>
          <ul>
            <li>Click a node to inspect and highlight its uplink path</li>
            <li>Drag any node to reposition it freely</li>
            <li>Drag empty space to pan, scroll to zoom</li>
            <li>Click any link or dBm pill to cut or heal it</li>
          </ul>
        </div>
      )}

      {/* Hover Tooltip */}
      {tooltip && (
        <div className="canvas-tooltip" style={{ left: tooltip.x, top: tooltip.y }}>
          {tooltip.kind === 'node' ? (
            <>
              <div className="tooltip-title">{tooltip.node.nodeId}</div>
              <div className="tooltip-row">
                <span>Layer</span>
                <span className="mono">L{tooltip.node.depth}</span>
              </div>
              <div className="tooltip-row">
                <span>Connected via</span>
                <span className="mono">{tooltip.node.uplinkParent ?? 'Main hub'}</span>
              </div>
              <div className="tooltip-row">
                <span>Signal</span>
                <span className="mono">
                  {tooltip.uplinkRssi !== undefined ? `${tooltip.uplinkRssi} dBm` : '—'}
                </span>
              </div>
              <div className="tooltip-row">
                <span>Delivery</span>
                <span className="mono">{Math.round(tooltip.node.pdr * 100)}%</span>
              </div>
            </>
          ) : (
            <>
              <div className="tooltip-title">
                {tooltip.a} ↔ {tooltip.b}
              </div>
              <div className="tooltip-row">
                <span>RSSI</span>
                <span className="mono">{tooltip.rssi} dBm</span>
              </div>
              <div className="tooltip-row">
                <span>Parent depth</span>
                <span className="mono">{tooltip.parentDepth}</span>
              </div>
              <div className="tooltip-row">
                <span>PDR</span>
                <span className="mono">{Math.round(tooltip.pdr * 100)}%</span>
              </div>
              <div className="tooltip-row">
                <span>Status</span>
                <span className="mono">{tooltip.broken ? 'Cut' : 'Active'}</span>
              </div>
            </>
          )}
        </div>
      )}

      <svg
        ref={svgRef}
        width={viewportSize.w}
        height={viewportSize.h}
        style={{
          display: 'block',
          cursor: dragRef.current.mode === 'pan' ? 'grabbing' : 'grab',
        }}
        onWheel={handleWheel}
        onMouseDown={handleCanvasMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={endDrag}
        onClick={handleCanvasClick}
        onMouseLeave={() => {
          endDrag();
          setTooltip(null);
        }}
      >
        <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
          {/* Depth Tier Guides */}
          {DEPTH_LABELS.map(({ depth, title }) => {
            const y = DEPTH_Y[depth];
            return (
              <g key={depth}>
                <line
                  x1={10}
                  y1={y - 52}
                  x2={BASE_W - 20}
                  y2={y - 52}
                  stroke="var(--border)"
                  strokeWidth={1}
                  strokeOpacity={0.5}
                />
                <text
                  x={14}
                  y={y - 4}
                  fill="var(--text)"
                  fontSize={12}
                  fontWeight={600}
                  fontFamily="var(--font-sans)"
                >
                  {title}
                </text>
                <text
                  x={14}
                  y={y + 13}
                  fill="var(--text-muted)"
                  fontSize={12}
                  fontFamily="var(--font-mono)"
                >
                  +{depthBonus(depth)}
                </text>
              </g>
            );
          })}

          {/* RF Links Layer */}
          {rfLinks.map(({ a, b, key, rssi, broken }) => {
            const pa = coords[a];
            const pb = coords[b];
            if (!pa || !pb) return null;

            const na = snapshot.nodes[a];
            const nb = snapshot.nodes[b];
            const isActiveUplink =
              (na.uplinkParent === b && na.alive && nb.alive) ||
              (nb.uplinkParent === a && na.alive && nb.alive);
            const onSelectedPath = pathLinks.has(key);

            const mx = (pa.x + pb.x) / 2;
            const my = (pa.y + pb.y) / 2;

            let stroke = 'var(--border)';
            let strokeWidth = 1.2;
            let dash: string | undefined = '3 4';
            let baseOpacity = 0.55;
            let animatePacket = false;
            let packetMode: 'uplink' | 'rx_only' | 'bidir' = 'uplink';
            let packetFrom = pa;
            let packetTo = pb;

            if (broken) {
              stroke = 'var(--fault)';
              strokeWidth = 1.8;
              dash = '5 4';
              baseOpacity = 0.95;
            } else if (isActiveUplink) {
              const childNode = na.uplinkParent === b ? na : nb;
              const parentNode = na.uplinkParent === b ? nb : na;
              packetFrom = coords[childNode.nodeId];
              packetTo = coords[parentNode.nodeId];

              if (childNode.role === 'CHILD_RX') {
                packetMode = 'rx_only';
              } else if (childNode.role === 'CHILD_BIDIR') {
                packetMode = 'bidir';
              } else {
                packetMode = 'uplink';
              }

              if (childNode.cb.state === 'OPEN') {
                stroke = 'var(--fault)';
                strokeWidth = 1.8;
                dash = '5 4';
                baseOpacity = 0.95;
                animatePacket = false;
              } else if (childNode.state === 'BRIDGED' || childNode.state === 'ISOLATED_LOCAL') {
                stroke = 'var(--warn)';
                strokeWidth = 2;
                dash = '5 4';
                baseOpacity = 0.95;
                animatePacket = childNode.state === 'BRIDGED';
              } else {
                stroke = reachedSet.has(childNode.nodeId) ? 'var(--ok)' : 'var(--text-muted)';
                strokeWidth = onSelectedPath ? 2.6 : 2;
                dash = undefined;
                baseOpacity = 0.95;
                animatePacket = reachedSet.has(childNode.nodeId);
              }
            }

            const isHovered = hoveredLinkKey === key;
            const highlightColor = broken ? 'var(--ok)' : 'var(--fault)';
            const finalStroke = isHovered ? highlightColor : stroke;
            const finalWidth = isHovered ? Math.max(strokeWidth + 1.2, 3) : strokeWidth;
            const finalOpacity = isHovered ? 1 : baseOpacity;
            const childForTip = na.uplinkParent === b ? na : nb;
            const parentForTip = na.uplinkParent === b ? nb : na;

            return (
              <g
                key={key}
                style={{ cursor: SCISSOR_CURSOR }}
                opacity={finalOpacity}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!dragRef.current.moved) onToggleLink(a, b);
                }}
                onMouseEnter={(e) => {
                  setHoveredLinkKey(key);
                  const pos = localMousePos(e);
                  setTooltip({
                    kind: 'link',
                    x: pos.x,
                    y: pos.y,
                    a,
                    b,
                    rssi,
                    broken,
                    parentDepth: parentForTip.depth,
                    pdr: childForTip.pdr,
                  });
                }}
                onMouseLeave={() => {
                  setHoveredLinkKey(null);
                  setTooltip(null);
                }}
              >
                <line
                  x1={pa.x}
                  y1={pa.y}
                  x2={pb.x}
                  y2={pb.y}
                  stroke="transparent"
                  strokeWidth={14}
                />
                <line
                  x1={pa.x}
                  y1={pa.y}
                  x2={pb.x}
                  y2={pb.y}
                  stroke={finalStroke}
                  strokeWidth={finalWidth}
                  strokeDasharray={dash}
                />

                {/* Travelling packet dot(s) on active uplinks */}
                {animatePacket && !reducedMotion && (
                  <>
                    {(packetMode === 'uplink' || packetMode === 'bidir') && (
                      <circle r={3.2} fill={stroke} className="packet-dot">
                        <animateMotion
                          key={`${key}-up-${snapshot.tick}`}
                          dur="1.6s"
                          repeatCount="indefinite"
                          path={`M ${packetFrom.x} ${packetFrom.y} L ${packetTo.x} ${packetTo.y}`}
                        />
                      </circle>
                    )}
                    {(packetMode === 'rx_only' || packetMode === 'bidir') && (
                      <circle r={3.2} fill={stroke} className="packet-dot">
                        <animateMotion
                          key={`${key}-dn-${snapshot.tick}`}
                          dur="1.6s"
                          begin={packetMode === 'bidir' ? '0.8s' : '0s'}
                          repeatCount="indefinite"
                          path={`M ${packetTo.x} ${packetTo.y} L ${packetFrom.x} ${packetFrom.y}`}
                        />
                      </circle>
                    )}
                  </>
                )}

                {(isActiveUplink || onSelectedPath || broken || isHovered) && (
                  <g transform={`translate(${mx}, ${my})`}>
                    <rect
                      x={-26}
                      y={-10}
                      width={52}
                      height={20}
                      rx={4}
                      fill="var(--panel)"
                      stroke={
                        isHovered
                          ? highlightColor
                          : broken
                          ? 'var(--fault)'
                          : onSelectedPath
                          ? 'var(--accent)'
                          : 'var(--border)'
                      }
                      strokeWidth={isHovered ? 1.5 : 1}
                    />
                    <text
                      x={0}
                      y={4}
                      textAnchor="middle"
                      fill={isHovered ? highlightColor : broken ? 'var(--fault)' : 'var(--text)'}
                      fontSize={12}
                      fontFamily="var(--font-mono)"
                    >
                      {broken ? 'Cut' : `${rssi}`}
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
            const vis = getNodeVisual(node);
            const isAp = apSet.has(node.nodeId);
            const parentNode = node.uplinkParent ? snapshot.nodes[node.uplinkParent] : undefined;
            const uplinkRssi = parentNode ? parentNode.rfRssi[node.nodeId] : undefined;

            return (
              <g
                key={node.nodeId}
                transform={`translate(${pos.x - NODE_W / 2}, ${pos.y - NODE_H / 2})`}
                style={{ cursor: 'move' }}
                opacity={1}
                onMouseDown={(e) => handleNodeMouseDown(e, node.nodeId, pos.x, pos.y)}
                onMouseEnter={(e) => {
                  const tp = localMousePos(e);
                  setTooltip({
                    kind: 'node',
                    x: tp.x,
                    y: tp.y,
                    node,
                    uplinkRssi,
                  });
                }}
                onMouseLeave={() => setTooltip(null)}
              >
                {/* 1s Visual Adoption Beacon Ring (only when a parent died & this neighbor is ready to accept) */}
                {node.alive && node.adoptionBeaconActive && !reducedMotion && (
                  <rect
                    x={-2}
                    y={-2}
                    width={NODE_W + 4}
                    height={NODE_H + 4}
                    rx={10}
                    fill="none"
                    stroke={node.role === 'SOURCE' ? 'var(--accent)' : 'var(--ok)'}
                    strokeWidth={1.2}
                    opacity={0.5}
                  >
                    <animate
                      attributeName="x"
                      from="-2"
                      to="-14"
                      dur="1s"
                      repeatCount="indefinite"
                    />
                    <animate
                      attributeName="y"
                      from="-2"
                      to="-14"
                      dur="1s"
                      repeatCount="indefinite"
                    />
                    <animate
                      attributeName="width"
                      from={NODE_W + 4}
                      to={NODE_W + 28}
                      dur="1s"
                      repeatCount="indefinite"
                    />
                    <animate
                      attributeName="height"
                      from={NODE_H + 4}
                      to={NODE_H + 28}
                      dur="1s"
                      repeatCount="indefinite"
                    />
                    <animate
                      attributeName="opacity"
                      from="0.65"
                      to="0"
                      dur="1s"
                      repeatCount="indefinite"
                    />
                  </rect>
                )}

                {isSelected && (
                  <rect
                    x={-4}
                    y={-4}
                    width={NODE_W + 8}
                    height={NODE_H + 8}
                    rx={11}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth={2}
                    className="selection-ring"
                  />
                )}

                <rect
                  x={0}
                  y={0}
                  width={NODE_W}
                  height={NODE_H}
                  rx={8}
                  fill={vis.fill}
                  stroke={isSelected ? 'var(--accent)' : vis.border}
                  strokeWidth={isSelected ? 2 : 1.4}
                  strokeDasharray={vis.dashed ? '4 3' : undefined}
                />

                {/* Status Dot */}
                <circle cx={14} cy={19} r={4} fill={vis.dot} />

                {/* Node Name (>= 12px) */}
                <text
                  x={24}
                  y={23}
                  fill="var(--text)"
                  fontSize={12.5}
                  fontWeight={600}
                  fontFamily="var(--font-mono)"
                >
                  {node.nodeId}
                </text>

                {/* Role & Depth */}
                <text
                  x={12}
                  y={42}
                  fill="var(--text-muted)"
                  fontSize={12}
                  fontFamily="var(--font-sans)"
                >
                  {node.role === 'CHILD_RX'
                    ? 'RX only'
                    : node.role === 'SOURCE'
                    ? 'Source'
                    : node.role === 'PARENT' && (childCountMap[node.nodeId] ?? 0) > 0 && node.depth >= 2
                    ? 'Subparent'
                    : node.role === 'PARENT' && node.depth <= 1
                    ? 'Parent'
                    : 'Bidirectional'}
                </text>

                <text
                  x={NODE_W - 10}
                  y={42}
                  textAnchor="end"
                  fill="var(--text-muted)"
                  fontSize={12}
                  fontFamily="var(--font-mono)"
                >
                  d{node.depth}
                </text>

                {/* Error % & Delay % */}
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
                        x={12}
                        y={56}
                        fill={errPct > 20 ? 'var(--fault)' : errPct > 0 ? 'var(--warn)' : 'var(--text-muted)'}
                        fontSize={12}
                        fontFamily="var(--font-mono)"
                      >
                        E:{errPct}%
                      </text>
                      <text
                        x={NODE_W - 10}
                        y={56}
                        textAnchor="end"
                        fill={delayPct >= 50 ? 'var(--fault)' : delayPct >= 25 ? 'var(--warn)' : 'var(--text-muted)'}
                        fontSize={12}
                        fontFamily="var(--font-mono)"
                      >
                        D:{delayPct}%
                      </text>
                    </g>
                  );
                })()}

                {/* Live Action Pill (easy-to-read visual status of Beacon / HB / CB / Reparent) */}
                {node.lastAction && node.lastAction !== 'IDLE' && (
                  <g transform={`translate(0, ${NODE_H + 5})`}>
                    <rect
                      x={0}
                      y={0}
                      width={NODE_W}
                      height={15}
                      rx={4}
                      fill="rgba(11, 15, 20, 0.92)"
                      stroke={
                        node.lastAction.includes('CB') ||
                        node.lastAction.includes('MISS') ||
                        node.lastAction.includes('WDT')
                          ? 'var(--fault)'
                          : node.lastAction.includes('HYST') || node.lastAction.includes('BRIDGE')
                          ? 'var(--warn)'
                          : 'var(--border)'
                      }
                      strokeWidth={0.9}
                    />
                    <text
                      x={NODE_W / 2}
                      y={10.5}
                      textAnchor="middle"
                      fill="#e2e8f0"
                      fontSize={9}
                      fontFamily="var(--font-mono)"
                    >
                      {node.lastAction.length > 20
                        ? `${node.lastAction.slice(0, 19)}…`
                        : node.lastAction}
                    </text>
                  </g>
                )}

                {/* Single Point of Failure Indicator */}
                {isAp && (
                  <g transform={`translate(${NODE_W - 28}, -9)`}>
                    <rect
                      width={32}
                      height={16}
                      rx={4}
                      fill="var(--panel-raised)"
                      stroke="var(--warn)"
                      strokeWidth={1}
                    />
                    <text
                      x={16}
                      y={12}
                      textAnchor="middle"
                      fill="var(--warn)"
                      fontSize={11}
                      fontWeight={600}
                      fontFamily="var(--font-sans)"
                    >
                      SPOF
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </g>
      </svg>

      {/* Small Floating Key Bottom-Left */}
      <div className="canvas-legend">
        <div className="legend-item">
          <span className="legend-line" style={{ background: 'var(--ok)' }} />
          <span>Active connection</span>
        </div>
        <div className="legend-item">
          <span className="legend-line dashed-amber" />
          <span>Backup / offline</span>
        </div>
        <div className="legend-item">
          <span className="legend-line dashed-red" />
          <span>Cut link</span>
        </div>
        <div className="legend-item">
          <span style={{ color: 'var(--warn)', fontWeight: 600 }}>SPOF</span>
          <span>Critical device</span>
        </div>
      </div>
    </div>
  );
};
