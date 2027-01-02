import { useTheme } from '../App';
import type { ThemeMode } from '../theme';
import { useAuthStore } from '../store/authStore';
import type { CSSProperties } from 'react';
import TimeZoneSetting from '../components/settings/TimeZoneSetting';
import ChangePasswordForm from '../components/settings/ChangePasswordForm';
import ProjectNotificationSettings from '../components/settings/ProjectNotificationSettings';
import { featureStatusFor, useFeatureStore } from '../projects/projectsFeature';

const MODE_OPTIONS: readonly { mode: ThemeMode; label: string; detail: string; dot: string }[] = [
  { mode: 'system', label: 'System', detail: '', dot: '#8F8F8F' },
  { mode: 'light', label: 'Light Monochrome', detail: 'Clean, neutral light', dot: '#E5E5E5' },
  { mode: 'dark', label: 'Dark Monochrome', detail: 'Subdued charcoal dark', dot: '#262626' },
];

export default function SettingsPage() {
  const { theme, mode, timeBased, palette, systemDark, setMode, setTimeBased, setPalette, themes } = useTheme();
  const user = useAuthStore((s) => s.user);
  // Passive read: AppLayout asks the server once per session; this page never starts that request itself.
  const generation = useAuthStore((s) => s.sessionGeneration);
  const projectsEnabled = useFeatureStore((s) => featureStatusFor(s, generation)) === 'enabled';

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
              Off by default. When on, HaloTask uses its Sunrise, Midday, Sunset and Night colours by your local time, and you
              can pick one by hand. It ignores the choice above until you turn it off.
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

        {timeBased ? (
          <fieldset className="theme-mode-fieldset">
            <legend className="setting-label">Palette</legend>
            <span id="theme-palette-desc" className="setting-desc">
              Automatic follows the time of day. Pick a palette to keep it until you choose Automatic or switch Time-based off and on again.
            </span>
            <div className="theme-card-grid theme-card-grid--modes">
              {[{ name: null, label: 'Automatic', time: `By your local time (now ${appliedConfig?.label ?? 'the current palette'})`, dot: '#8F8F8F' }, ...themes.map((t) => ({ name: t.name, label: t.label, time: t.timeRange, dot: t.dotColor }))].map((option) => {
                const selected = palette === option.name;
                return (
                  <label
                    key={option.label}
                    className={`theme-card theme-card--mode${selected ? ' theme-card--active' : ''}`}
                    style={{ '--theme-dot-color': option.dot } as CSSProperties}
                  >
                    <input
                      type="radio"
                      name="theme-palette"
                      className="visually-hidden"
                      checked={selected}
                      onChange={() => setPalette(option.name)}
                      aria-describedby="theme-palette-desc"
                    />
                    <span className="theme-card-dot" aria-hidden="true" />
                    <span className="theme-card-label">{option.label}</span>
                    <span className="theme-card-time">{option.time}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        ) : (
          <ul className="theme-time-legend" aria-label="Time-based theme schedule">
            {themes.map((themeConfig) => (
            <li key={themeConfig.name} style={{ '--theme-dot-color': themeConfig.dotColor } as CSSProperties}>
              <span className="theme-card-dot" aria-hidden="true" />
              {themeConfig.label} <span className="theme-legend-range">{themeConfig.timeRange}</span>
            </li>
          ))}
        </ul>
        )}

        <p className="setting-status" role="status">
          {timeBased
            ? palette
              ? `Time-based theme is on: using ${appliedConfig?.label ?? palette} because you picked it. Choose Automatic to follow the clock again. Your ${modeLabel} choice applies again when you turn Time-based off.`
              : `Time-based theme is on: using ${appliedConfig?.label ?? 'the current'} colours for this time of day. Your ${modeLabel} choice applies again when you turn it off.`
            : mode === 'system'
              ? `Using ${appliedLabel}, because your device is set to ${systemDark ? 'dark' : 'light'}.`
              : `Using ${appliedLabel}.`}
        </p>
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
