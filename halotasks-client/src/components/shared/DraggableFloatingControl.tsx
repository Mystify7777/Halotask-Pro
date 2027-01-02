import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { clampFloatingPosition, type FloatingPosition } from '../../utils/floatingControls';

const DRAG_THRESHOLD_PX = 6;
const KEYBOARD_NUDGE_PX = 16;
const DEFAULT_FALLBACK_SIZE = { width: 64, height: 64 };

type DraggableFloatingControlProps = {
  id: string;
  label: string;
  className?: string;
  position: FloatingPosition | null;
  hidden: boolean;
  onPositionChange: (position: FloatingPosition) => void;
  onHide: () => void;
  children: ReactNode;
};

export default function DraggableFloatingControl({
  id,
  label,
  className = '',
  position,
  hidden,
  onPositionChange,
  onHide,
  children,
}: DraggableFloatingControlProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [livePosition, setLivePosition] = useState<FloatingPosition | null>(position);
  const [isDragging, setIsDragging] = useState(false);

  const dragSessionRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originLeft: number;
    originTop: number;
    width: number;
    height: number;
    moved: boolean;
    lastPos: FloatingPosition;
  } | null>(null);

  const suppressNextClickRef = useRef(false);

  useEffect(() => {
    if (!isDragging) {
      setLivePosition(position);
    }
  }, [position, isDragging]);

  // Clamp restored or resized positions so controls never become unreachable off-screen.
  useEffect(() => {
    if (hidden || !position) return;

    const clampToViewport = () => {
      const rect = rootRef.current?.getBoundingClientRect();
      const size =
        rect && rect.width > 0 && rect.height > 0
          ? { width: rect.width, height: rect.height }
          : DEFAULT_FALLBACK_SIZE;
      const clamped = clampFloatingPosition(position, size);
      if (clamped.x !== position.x || clamped.y !== position.y) {
        onPositionChange(clamped);
      }
    };

    clampToViewport();
    window.addEventListener('resize', clampToViewport);
    return () => window.removeEventListener('resize', clampToViewport);
  }, [hidden, position, onPositionChange]);

  if (hidden) {
    return null;
  }

  const measureSize = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      return { width: rect.width, height: rect.height };
    }
    return DEFAULT_FALLBACK_SIZE;
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest('[data-floating-hide="true"]')) return;

    const el = rootRef.current;
    if (!el) return;

    const rect = el.getBoundingClientRect();
    const originLeft = position?.x ?? rect.left;
    const originTop = position?.y ?? rect.top;
    const size = measureSize();

    suppressNextClickRef.current = false;
    dragSessionRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originLeft,
      originTop,
      width: size.width,
      height: size.height,
      moved: false,
      lastPos: { x: originLeft, y: originTop },
    };

    try {
      el.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore pointer capture errors in synthetic test environments.
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    const dx = event.clientX - session.startX;
    const dy = event.clientY - session.startY;

    if (!session.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) {
      return;
    }

    if (!session.moved) {
      session.moved = true;
      setIsDragging(true);
    }

    event.preventDefault();

    const next = clampFloatingPosition(
      { x: session.originLeft + dx, y: session.originTop + dy },
      { width: session.width, height: session.height },
    );
    session.lastPos = next;
    setLivePosition(next);
  };

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    dragSessionRef.current = null;
    try {
      rootRef.current?.releasePointerCapture?.(event.pointerId);
    } catch {
      // Ignore release errors.
    }

    if (session.moved) {
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 0);
      setIsDragging(false);
      if (commit) {
        onPositionChange(session.lastPos);
      } else {
        setLivePosition(position);
      }
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!event.altKey) return;
    const step = event.shiftKey ? KEYBOARD_NUDGE_PX * 2 : KEYBOARD_NUDGE_PX;
    let dx = 0;
    let dy = 0;
    if (event.key === 'ArrowLeft') dx = -step;
    else if (event.key === 'ArrowRight') dx = step;
    else if (event.key === 'ArrowUp') dy = -step;
    else if (event.key === 'ArrowDown') dy = step;
    else return;

    event.preventDefault();
    const rect = rootRef.current?.getBoundingClientRect();
    const originLeft = position?.x ?? rect?.left ?? 0;
    const originTop = position?.y ?? rect?.top ?? 0;
    const next = clampFloatingPosition(
      { x: originLeft + dx, y: originTop + dy },
      measureSize(),
    );
    setLivePosition(next);
    onPositionChange(next);
  };

  const activePosition = livePosition
    ? clampFloatingPosition(livePosition, measureSize())
    : null;

  const positionStyle: CSSProperties | undefined = activePosition
    ? {
        left: `${activePosition.x}px`,
        top: `${activePosition.y}px`,
        right: 'auto',
        bottom: 'auto',
      }
    : undefined;

  return (
    <div
      ref={rootRef}
      data-floating-control={id}
      className={`floating-control ${className}${isDragging ? ' is-dragging' : ''}`}
      style={positionStyle}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finishDrag(e, true)}
      onPointerCancel={(e) => finishDrag(e, false)}
      onKeyDown={handleKeyDown}
      onClickCapture={(event) => {
        if (suppressNextClickRef.current) {
          suppressNextClickRef.current = false;
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {children}
      <button
        type="button"
        data-floating-hide="true"
        className="floating-control-hide"
        aria-label={`Hide ${label}`}
        title={`Hide ${label}`}
        onClick={(event) => {
          event.stopPropagation();
          onHide();
        }}
      >
        ×
      </button>
    </div>
  );
}
