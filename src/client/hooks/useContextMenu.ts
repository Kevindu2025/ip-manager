import { useState, useCallback, useRef } from 'react';

export function useContextMenu<T = string>() {
  const [ctxTarget, setCtxTarget] = useState<{ x: number; y: number } | null>(null);
  const [ctxItem, setCtxItem] = useState<T | null>(null);
  const ref = useRef<{ x: number; y: number } | null>(null);

  const onContextMenu = useCallback((e: React.MouseEvent, item?: T) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.min(e.clientX, window.innerWidth - 180);
    const y = Math.min(e.clientY, window.innerHeight - 140);
    setCtxTarget({ x, y });
    ref.current = { x: e.clientX, y: e.clientY };
    if (item !== undefined) setCtxItem(item);
  }, []);

  const closeContextMenu = useCallback(() => {
    setCtxTarget(null);
    setCtxItem(null);
  }, []);

  return { ctxTarget, ctxItem, onContextMenu, closeContextMenu, setCtxItem };
}
