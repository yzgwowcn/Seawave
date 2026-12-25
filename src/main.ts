import './style.css';
import { OceanBackground } from './OceanBackground';
import { QualitySetting, WeatherPresetName } from './environment/EnvironmentState';
import { WEATHER_PRESET_ORDER } from './environment/WeatherPresets';
import { WeatherControls } from './ui/WeatherControls';
import { DebugPanel } from './ui/DebugPanel';

declare global {
  interface Window {
    __SEAWAVE__?: OceanBackground;
  }
}

function parseQueryParams(): {
  weather: WeatherPresetName;
  quality: QualitySetting;
  hideUi: boolean;
  showFps: boolean;
  showDebug: boolean;
} {
  const params = new URLSearchParams(window.location.search);
  const rawWeather = params.get('weather') as WeatherPresetName | null;
  const weather: WeatherPresetName =
    rawWeather && WEATHER_PRESET_ORDER.includes(rawWeather)
      ? rawWeather
      : 'sunny';

  const rawQuality = params.get('quality') as QualitySetting | null;
  const validQualities: QualitySetting[] = ['auto', 'high', 'medium', 'low'];
  const quality: QualitySetting =
    rawQuality && validQualities.includes(rawQuality) ? rawQuality : 'auto';

  return {
    weather,
    quality,
    hideUi: params.get('ui') === '0',
    showFps: params.get('fps') === '1',
    showDebug: params.get('debug') === '1',
  };
}

const config = parseQueryParams();
const backgroundContainer = document.querySelector<HTMLElement>('#background');
const uiRoot = document.querySelector<HTMLElement>('#ui-root');

const ocean = new OceanBackground({
  container: backgroundContainer,
  weather: config.weather,
  quality: config.quality,
  interactive: true,
});

window.__SEAWAVE__ = ocean;

if (uiRoot) {
  const debugPanel = new DebugPanel(ocean);
  const controls = new WeatherControls({
    root: uiRoot,
    ocean,
    onToggleDebug: () => debugPanel.toggle(),
    getTransitionDuration: () => debugPanel.transitionDuration,
  });

  if (config.hideUi) {
    controls.setUiHidden(true);
  }
  if (config.showFps) {
    controls.toggleFps(true);
  }
  if (config.showDebug) {
    debugPanel.setVisible(true);
    controls.setDebugActive(true);
  }

  // Convenient keyboard shortcuts for previewing & live testing
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
      return;
    }
    const key = e.key.toLowerCase();
    if (key === 'h') {
      controls.toggleUiHidden();
    } else if (key === 'd') {
      const open = debugPanel.toggle();
      controls.setDebugActive(open);
    } else if (key === 'f') {
      controls.toggleFps();
    } else if (key >= '1' && key <= '6') {
      const idx = Number(key) - 1;
      const preset = WEATHER_PRESET_ORDER[idx];
      if (preset) {
        ocean.setWeather(preset, { duration: debugPanel.transitionDuration });
      }
    }
  });
}

export { OceanBackground };
