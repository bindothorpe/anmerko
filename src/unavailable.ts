import { extensionApi } from './platform';
import { applyThemePreference, normalizeThemePreference, onSystemThemeChange, THEME_KEY, type ThemePreference } from './theme';

const api = extensionApi();
let themePreference: ThemePreference = 'system';
function renderTheme() { applyThemePreference(document.documentElement, themePreference); }
renderTheme();
onSystemThemeChange(() => { if (themePreference === 'system') renderTheme(); });
api.storage.local.get(THEME_KEY).then(values => {
  themePreference = normalizeThemePreference(values[THEME_KEY]);
  renderTheme();
}).catch(() => {});
api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[THEME_KEY]) return;
  themePreference = normalizeThemePreference(changes[THEME_KEY].newValue);
  renderTheme();
});
