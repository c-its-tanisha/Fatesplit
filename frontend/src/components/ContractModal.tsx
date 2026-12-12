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
        <div className="section-hdr" style={{ marginBottom: 6 }}>
          <span className="section-title">Node.js backend API contract</span>
          <button className="ctrl-btn" onClick={onClose}>
            Close
          </button>
        </div>
        <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>
          Endpoints used by Live WS mode in <code className="mono">backend/src/server.js</code>.
        </p>
        <pre className="code-pre">{BACKEND_WS_CONTRACT}</pre>
      </div>
    </div>
  );
};
