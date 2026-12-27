import React, { useState } from 'react';
import { HostForm } from '../Host/HostForm';
import { FileUpload } from '../File/FileUpload';

function notifyRefresh(type: 'host' | 'file') {
  window.dispatchEvent(new CustomEvent('ipm:refresh', { detail: { type } }));
}

export function FAB() {
  const [hostOpen, setHostOpen] = useState(false);
  const [fileOpen, setFileOpen] = useState(false);

  return (
    <>
      <div className="fab-root">
        <button className="fab-btn" type="button">
          <span className="fab-icon">+</span>
          <span className="fab-options">
            <span
              className="fab-option"
              onClick={(e) => {
                e.stopPropagation();
                setHostOpen(true);
              }}
            >
              注册主机
            </span>
            <span
              className="fab-option"
              onClick={(e) => {
                e.stopPropagation();
                setFileOpen(true);
              }}
            >
              上传文件
            </span>
          </span>
        </button>
      </div>

      {hostOpen && (
        <HostForm open={hostOpen} onClose={() => setHostOpen(false)} onCreated={() => notifyRefresh('host')} />
      )}
      {fileOpen && (
        <FileUpload open={fileOpen} onClose={() => setFileOpen(false)} onUploaded={() => notifyRefresh('file')} />
      )}
    </>
  );
}
