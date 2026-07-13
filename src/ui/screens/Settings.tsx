import { useState, type ChangeEvent } from 'react';
import { loadSettings, saveSettings } from '../../persistence/settings';
import { applyChromeTheme, THEME_IDS, THEMES, themeById, type ThemeId } from '../theme';
import { HARD_MIN_FONT_PX, MAX_FONT_PX } from '../autofit';

export interface SettingsProps {
  onRecalibrate(): void;
  onCredits(): void;
  onBack(): void;
}

function formatOffset(offsetMs: number): string {
  if (offsetMs < 0) return `−${Math.abs(offsetMs)} ms`;
  if (offsetMs > 0) return `+${offsetMs} ms`;
  return '0 ms';
}

export function Settings({ onRecalibrate, onCredits, onBack }: SettingsProps) {
  const [settings, setSettings] = useState(loadSettings);

  function changeVolume(event: ChangeEvent<HTMLInputElement>): void {
    setSettings(saveSettings({ volume: Number(event.currentTarget.value) / 100 }));
  }

  function changeApproachTime(event: ChangeEvent<HTMLInputElement>): void {
    setSettings(saveSettings({ approachSec: Number(event.currentTarget.value) }));
  }

  function changeTheme(theme: ThemeId): void {
    const next = saveSettings({ theme });
    setSettings(next);
    applyChromeTheme(themeById(next.theme)); // live: chrome recolors instantly
  }

  function toggleVibe(event: ChangeEvent<HTMLInputElement>): void {
    setSettings(saveSettings({ vibeEffects: event.currentTarget.checked }));
  }

  function toggleFontCap(event: ChangeEvent<HTMLInputElement>): void {
    setSettings(saveSettings({ fontCap: event.currentTarget.checked ? 24 : null }));
  }

  function changeFontCap(event: ChangeEvent<HTMLInputElement>): void {
    setSettings(saveSettings({ fontCap: Number(event.currentTarget.value) }));
  }

  const volumePercent = Math.round(settings.volume * 100);

  return (
    <div className="settings">
      <h1 className="settings-title">Settings</h1>

      <div className="settings-panel">
        <div className="settings-control">
          <div className="settings-control-header">
            <label htmlFor="settings-volume">Volume</label>
            <output htmlFor="settings-volume">{volumePercent}%</output>
          </div>
          <input
            id="settings-volume"
            className="settings-slider"
            type="range"
            min="0"
            max="100"
            step="1"
            value={volumePercent}
            onChange={changeVolume}
          />
        </div>

        <div className="settings-control">
          <div className="settings-control-header">
            <label htmlFor="settings-approach-time">Lookahead</label>
            <output htmlFor="settings-approach-time">{settings.approachSec.toFixed(1)} s</output>
          </div>
          <input
            id="settings-approach-time"
            className="settings-slider"
            type="range"
            min="0.5"
            max="2.5"
            step="0.1"
            value={settings.approachSec}
            onChange={changeApproachTime}
          />
        </div>

        <div className="settings-control">
          <div className="settings-control-header">
            <span id="settings-theme-label">Theme</span>
          </div>
          <div
            className="settings-theme-row"
            role="radiogroup"
            aria-labelledby="settings-theme-label"
          >
            {THEME_IDS.map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={settings.theme === id}
                aria-pressed={settings.theme === id}
                className="settings-theme-button"
                onClick={() => changeTheme(id)}
              >
                {THEMES[id].label}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-control">
          <div className="settings-control-header">
            <label htmlFor="settings-vibe-toggle">Vibe effects</label>
            <output>{settings.vibeEffects ? 'On' : 'Off'}</output>
          </div>
          <label className="settings-font-cap-toggle">
            <input
              id="settings-vibe-toggle"
              type="checkbox"
              checked={settings.vibeEffects}
              onChange={toggleVibe}
            />
            Combo streak visuals on the screen edges
          </label>
        </div>

        <div className="settings-control">
          <div className="settings-control-header">
            <label htmlFor="settings-font-cap-toggle">Max font size</label>
            <output>
              {settings.fontCap === null ? 'Auto' : `${settings.fontCap} px`}
            </output>
          </div>
          <label className="settings-font-cap-toggle">
            <input
              id="settings-font-cap-toggle"
              type="checkbox"
              checked={settings.fontCap !== null}
              onChange={toggleFontCap}
            />
            Cap the auto-fitted play font
          </label>
          {settings.fontCap !== null && (
            <input
              id="settings-font-cap"
              className="settings-slider"
              type="range"
              min={HARD_MIN_FONT_PX}
              max={MAX_FONT_PX}
              step="1"
              value={settings.fontCap}
              onChange={changeFontCap}
              aria-label="Font size cap in pixels"
            />
          )}
        </div>

        <div className="settings-offset">
          <span>Input offset: {formatOffset(settings.userOffsetMs)}</span>
          <button type="button" onClick={onRecalibrate}>Recalibrate</button>
        </div>

        {/* The music is CC BY 4.0 — the attribution has to be reachable from
            inside the app, not only from the repo. */}
        <div className="settings-offset">
          <span>Music, licences and third-party code</span>
          <button type="button" onClick={onCredits}>Credits</button>
        </div>
      </div>

      <button type="button" onClick={onBack}>Back to menu</button>
    </div>
  );
}
