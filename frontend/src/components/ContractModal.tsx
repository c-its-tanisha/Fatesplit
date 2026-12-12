import React from 'react';
import { BACKEND_WS_CONTRACT } from '../sim/backendAdapter';

interface ContractModalProps {
  open: boolean;
  onClose: () => void;
}

export const ContractModal: React.FC<ContractModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="section-hdr" style={{ marginBottom: 4 }}>
          <span className="section-title" style={{ color: 'var(--cyan)' }}>
            PYTHON BACKEND WEBSOCKET CONTRACT (network_simulator.py)
          </span>
          <button className="ctrl-btn" onClick={onClose}>
            Close
          </button>
        </div>
        <p style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
          Share this schema with your backend teammate so{' '}
          <code className="mono">DepthAwareRFIDNetwork</code> can stream live snapshots into the
          frontend when switched to <code className="mono">LIVE BACKEND (WS)</code> mode.
        </p>
        <pre className="code-pre">{BACKEND_WS_CONTRACT}</pre>
      </div>
    </div>
  );
};
