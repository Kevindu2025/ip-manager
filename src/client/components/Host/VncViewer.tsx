import React, { useEffect, useRef } from 'react';
import RFB from '@novnc/novnc';
import { getAuthToken } from '../../api/tokenSafe';

interface VncViewerProps {
  hostId: string;
  vmIndex?: number;
}

export function VncViewer({ hostId, vmIndex = 0 }: VncViewerProps) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const rfbRef = useRef<any>(null);

  useEffect(() => {
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${wsProto}//${window.location.host}/api/v1/ws/vnc/${hostId}/${vmIndex}`;

    if (!canvasRef.current) return;
    const el = canvasRef.current;

    try {
      const rfb = new RFB(el, url, {
        credentials: { password: '' },
        wsProtocols: ['Bearer.' + getAuthToken()],
      });

      rfb.viewOnly = false;
      rfb.scaleViewport = true;
      rfb.resizeSession = true;

      rfb.addEventListener('connect', () => {
        console.log('VNC connected');
      });

      rfb.addEventListener('disconnect', () => {
        console.log('VNC disconnected');
      });

      rfb.addEventListener('securityfailure', (e: CustomEvent) => {
        console.error('VNC security failure:', e.detail);
      });

      rfbRef.current = rfb;
    } catch (err) {
      console.error('Failed to load noVNC:', err);
    }

    return () => {
      if (rfbRef.current) {
        try {
          rfbRef.current.disconnect();
        } catch {}
        rfbRef.current = null;
      }
    };
  }, [hostId, vmIndex]);

  return <div ref={canvasRef} style={{ width: '100%', height: '100%', background: '#000' }} />;
}
