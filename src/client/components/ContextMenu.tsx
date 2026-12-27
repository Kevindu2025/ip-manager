import React, { useEffect, useRef, useState } from 'react';
import { makeStyles, tokens, Button } from '@fluentui/react-components';

export interface ContextMenuItem {
  key: string;
  label: string;
  icon?: React.ReactElement;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

const useStyles = makeStyles({
  overlay: {
    position: 'fixed',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 2000,
  },
  menu: {
    position: 'fixed',
    zIndex: 2001,
    minWidth: '180px',
    background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: '6px',
    boxShadow: tokens.shadow64,
    padding: '4px',
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  item: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '6px 10px',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '13px',
    border: 'none',
    background: 'transparent',
    width: '100%',
    textAlign: 'left',
    color: tokens.colorNeutralForeground1,
    fontFamily: 'inherit',
  },
  itemDanger: { color: tokens.colorPaletteRedForeground1 },
  itemDisabled: { opacity: 0.4, cursor: 'default' },
  divider: { height: '1px', background: tokens.colorNeutralStroke1, margin: '2px 0' },
});

interface ContextMenuProps {
  items: ContextMenuItem[];
  target: { x: number; y: number } | null;
  onClose: () => void;
}

export function ContextMenu({ items, target, onClose }: ContextMenuProps) {
  const styles = useStyles();
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });

  useEffect(() => {
    if (!target || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const x = Math.min(target.x, window.innerWidth - rect.width - 8);
    const y = Math.min(target.y, window.innerHeight - rect.height - 8);
    setPos({ x, y });
  }, [target]);

  if (!target) return null;

  return (
    <>
      <div
        className={styles.overlay}
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div ref={menuRef} className={styles.menu} style={{ left: pos.x, top: pos.y }}>
        {items.map((item, i) =>
          i > 0 && items[i - 1].key !== 'divider' ? null : item.key === 'divider' ? (
            <div key={i} className={styles.divider} />
          ) : (
            <button
              key={item.key}
              className={`${styles.item} ${item.danger ? styles.itemDanger : ''} ${item.disabled ? styles.itemDisabled : ''}`}
              disabled={item.disabled}
              onClick={() => {
                if (!item.disabled) {
                  item.onClick();
                  onClose();
                }
              }}
              onMouseEnter={(e) => {
                (e.currentTarget as HTMLElement).style.background = tokens.colorNeutralBackground1Hover;
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLElement).style.background = 'transparent';
              }}
            >
              {item.icon && <span style={{ fontSize: '16px', display: 'flex' }}>{item.icon}</span>}
              {item.label}
            </button>
          ),
        )}
      </div>
    </>
  );
}
