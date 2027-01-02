export type FloatingControlId = 'growth-orb' | 'quick-add';

export type FloatingPosition = {
  x: number;
  y: number;
};

export type FloatingControlPrefs = {
  position: FloatingPosition | null;
  hidden: boolean;
};

export type FloatingControlsState = Record<FloatingControlId, FloatingControlPrefs>;

export const FLOATING_CONTROLS_EVENT = 'halotasks:floating-controls-updated';

const STORAGE_PREFIX = 'halotasks:floating_controls:';
const DEFAULT_MARGIN = 8;

export function createDefaultFloatingControls(): FloatingControlsState {
  return {
    'growth-orb': { position: null, hidden: false },
    'quick-add': { position: null, hidden: false },
  };
}

function storageKeyForUser(userId: string | null | undefined): string | null {
  if (!userId || typeof userId !== 'string') return null;
  return `${STORAGE_PREFIX}${userId}`;
}

function isValidPosition(value: unknown): value is FloatingPosition {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { x?: unknown; y?: unknown };
  return (
    typeof candidate.x === 'number' &&
    Number.isFinite(candidate.x) &&
    typeof candidate.y === 'number' &&
    Number.isFinite(candidate.y)
  );
}

export function loadFloatingControls(userId: string | null | undefined): FloatingControlsState {
  const defaults = createDefaultFloatingControls();
  const key = storageKeyForUser(userId);
  if (!key) return defaults;

  try {
    const raw = localStorage.getItem(key);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<Record<FloatingControlId, Partial<FloatingControlPrefs>>>;
    if (!parsed || typeof parsed !== 'object') return defaults;

    for (const id of ['growth-orb', 'quick-add'] as const) {
      const entry = parsed[id];
      if (!entry || typeof entry !== 'object') continue;
      defaults[id] = {
        position: isValidPosition(entry.position) ? { x: entry.position.x, y: entry.position.y } : null,
        hidden: Boolean(entry.hidden),
      };
    }
    return defaults;
  } catch {
    return defaults;
  }
}

export function saveFloatingControls(
  userId: string | null | undefined,
  state: FloatingControlsState,
): void {
  const key = storageKeyForUser(userId);
  if (!key) return;

  try {
    localStorage.setItem(key, JSON.stringify(state));
    window.dispatchEvent(new CustomEvent(FLOATING_CONTROLS_EVENT, { detail: { userId } }));
  } catch {
    // Ignore storage quota or disabled storage errors.
  }
}

export function clampFloatingPosition(
  position: FloatingPosition,
  size: { width: number; height: number },
  viewport: { width: number; height: number } = {
    width: typeof window !== 'undefined' ? window.innerWidth : 1024,
    height: typeof window !== 'undefined' ? window.innerHeight : 768,
  },
  margin: number = DEFAULT_MARGIN,
): FloatingPosition {
  const safeWidth = Math.max(0, size.width);
  const safeHeight = Math.max(0, size.height);
  const maxX = Math.max(margin, viewport.width - safeWidth - margin);
  const maxY = Math.max(margin, viewport.height - safeHeight - margin);

  return {
    x: Math.min(Math.max(margin, Math.round(position.x)), maxX),
    y: Math.min(Math.max(margin, Math.round(position.y)), maxY),
  };
}
