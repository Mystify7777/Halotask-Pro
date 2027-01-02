import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../store/authStore';
import {
  createDefaultFloatingControls,
  FLOATING_CONTROLS_EVENT,
  loadFloatingControls,
  saveFloatingControls,
  type FloatingControlId,
  type FloatingControlsState,
  type FloatingPosition,
} from '../utils/floatingControls';

export function useFloatingControls() {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const [controls, setControls] = useState<FloatingControlsState>(() =>
    loadFloatingControls(userId),
  );
  const controlsRef = useRef(controls);
  controlsRef.current = controls;

  // Reload isolated per-user preferences whenever the signed-in user changes.
  useEffect(() => {
    const loaded = loadFloatingControls(userId);
    controlsRef.current = loaded;
    setControls(loaded);
  }, [userId]);

  // Keep AppLayout and SettingsPage synchronized within the same tab.
  useEffect(() => {
    const handleSync = (event: Event) => {
      const detail = (event as CustomEvent<{ userId?: string | null }>).detail;
      if (detail?.userId !== userId) return;
      const loaded = loadFloatingControls(userId);
      controlsRef.current = loaded;
      setControls(loaded);
    };

    window.addEventListener(FLOATING_CONTROLS_EVENT, handleSync);
    return () => window.removeEventListener(FLOATING_CONTROLS_EVENT, handleSync);
  }, [userId]);

  const updateControls = useCallback(
    (updater: (current: FloatingControlsState) => FloatingControlsState) => {
      const next = updater(controlsRef.current);
      controlsRef.current = next;
      setControls(next);
      saveFloatingControls(userId, next);
    },
    [userId],
  );

  const setPosition = useCallback(
    (id: FloatingControlId, position: FloatingPosition) => {
      updateControls((current) => ({
        ...current,
        [id]: { ...current[id], position },
      }));
    },
    [updateControls],
  );

  const setHidden = useCallback(
    (id: FloatingControlId, hidden: boolean) => {
      updateControls((current) => ({
        ...current,
        [id]: { ...current[id], hidden },
      }));
    },
    [updateControls],
  );

  const resetPositions = useCallback(() => {
    updateControls((current) => ({
      'growth-orb': { ...current['growth-orb'], position: null },
      'quick-add': { ...current['quick-add'], position: null },
    }));
  }, [updateControls]);

  const restoreAll = useCallback(() => {
    const defaults = createDefaultFloatingControls();
    updateControls((current) => ({
      'growth-orb': { ...current['growth-orb'], hidden: defaults['growth-orb'].hidden },
      'quick-add': { ...current['quick-add'], hidden: defaults['quick-add'].hidden },
    }));
  }, [updateControls]);

  return {
    controls,
    setPosition,
    setHidden,
    resetPositions,
    restoreAll,
  };
}
