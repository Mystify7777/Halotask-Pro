import { useTheme } from '../App';
import type { ThemeMode } from '../theme';
import { useAuthStore } from '../store/authStore';
import type { CSSProperties } from 'react';
import TimeZoneSetting from '../components/settings/TimeZoneSetting';
import ChangePasswordForm from '../components/settings/ChangePasswordForm';
import ProjectNotificationSettings from '../components/settings/ProjectNotificationSettings';
import { useFloatingControls } from '../hooks/useFloatingControls';
import { featureStatusFor, useFeatureStore } from '../projects/projectsFeature';

const MODE_OPTIONS: readonly { mode: ThemeMode; label: string; detail: string; dot: string }[] = [
  { mode: 'system', label: 'System', detail: '', dot: '#8F8F8F' },
  { mode: 'light', label: 'Light Monochrome', detail: 'Clean, neutral light', dot: '#E5E5E5' },
  { mode: 'dark', label: 'Dark Monochrome', detail: 'Subdued charcoal dark', dot: '#262626' },
];

export default function SettingsPage() {
  const { theme, mode, timeBased, systemDark, setMode, setTimeBased, themes } = useTheme();
  const user = useAuthStore((s) => s.user);
  // Passive read: AppLayout asks the server once per session; this page never starts that request itself.
  const generation = useAuthStore((s) => s.sessionGeneration);
  const projectsEnabled = useFeatureStore((s) => featureStatusFor(s, generation)) === 'enabled';
  const { controls, setHidden, resetPositions, restoreAll } = useFloatingControls();
  const hasCustomPositions =
    controls['growth-orb'].position !== null || controls['quick-add'].position !== null;
  const hasHiddenControls = controls['growth-orb'].hidden || controls['quick-add'].hidden;

  const appliedConfig = themes.find((t) => t.name === theme);
  const modeLabel = MODE_OPTIONS.find((option) => option.mode === mode)?.label ?? 'System';
  const appliedLabel = theme === 'dark-mono' ? 'Dark Monochrome' : theme === 'light-mono' ? 'Light Monochrome' : (appliedConfig?.label ?? theme);

  return (
    <div className="settings-page">
      <section className="settings-section panel">
        <h2>Appearance</h2>

        <fieldset className="theme-mode-fieldset">
          <legend className="setting-label">Theme</legend>
          <span id="theme-mode-desc" className="setting-desc">
            Choose how HaloTask looks. This is separate from the time of day.
          </span>
          <div className="theme-card-grid theme-card-grid--modes">
            {MODE_OPTIONS.map((option) => {
              const selected = mode === option.mode;
              const detail =
                option.mode === 'system' ? `Follows your device (currently ${systemDark ? 'dark' : 'light'})` : option.detail;
              return (
                <label
                  key={option.mode}
                  className={`theme-card theme-card--mode${selected ? ' theme-card--active' : ''}`}
                  style={{ '--theme-dot-color': option.dot } as CSSProperties}
                >
                  <input
                    type="radio"
                    name="theme-mode"
                    className="visually-hidden"
                    checked={selected}
                    onChange={() => setMode(option.mode)}
                    aria-describedby="theme-mode-desc"
                  />
                  <span className="theme-card-dot" aria-hidden="true" />
                  <span className="theme-card-label">{option.label}</span>
                  <span className="theme-card-time">{detail}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <hr className="setting-divider" />

        <div className="setting-row setting-row--top">
          <div className="setting-info">
            <label htmlFor="time-based-theme-toggle" className="setting-label" style={{ cursor: 'pointer' }}>
              Time-based theme
            </label>
            <span id="time-based-theme-desc" className="setting-desc">
              Off by default. When on, HaloTask uses its Sunrise, Midday, Sunset and Night colours by your local time and
              ignores the choice above until you turn it off.
            </span>
          </div>
          <label className="toggle-switch">
            <input
              id="time-based-theme-toggle"
              type="checkbox"
              checked={timeBased}
              onChange={(e) => setTimeBased(e.target.checked)}
              aria-describedby="time-based-theme-desc"
            />
            <span className="toggle-track">
              <span className="toggle-thumb" />
            </span>
          </label>
        </div>

        <ul className="theme-time-legend" aria-label="Time-based theme schedule">
          {themes.map((themeConfig) => (
            <li key={themeConfig.name} style={{ '--theme-dot-color': themeConfig.dotColor } as CSSProperties}>
              <span className="theme-card-dot" aria-hidden="true" />
              {themeConfig.label} <span className="theme-legend-range">{themeConfig.timeRange}</span>
            </li>
          ))}
        </ul>

        <p className="setting-status" role="status">
          {timeBased
            ? `Time-based theme is on: using ${appliedConfig?.label ?? 'the current'} colours for this time of day. Your ${modeLabel} choice applies again when you turn it off.`
            : mode === 'system'
              ? `Using ${appliedLabel}, because your device is set to ${systemDark ? 'dark' : 'light'}.`
              : `Using ${appliedLabel}.`}
        </p>

        <hr className="setting-divider" />

        <h3 className="setting-label">Floating controls</h3>

        <div className="setting-row">
          <div className="setting-info">
            <label htmlFor="toggle-growth-orb" className="setting-label" style={{ cursor: 'pointer' }}>
              Show Growth Tree button
            </label>
            <span className="setting-desc">Draggable XP &amp; tree progress orb</span>
          </div>
          <label className="toggle-switch">
            <input
              id="toggle-growth-orb"
              type="checkbox"
              checked={!controls['growth-orb'].hidden}
              onChange={(e) => setHidden('growth-orb', !e.target.checked)}
            />
            <span className="toggle-track">
              <span className="toggle-thumb" />
            </span>
          </label>
        </div>

        <div className="setting-row">
          <div className="setting-info">
            <label htmlFor="toggle-quick-add" className="setting-label" style={{ cursor: 'pointer' }}>
              Show Quick Add button
            </label>
            <span className="setting-desc">Floating (+) button for creating tasks</span>
          </div>
          <label className="toggle-switch">
            <input
              id="toggle-quick-add"
              type="checkbox"
              checked={!controls['quick-add'].hidden}
              onChange={(e) => setHidden('quick-add', !e.target.checked)}
            />
            <span className="toggle-track">
              <span className="toggle-thumb" />
            </span>
          </label>
        </div>

        <div className="setting-actions-row">
          {hasHiddenControls && (
            <button type="button" className="ghost-btn btn-sm" onClick={restoreAll}>
              Show all floating controls
            </button>
          )}
          <button
            type="button"
            className="ghost-btn btn-sm"
            onClick={resetPositions}
            disabled={!hasCustomPositions}
          >
            Reset floating control positions
          </button>
        </div>
      </section>

      <TimeZoneSetting />

      {projectsEnabled && <ProjectNotificationSettings />}

      <section className="settings-section panel">
        <h2>Account</h2>

        <div className="setting-row">
          <span className="setting-label">Name</span>
          <span className="setting-value">{user?.name ?? '—'}</span>
        </div>

        <hr className="setting-divider" />

        <div className="setting-row">
          <span className="setting-label">Email</span>
          <span className="setting-value">{user?.email ?? '—'}</span>
        </div>

        <hr className="setting-divider" />

        <h3 className="setting-label">Password</h3>
        <ChangePasswordForm />
      </section>
    </div>
  );
}
