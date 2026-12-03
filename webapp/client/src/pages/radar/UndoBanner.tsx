import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

export interface UndoBannerState {
  id: number;
  message: string;
  onUndo: () => Promise<void> | void;
}

interface UndoBannerProps {
  banner: UndoBannerState | null;
  onDismiss: () => void;
}

export default function UndoBanner({ banner, onDismiss }: UndoBannerProps) {
  const [dragX, setDragX] = useState<number>(0);
  const [dragging, setDragging] = useState<boolean>(false);
  const [flyingOut, setFlyingOut] = useState<boolean>(false);
  const [undoing, setUndoing] = useState<boolean>(false);
  const startXRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    setDragX(0);
    setDragging(false);
    setFlyingOut(false);
    setUndoing(false);

    if (!banner) return undefined;

    timerRef.current = window.setTimeout(() => {
      onDismiss();
    }, 6000);

    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [banner, onDismiss]);

  if (!banner) return null;

  const pauseTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const resumeTimer = () => {
    pauseTimer();
    timerRef.current = window.setTimeout(() => {
      onDismiss();
    }, 4500);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest('button')) return;
    pauseTimer();
    startXRef.current = e.clientX;
    setDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragX(e.clientX - startXRef.current);
  };

  const handlePointerEnd = () => {
    if (!dragging) return;
    setDragging(false);
    if (Math.abs(dragX) > 68) {
      setFlyingOut(true);
      setDragX(dragX > 0 ? 320 : -320);
      window.setTimeout(() => {
        onDismiss();
      }, 180);
    } else {
      setDragX(0);
      resumeTimer();
    }
  };

  const handleUndoClick = async () => {
    if (undoing) return;
    pauseTimer();
    setUndoing(true);
    try {
      await banner.onUndo();
    } finally {
      onDismiss();
    }
  };

  const opacity: number = flyingOut ? 0 : Math.max(0.2, 1 - Math.abs(dragX) / 180);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-14 z-50 flex justify-center px-4 sm:bottom-5">
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        style={{
          transform: `translateX(${dragX}px)`,
          opacity,
          touchAction: 'pan-y',
          transition: dragging ? 'none' : 'transform 180ms ease, opacity 180ms ease',
        }}
        className="pointer-events-auto flex w-full max-w-md cursor-grab items-center justify-between gap-3 rounded-lg border border-[#334155] bg-[#1E293B] px-4 py-2.5 text-xs text-white shadow-lg select-none active:cursor-grabbing"
      >
        <span className="min-w-0 flex-1 truncate">{banner.message}</span>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={undoing}
            onClick={() => void handleUndoClick()}
            className="cursor-pointer rounded px-2 py-1 text-xs font-semibold text-[#60A5FA] transition hover:bg-[#334155] disabled:opacity-50"
          >
            {undoing ? '恢复中...' : '撤销'}
          </button>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={onDismiss}
            className="cursor-pointer rounded p-1 text-[#94A3B8] transition hover:bg-[#334155] hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
