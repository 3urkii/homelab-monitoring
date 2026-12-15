// Home: Open-Meteo forecast for the header chip (public/weather.js) and the Today card.
const WMO_LABELS = {
  0: 'clear', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'rime fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 56: 'freezing drizzle', 57: 'freezing drizzle',
  61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains',
  80: 'rain showers', 81: 'rain showers', 82: 'heavy showers', 85: 'snow showers', 86: 'snow showers',
  95: 'thunderstorm', 96: 'thunder + hail', 99: 'thunder + hail',
};

function weatherGlance(w) {
  const c = w?.current;
  if (!c) return { status: 'down', lines: [[{ dim: 'no forecast' }]], action: 'weather' };
  const t = (v) => (typeof v === 'number' ? `${Math.round(v)}°` : '--°');
  const d = w.daily || {};
  const lines = [[{ strong: t(c.temperature_2m) }, ` ${WMO_LABELS[c.weather_code] || '—'}`, { dim: ` · feels ${t(c.apparent_temperature)}` }]];
  if (Array.isArray(d.temperature_2m_max)) {
    const rain = d.precipitation_probability_max?.[0];
    lines.push(['today ', { strong: t(d.temperature_2m_min[0]) }, ' – ', { strong: t(d.temperature_2m_max[0]) }, typeof rain === 'number' ? ` · ${rain}% rain` : '']);
  }
  return {
    status: w.stale ? 'degraded' : 'up',
    hero: { value: t(c.temperature_2m), label: WMO_LABELS[c.weather_code] || '' },
    lines,
    foot: w.label ? w.label : 'open-meteo',
    action: 'weather',
  };
}

// Daily brief: now, today's range, and hourly rain from the current hour to 19:00 (at least
// 12 hours). Hours are the forecast location's local time (Open-Meteo timezone=auto).
const RAIN_PCT = 50;
function weatherBrief(w, now = Date.now()) {
  const c = w?.current;
  if (!c) return null;
  const r = (v) => (typeof v === 'number' ? Math.round(v) : null);
  const d = w.daily || {};
  const local = new Date(now + (w.utcOffsetS || 0) * 1000);
  const hourKey = local.toISOString().slice(0, 13) + ':00';
  const time = w.hourly?.time || [];
  const pcts = w.hourly?.precipitation_probability || [];
  const startIdx = time.indexOf(hourKey);
  const count = Math.max(12, 19 - local.getUTCHours() + 1);
  const hours = startIdx < 0 ? [] : time.slice(startIdx, startIdx + count).map((t, i) => ({
    h: Number(t.slice(11, 13)),
    pct: typeof pcts[startIdx + i] === 'number' ? pcts[startIdx + i] : 0,
  }));
  const wet = hours.find((x) => x.pct >= RAIN_PCT);
  return {
    temp: r(c.temperature_2m),
    feels: r(c.apparent_temperature),
    code: c.weather_code,
    isDay: c.is_day !== 0,
    label: WMO_LABELS[c.weather_code] || '',
    hi: r(d.temperature_2m_max?.[0]),
    lo: r(d.temperature_2m_min?.[0]),
    rain: wet ? { fromHour: wet.h, pct: Math.max(...hours.map((x) => x.pct)) } : null,
    hours,
    unit: w.unit === 'fahrenheit' ? 'F' : 'C',
    stale: !!w.stale,
  };
}

module.exports = {
  id: 'weather',
  title: 'weather',
  area: 'home',
  enabled: (config) => !!config.weather,
  weatherGlance,
  weatherBrief,

  setup({ app, config }) {
    const WEATHER_TTL_MS = 10 * 60 * 1000;
    let weatherCache = null;
    let weatherCacheAt = 0;
    let weatherInflight = null;

    async function fetchWeather() {
      const unit = config.weather.unit || 'celsius';
      const url = new URL('https://api.open-meteo.com/v1/forecast');
      url.searchParams.set('latitude', String(config.weather.latitude));
      url.searchParams.set('longitude', String(config.weather.longitude));
      url.searchParams.set('current', 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day');
      url.searchParams.set('daily', 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset');
      url.searchParams.set('hourly', 'precipitation_probability,weather_code');
      url.searchParams.set('temperature_unit', unit);
      url.searchParams.set('wind_speed_unit', 'kmh');
      url.searchParams.set('timezone', 'auto');
      url.searchParams.set('forecast_days', '7');
      const resp = await globalThis.fetch(url.toString(), { signal: AbortSignal.timeout(8000) });
      if (!resp.ok) throw new Error(`Open-Meteo HTTP ${resp.status}`);
      const data = await resp.json();
      return {
        label: config.weather.label || null,
        unit,
        current: data.current || null,
        daily: data.daily || null,
        hourly: data.hourly || null,
        utcOffsetS: Number(data.utc_offset_seconds) || 0,
        fetchedAt: Date.now(),
      };
    }

    // Cached for 10 minutes and shared by the route and the Today card. When a refresh fails,
    // the last good forecast is returned marked stale; with nothing cached, the error is thrown.
    async function getWeather() {
      const now = Date.now();
      if (weatherCache && now - weatherCacheAt < WEATHER_TTL_MS) return weatherCache;
      try {
        if (!weatherInflight) {
          weatherInflight = fetchWeather().finally(() => { weatherInflight = null; });
        }
        const fresh = await weatherInflight;
        weatherCache = fresh;
        weatherCacheAt = Date.now();
        return weatherCache;
      } catch (err) {
        if (weatherCache) return { ...weatherCache, stale: true, error: err.message };
        throw err;
      }
    }

    app.get('/api/weather', async (_req, res) => {
      try {
        res.json(await getWeather());
      } catch (err) {
        res.status(502).json({ error: err.message });
      }
    });

    return {
      glance: async () => weatherGlance(await getWeather()),
      brief: async () => weatherBrief(await getWeather()),
    };
  },
};
