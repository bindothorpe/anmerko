export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_KEY = 'anmerko:theme';
const DARK_QUERY = '(prefers-color-scheme: dark)';

export function normalizeThemePreference(value: unknown): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function systemPrefersDark(): boolean {
  return typeof matchMedia === 'function' && matchMedia(DARK_QUERY).matches;
}

export function resolveTheme(preference: ThemePreference, dark = systemPrefersDark()): ResolvedTheme {
  return preference === 'system' ? (dark ? 'dark' : 'light') : preference;
}

export function applyThemePreference(root: HTMLElement, preference: ThemePreference, dark = systemPrefersDark()): ResolvedTheme {
  const resolved = resolveTheme(preference, dark);
  root.dataset.theme = resolved;
  root.dataset.themePreference = preference;
  return resolved;
}

export function onSystemThemeChange(listener: () => void, signal?: AbortSignal): void {
  if (typeof matchMedia !== 'function') return;
  matchMedia(DARK_QUERY).addEventListener('change', listener, { signal });
}
