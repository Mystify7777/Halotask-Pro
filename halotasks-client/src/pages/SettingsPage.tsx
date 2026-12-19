import { useTheme } from '../App';
import { useAuthStore } from '../store/authStore';
import type { CSSProperties } from 'react';
import TimeZoneSetting from '../components/settings/TimeZoneSetting';
import ChangePasswordForm from '../components/settings/ChangePasswordForm';
import ProjectNotificationSettings from '../components/settings/ProjectNotificationSettings';
import { featureStatusFor, useFeatureStore } from '../projects/projectsFeature';

export default function SettingsPage() {
  const { theme, isOverridden, isAdaptive, setThemeOverride, setAdaptive, themes } = useTheme();
  const user = useAuthStore((s) => s.user);
  // Passive read: AppLayout asks the server once per session; this page never starts that request itself.
  const generation = useAuthStore((s) => s.sessionGeneration);
  const projectsEnabled = useFeatureStore((s) => featureStatusFor(s, generation)) === 'enabled';

  const currentThemeConfig = themes.find((t) => t.name === theme);

  return (
    <div className="settings-page">
      <section className="settings-section panel">
        <h2>Appearance</h2>

        <div className="setting-row setting-row--top">
          <div className="setting-info">
            <label
              htmlFor="adaptive-theme-toggle"
              className="setting-label"
              style={{ cursor: 'pointer' }}
            >
              Adaptive theme
            </label>
            <span id="adaptive-theme-desc" className="setting-desc">
              Changes theme automatically based on time of day
            </span>
          </div>
          <label className="toggle-switch">
            <input
              id="adaptive-theme-toggle"
              type="checkbox"
              checked={isAdaptive}
              onChange={(e) => setAdaptive(e.target.checked)}
              aria-describedby="adaptive-theme-desc"
            />
            <span className="toggle-track">
              <span className="toggle-thumb" />
            </span>
          </label>
        </div>

        <hr className="setting-divider" />

        {isOverridden && (
          <div className="setting-override-banner" role="status">
            <span>
              {currentThemeConfig?.emoji} Theme manually set to <strong>{currentThemeConfig?.label}</strong>
            </span>
            <button type="button" className="ghost-btn btn-sm" onClick={() => setThemeOverride(null)}>
              Reset to auto
            </button>
          </div>
        )}

        <div className="theme-card-grid" role="group" aria-label="Select theme">
          {themes.map((themeConfig) => {
            const isActive = theme === themeConfig.name;

            return (
              <button
                key={themeConfig.name}
                type="button"
                className={`theme-card${isActive ? ' theme-card--active' : ''}`}
                style={{ '--theme-dot-color': themeConfig.dotColor } as CSSProperties}
                onClick={() => {
                  if (isOverridden && isActive) {
                    setThemeOverride(null);
                  } else {
                    setThemeOverride(themeConfig.name);
                  }
                }}
                aria-pressed={isActive}
                aria-label={
                  isActive
                    ? `${themeConfig.label} — current theme`
                    : `Switch to ${themeConfig.label} theme`
                }
              >
                <span className="theme-card-dot" aria-hidden="true" />
                <span className="theme-card-emoji" aria-hidden="true">
                  {themeConfig.emoji}
                </span>
                <span className="theme-card-label" aria-hidden="true">{themeConfig.label}</span>
                <span className="theme-card-time" aria-hidden="true">{themeConfig.timeRange}</span>
              </button>
            );
          })}
        </div>

        <p className="setting-status">
          {isOverridden
            ? `Using ${currentThemeConfig?.label} theme (manually set)`
            : isAdaptive
              ? `Using ${currentThemeConfig?.label} theme (adaptive)`
              : `Using ${currentThemeConfig?.label} theme (adaptive off)`}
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
