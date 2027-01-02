# Theme model (Issues #82 and #83)

Code: `halotasks-client/src/theme.ts`, `halotasks-client/index.html` (pre-paint script), `halotasks-client/src/styles/tokens.css`.

## Two independent choices

| Choice | Values | Default | Where it is set |
| --- | --- | --- | --- |
| Mode | `system`, `light`, `dark` | `system` | Settings > Appearance > Theme |
| Time-based | on / off | off | Settings > Appearance > Time-based theme |

A third, optional value exists only while Time-based is on: a **palette picked by hand** (Settings > Appearance > Palette). `null` means Automatic.

Mode picks the monochrome look (`light-mono` or `dark-mono`); System follows the device (`prefers-color-scheme`).
Time-based, when on, uses the four coloured palettes by local hour.

## Precedence (first match wins)

1. Session-only preview (Home page palette dots). Never saved; cleared when leaving the page.
2. Time-based on: the palette picked by hand if there is one, else by the clock: sunrise 05-10, midday 10-16, sunset 16-21, night 21-05.
3. Mode: `light` gives `light-mono`, `dark` gives `dark-mono`, `system` gives whichever the device reports.

A hand-picked palette stays (across reloads, on this device) until the person chooses Automatic, or switches Time-based off, or switches it on again: both switches clear it, so turning Time-based on always starts on Automatic. It is ignored and never applied while Time-based is off.

While Time-based is on, the saved mode is kept but has no effect. Turning Time-based off brings it back.

## Applied values

`<html data-theme>` is one of `light-mono`, `dark-mono`, `sunrise`, `midday`, `sunset`, `night`. The browser `theme-color` meta follows it.
The monochrome themes define 30 grey and status seed colours each (`--mono-*`). One shared block maps the seeds onto every `--color-*` token, so a new token needs one mapping line, not one per theme.
Without JavaScript the page falls back to `light-mono`.

## Storage (per device, localStorage)

| Key | Meaning |
| --- | --- |
| `halotasks:theme_mode` | `system`, `light` or `dark` |
| `halotasks:theme_time_based` | `'true'` or `'false'` |
| `halotasks:theme_palette` | `sunrise`, `midday`, `sunset` or `night`; absent means Automatic. Read only while Time-based is on, removed by Automatic and by every Time-based switch |
| `halotasks:theme_override` | legacy, read only for migration |
| `halotasks:theme_adaptive` | legacy, read only for migration |

The preference is not synced to the account.

## Migration from the old model

Runs once, only when both new keys are absent, then the new keys are written.

- Pinned `night` becomes dark mode, Time-based off.
- Pinned `sunrise`, `midday` or `sunset` becomes light mode, Time-based off.
- Nothing pinned becomes System. Time-based is on only if the legacy adaptive key was exactly `'true'`.

Users who never saved anything are not silently time-based.

## Startup and updates

- `index.html` runs a small inline script before React loads to set `data-theme` and `theme-color` without a flash. It only reads storage. `theme.bootstrap.test.ts` runs it against the TypeScript rules for every saved state, OS setting and hour.
- `useAdaptiveTheme` follows OS changes, wakes at the next hour boundary only while Time-based is on, re-checks on `visibilitychange`, and syncs other tabs through the `storage` event.

## Known limits

- `manifest.json` `theme_color` is static.
- Because the preference is per device, a new browser starts on System.
