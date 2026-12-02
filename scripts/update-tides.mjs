import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const projectRoot = process.argv[2] && !process.argv[2].startsWith('-') ? path.resolve(process.argv[2]) : path.resolve('.');
const targetPath = path.join(projectRoot, 'data', 'tides.json');
const OSF_MAX_AGE_MS = 30 * 60 * 1000;

function loadStationCoordinates() {
  const portTidesPath = path.join(projectRoot, 'js', 'port-tides.js');
  if (!fs.existsSync(portTidesPath)) return {};
  try {
    const src = fs.readFileSync(portTidesPath, 'utf8');
    const match = src.match(/var NATIONAL_TIDE_STATIONS\s*=\s*(\[[\s\S]*?\]);/);
    if (!match) return {};
    const context = {};
    vm.runInNewContext(`stations = ${match[1]};`, context);
    const map = {};
    for (const st of context.stations || []) {
      if (st && st.id) map[st.id] = st;
    }
    return map;
  } catch (err) {
    console.warn('[OSF] Failed to load station coordinates from js/port-tides.js:', err.message);
    return {};
  }
}

function degreesToCardinal(deg) {
  if (!Number.isFinite(deg)) return null;
  const cardinals = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const idx = Math.round(((deg % 360) + 360) % 360 / 22.5) % 16;
  return cardinals[idx];
}

async function getIncoisModelFileNames() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const yyyymmdd = d.toISOString().slice(0, 10).replace(/-/g, '');
  let ww3File = `rsmc_combined_ww3_${yyyymmdd}.nc`;
  let currentsFile = `CURRENTS_NIO_${yyyymmdd}.nc`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    const [ww3Res, curRes] = await Promise.allSettled([
      fetch('https://incois.gov.in/thredds/catalog/osf/ww3/catalog.html', { signal: controller.signal }),
      fetch('https://incois.gov.in/thredds/catalog/osf/currents/catalog.html', { signal: controller.signal })
    ]);
    clearTimeout(timeoutId);

    if (ww3Res.status === 'fulfilled' && ww3Res.value.ok) {
      const text = await ww3Res.value.text();
      const matches = text.match(/rsmc_combined_ww3_(\d{8})\.nc/g);
      if (matches && matches.length) ww3File = matches[matches.length - 1];
    }
    if (curRes.status === 'fulfilled' && curRes.value.ok) {
      const text = await curRes.value.text();
      const matches = text.match(/CURRENTS_NIO_(\d{8})\.nc/g);
      if (matches && matches.length) currentsFile = matches[matches.length - 1];
    }
  } catch (err) {
    console.warn('[OSF] THREDDS catalog discovery fallback:', err?.message || err);
  }

  return { ww3File, currentsFile };
}

function parseIncoisTimeseriesCsv(csvText) {
  if (!csvText || typeof csvText !== 'string') return null;
  const rows = csvText.split('\n').filter(r => r && !r.startsWith('#')).slice(1);
  if (!rows.length) return null;

  const nowMs = Date.now();
  let closestVal = null;
  let minDiff = Infinity;

  for (const row of rows) {
    const parts = row.split(',');
    if (parts.length < 2) continue;
    const timeStr = parts[0].trim();
    const val = parseFloat(parts[1].trim());
    if (isNaN(val) || parts[1].trim() === 'null') continue;

    const rowMs = new Date(timeStr).getTime();
    if (isNaN(rowMs)) continue;
    const diff = Math.abs(rowMs - nowMs);
    if (diff < minDiff) {
      minDiff = diff;
      closestVal = val;
    }
  }
  return closestVal;
}

async function fetchIncoisLayer(baseUrl, layer, lat, lng, signal) {
  try {
    const url = `${baseUrl}?REQUEST=GetTimeseries&LAYERS=${layer}&QUERY_LAYERS=${layer}&BBOX=${lng},${lat},${lng},${lat}&SRS=CRS:84&FEATURE_COUNT=5&HEIGHT=1&WIDTH=1&X=0&Y=0&ELEVATION=0&VERSION=1.1.1&INFO_FORMAT=text/csv`;
    const res = await fetch(url, { signal });
    if (!res.ok) return null;
    const csv = await res.text();
    return parseIncoisTimeseriesCsv(csv);
  } catch {
    return null;
  }
}

async function fetchStationOsf(station, files, nowIso) {
  if (!station || !Number.isFinite(station.lat) || !Number.isFinite(station.lng)) return null;

  const ww3Base = `https://incois.gov.in/thredds/wms/osf/ww3/${files.ww3File}`;
  const curBase = `https://incois.gov.in/thredds/wms/osf/currents/${files.currentsFile}`;
  const targetLat = Number.isFinite(station.osfLat) ? station.osfLat : station.lat;
  const targetLng = Number.isFinite(station.osfLng) ? station.osfLng : station.lng;
  const offLng = targetLng > 78 ? targetLng + 0.15 : targetLng - 0.15;
  const curLng = targetLng > 78 ? targetLng + 0.25 : targetLng - 0.25;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6000);

  try {
    const queryWithFallback = async (base, layer, primaryLng, fallbackLng) => {
      let val = await fetchIncoisLayer(base, layer, targetLat, primaryLng, controller.signal);
      if (val === null && fallbackLng !== null && fallbackLng !== primaryLng) {
        val = await fetchIncoisLayer(base, layer, targetLat, fallbackLng, controller.signal);
      }
      return val;
    };

    const [rawHs, rawWindMag, rawWindDir, rawSwellHs, rawSwellTp, rawCur] = await Promise.all([
      queryWithFallback(ww3Base, 'HS', targetLng, offLng),
      queryWithFallback(ww3Base, 'UWND:VWND-mag', targetLng, offLng),
      queryWithFallback(ww3Base, 'MWD', targetLng, offLng),
      queryWithFallback(ww3Base, 'PHS01', targetLng, offLng),
      queryWithFallback(ww3Base, 'PTP01', targetLng, offLng),
      queryWithFallback(curBase, 'CURRENT', curLng, targetLng)
    ]);

    const hasAny = rawHs !== null || rawWindMag !== null || rawCur !== null;
    if (!hasAny) return null;

    return {
      waveHs: rawHs,
      windKmh: rawWindMag !== null ? Math.round(rawWindMag * 3.6) : null,
      windKnots: rawWindMag !== null ? (rawWindMag * 1.94384).toFixed(1) : null,
      windDir: rawWindDir !== null ? degreesToCardinal(rawWindDir) : null,
      windDeg: rawWindDir,
      swellHs: rawSwellHs,
      swellTp: rawSwellTp,
      currentMs: rawCur,
      isLive: true,
      source: 'INCOIS-OSF',
      updatedAt: nowIso
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

// Canonical mapping from Ocean Watch station ID to official INCOIS PAT station region
// Only genuine alternate spellings / suffixes are mapped. Stations without dedicated PAT gauges use their own name.
const CANONICAL_PAT_REGIONS = {
  chenn: 'Chennai',
  coch: 'Kochi',
  kand: 'Kandla-Harbour',
  mumba: 'Mumbai-Apollo-Bandar',
  para: 'Paradip',
  porb: 'Porbandar',
  ptbl: 'Port-Blair',
  naga: 'Nagapatnam',
  newm: 'Mangalore',
  marm: 'Marmagao',
  carn: 'Car-Nicobar',
  nagc: 'Nancowry-Harbour',
  rames: 'Pamban-Pass',
  gard: 'Kolkata-Kidderpore-docks',
  kava: 'Kavaratti-Laccadive-Is',
  mini: 'Minicoy',
  vish: 'Visakhapatnam',
  dham: 'Dhamra',
  gopa: 'Gopalpur',
  jaig: 'Jaigarh',
  kaki: 'Kakinada',
  karw: 'Karwar',
  koll: 'Kollam',
  okha: 'Okha',
  pudu: 'Puducherry',
  tuti: 'Tuticorin',
  beyp: 'Beypore'
};

const STATION_PAT_MAPPING = {
  adan: { name: 'Adani', region: CANONICAL_PAT_REGIONS.adan || null },
  aeri: { name: 'Aerialbay', region: CANONICAL_PAT_REGIONS.aeri || null },
  agatt: { name: 'Agatti', region: CANONICAL_PAT_REGIONS.agatt || null },
  astra: { name: 'Astranga', region: CANONICAL_PAT_REGIONS.astra || null },
  bahab: { name: 'Bahabalpur', region: CANONICAL_PAT_REGIONS.bahab || null },
  beyp: { name: 'Beypore', region: CANONICAL_PAT_REGIONS.beyp || null },
  camp: { name: 'Campbellbay', region: CANONICAL_PAT_REGIONS.camp || null },
  carn: { name: 'Carnicobar', region: CANONICAL_PAT_REGIONS.carn || null },
  chenn: { name: 'Chennai', region: CANONICAL_PAT_REGIONS.chenn || null },
  chetl: { name: 'Chetlat', region: CANONICAL_PAT_REGIONS.chetl || null },
  coch: { name: 'Cochin', region: CANONICAL_PAT_REGIONS.coch || null },
  daman: { name: 'Daman', region: CANONICAL_PAT_REGIONS.daman || null },
  dham: { name: 'Dhamra', region: CANONICAL_PAT_REGIONS.dham || null },
  dosin: { name: 'Dosinga', region: CANONICAL_PAT_REGIONS.dosin || null },
  enno: { name: 'Ennore', region: CANONICAL_PAT_REGIONS.enno || null },
  gard: { name: 'Gardenreach', region: CANONICAL_PAT_REGIONS.gard || null },
  gopa: { name: 'Gopalpur', region: CANONICAL_PAT_REGIONS.gopa || null },
  hutb: { name: 'Hutbay', region: CANONICAL_PAT_REGIONS.hutb || null },
  jaig: { name: 'Jaigarh', region: CANONICAL_PAT_REGIONS.jaig || null },
  jakh: { name: 'Jakhau', region: CANONICAL_PAT_REGIONS.jakh || null },
  jnpt: { name: 'Jnpt', region: CANONICAL_PAT_REGIONS.jnpt || null },
  kaki: { name: 'Kakinada', region: CANONICAL_PAT_REGIONS.kaki || null },
  kalpe: { name: 'Kalpeni', region: CANONICAL_PAT_REGIONS.kalpe || null },
  kand: { name: 'Kandla', region: CANONICAL_PAT_REGIONS.kand || null },
  kanya: { name: 'Kanyakumari', region: CANONICAL_PAT_REGIONS.kanya || null },
  karw: { name: 'Karwar', region: CANONICAL_PAT_REGIONS.karw || null },
  kava: { name: 'Kavaratti', region: CANONICAL_PAT_REGIONS.kava || null },
  koll: { name: 'Kollam', region: CANONICAL_PAT_REGIONS.koll || null },
  kris: { name: 'Krishnapatnam', region: CANONICAL_PAT_REGIONS.kris || null },
  mach: { name: 'Machilipatnam', region: CANONICAL_PAT_REGIONS.mach || null },
  marm: { name: 'Marmagoa', region: CANONICAL_PAT_REGIONS.marm || null },
  mayab: { name: 'Mayabunder', region: CANONICAL_PAT_REGIONS.mayab || null },
  mini: { name: 'Minicoy', region: CANONICAL_PAT_REGIONS.mini || null },
  mumba: { name: 'Mumbai', region: CANONICAL_PAT_REGIONS.mumba || null },
  murud: { name: 'Murud', region: CANONICAL_PAT_REGIONS.murud || null },
  naga: { name: 'Nagapattinam', region: CANONICAL_PAT_REGIONS.naga || null },
  nagc: { name: 'Nancowry', region: CANONICAL_PAT_REGIONS.nagc || null },
  newm: { name: 'Newmangalore', region: CANONICAL_PAT_REGIONS.newm || null },
  okha: { name: 'Okha', region: CANONICAL_PAT_REGIONS.okha || null },
  panaj: { name: 'Panaji', region: CANONICAL_PAT_REGIONS.panaj || null },
  para: { name: 'Paradeep', region: CANONICAL_PAT_REGIONS.para || null },
  porb: { name: 'Porbander', region: CANONICAL_PAT_REGIONS.porb || null },
  ptbl: { name: 'Portblair', region: CANONICAL_PAT_REGIONS.ptbl || null },
  pudu: { name: 'Puducherry', region: CANONICAL_PAT_REGIONS.pudu || null },
  ramaya: { name: 'Ramayapatnam', region: CANONICAL_PAT_REGIONS.ramaya || null },
  rames: { name: 'Rameshwaram', region: CANONICAL_PAT_REGIONS.rames || null },
  rang: { name: 'Rangatbay', region: CANONICAL_PAT_REGIONS.rang || null },
  tuti: { name: 'Tuticorin', region: CANONICAL_PAT_REGIONS.tuti || null },
  verav: { name: 'Veraval', region: CANONICAL_PAT_REGIONS.verav || null },
  vish: { name: 'Visakhapatnam', region: CANONICAL_PAT_REGIONS.vish || null }
};

// Fetch with retry and timeout
async function fetchWithRetry(url, retries = 3, timeoutMs = 15000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) OceanWatch/1.0',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        }
      });
      clearTimeout(timeout);
      if (!res.ok) throw new Error(`HTTP status ${res.status}`);
      return await res.text();
    } catch (err) {
      clearTimeout(timeout);
      if (attempt === retries) throw err;
      await new Promise(r => setTimeout(r, 1000 * attempt));
    }
  }
}

// Convert DD-MM-YYYY HH:mm to ISO string with +05:30 offset
function parsePatTime(timeStr) {
  if (!timeStr || timeStr === '-' || timeStr === '--' || timeStr.startsWith('---')) return null;
  const match = timeStr.match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2})$/);
  if (!match) return null;
  const [, d, m, y, h, min] = match;
  return `${y}-${m}-${d}T${h}:${min}:00+05:30`;
}

// Fetch and parse 24-hour data of current date for a given PAT region
// Note: Omitting fromDate and toDate query params is required because INCOIS PAT JSP
// fails to render evening high/low tide table rows when date query params are supplied.
async function fetchPatRegion(region, fromDate, toDate) {
  const url = `https://incois.gov.in/oceanservices/PAT/tidegraphphases.jsp?region=${encodeURIComponent(region)}`;
  const html = await fetchWithRetry(url);

  // 1. Parse Highcharts hourly series for the 24-hour period (00:00 to 24:00)
  const series = [];
  const seriesMatch = html.match(/name:\s*['"]Predicted Tide['"][\s\S]*?data:\s*(\[\[[\s\S]*?\]\])/);
  if (seriesMatch) {
    try {
      const rawData = JSON.parse(seriesMatch[1]);
      for (const [ts, val] of rawData) {
        if (typeof ts === 'number' && typeof val === 'number') {
          // Highcharts timestamp in PAT is fake-UTC representing IST
          const d = new Date(ts);
          const y = d.getUTCFullYear();
          const m = String(d.getUTCMonth() + 1).padStart(2, '0');
          const day = String(d.getUTCDate()).padStart(2, '0');
          const h = String(d.getUTCHours()).padStart(2, '0');
          const min = String(d.getUTCMinutes()).padStart(2, '0');
          const iso = `${y}-${m}-${day}T${h}:${min}:00+05:30`;

          // Keep strictly within current 24-hour date window [00:00, 24:00]
          if (iso.startsWith(fromDate) || iso === `${toDate}T00:00:00+05:30`) {
            series.push({
              time: iso,
              height: Number(val.toFixed(2))
            });
          }
        }
      }
    } catch (err) {
      console.warn(`[PAT] Warning: failed to parse series JSON for ${region}:`, err.message);
    }
  }

  // 2. Parse High/Low tide phases table strictly for current date
  const events = [];
  const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  // Row 0 and Row 1 are table headers
  for (let i = 2; i < rows.length; i++) {
    const cells = [...rows[i][1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1].replace(/<[^>]+>/g, '').trim());
    if (cells.length >= 4) {
      const [highTimeStr, highHeightStr, lowTimeStr, lowHeightStr] = cells;

      const highIso = parsePatTime(highTimeStr);
      const highH = parseFloat(highHeightStr);
      if (highIso && highIso.startsWith(fromDate) && !isNaN(highH)) {
        events.push({
          type: 'High',
          time: highIso,
          height: Number(highH.toFixed(2))
        });
      }

      const lowIso = parsePatTime(lowTimeStr);
      const lowH = parseFloat(lowHeightStr);
      if (lowIso && lowIso.startsWith(fromDate) && !isNaN(lowH)) {
        events.push({
          type: 'Low',
          time: lowIso,
          height: Number(lowH.toFixed(2))
        });
      }
    }
  }

  // Sort events chronologically
  events.sort((a, b) => new Date(a.time) - new Date(b.time));

  return { events, series };
}

async function main() {
  const force = process.argv.includes('--force') || process.argv.includes('-f') || process.env.FORCE_TIDES === 'true';
  const now = new Date();
  const todayStr = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const nextDate = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const nextStr = nextDate.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

  // Read existing tides.json if available to retain cached state if offline
  let existingData = { totalStations: 50, stations: {} };
  if (fs.existsSync(targetPath)) {
    try {
      existingData = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
    } catch {
      // ignore
    }
  }

  // Fast-path: Skip network fetch if both PAT (today's date) and OSF (<30m old) are fresh
  const hasValidStations = Boolean(existingData?.stations && Object.keys(existingData.stations).length > 0);
  const needPat = force || existingData?.date !== todayStr || !hasValidStations;
  const osfAgeMs = existingData?.osfUpdatedAt ? (Date.now() - new Date(existingData.osfUpdatedAt).getTime()) : Number.POSITIVE_INFINITY;
  const needOsf = force || !Number.isFinite(osfAgeMs) || osfAgeMs >= OSF_MAX_AGE_MS;

  if (!needPat && !needOsf) {
    console.log(`[PAT] Tide predictions for ${todayStr} and OSF telemetry are fresh; skipping network fetch.`);
    return;
  }

  const stationEntries = Object.entries(STATION_PAT_MAPPING);
  const regionCache = new Map();

  if (needPat) {
    console.log(`[PAT] Ingesting 24-hour PAT data for current date: ${todayStr} (to ${nextStr})...`);

    // Extract unique valid PAT regions to fetch (27 official ports)
    const uniqueRegions = [...new Set(stationEntries.map(([, info]) => info.region).filter(Boolean))];
    console.log(`[PAT] Discovered ${uniqueRegions.length} official PAT regions across ${stationEntries.length} coastal stations.`);

    const queue = [...uniqueRegions];
    const concurrency = 4;
    let successCount = 0;
    let failCount = 0;

    async function worker() {
      while (queue.length > 0) {
        const region = queue.shift();
        try {
          const data = await fetchPatRegion(region, todayStr, nextStr);
          regionCache.set(region, data);
          successCount++;
          console.log(`[PAT] ✓ ${region}: ${data.events.length} events, ${data.series.length} series points`);
        } catch (err) {
          failCount++;
          console.error(`[PAT] ✗ ${region} failed:`, err.message);
        }
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    console.log(`[PAT] Fetch phase complete: ${successCount} succeeded, ${failCount} failed.`);
  } else {
    console.log(`[PAT] Tide predictions for date ${todayStr} already present; refreshing OSF telemetry only.`);
  }

  // Fetch INCOIS THREDDS OSF marine telemetry server-side (avoids browser CORS blocks)
  const osfCache = new Map();
  let osfSuccessCount = 0;
  const nowIso = new Date().toISOString();

  if (needOsf) {
    const stationCoords = loadStationCoordinates();
    const files = await getIncoisModelFileNames();
    const osfQueue = stationEntries.map(([id]) => stationCoords[id]).filter(Boolean);
    const osfConcurrency = 6;

    async function osfWorker() {
      while (osfQueue.length > 0) {
        const st = osfQueue.shift();
        const osf = await fetchStationOsf(st, files, nowIso);
        if (osf) {
          osfCache.set(st.id, osf);
          osfSuccessCount++;
        }
      }
    }

    await Promise.all(Array.from({ length: osfConcurrency }, () => osfWorker()));
    console.log(`[OSF] THREDDS telemetry fetch complete: ${osfSuccessCount}/${stationEntries.length} stations.`);
  }

  // Build lightweight stations dictionary
  const stationsOutput = {};

  for (const [id, info] of stationEntries) {
    const existing = existingData?.stations?.[id] || {};
    const patData = info.region ? regionCache.get(info.region) : null;

    const hasNewData = Boolean(patData && (patData.events.length > 0 || patData.series.length > 0));
    const existingMatchesRegion = Boolean(info.region && existing?.patRegion === info.region);
    const events = hasNewData ? patData.events : (existingMatchesRegion ? (existing.events || []) : []);
    const series = hasNewData ? patData.series : (existingMatchesRegion ? (existing.series || []) : []);
    const osf = osfCache.get(id) || existing.osf || null;

    stationsOutput[id] = {
      id,
      name: info.name,
      patRegion: info.region,
      date: todayStr,
      hasData: events.length > 0 || series.length > 0,
      events,
      series,
      osf,
      updatedAt: hasNewData ? nowIso : (existingMatchesRegion ? (existing.updatedAt || nowIso) : nowIso)
    };
  }

  // Check if events, series, OSF, or date have actually changed compared to existingData
  let tidesChanged = false;
  if (!existingData || !existingData.stations || existingData.date !== todayStr || osfSuccessCount > 0) {
    tidesChanged = true;
  } else {
    for (const [id, st] of Object.entries(stationsOutput)) {
      const ex = existingData.stations[id];
      if (!ex) { tidesChanged = true; break; }
      const newEvt = JSON.stringify(st.events || []);
      const exEvt = JSON.stringify(ex.events || []);
      const newSer = JSON.stringify(st.series || []);
      const exSer = JSON.stringify(ex.series || []);
      if (newEvt !== exEvt || newSer !== exSer) {
        tidesChanged = true;
        break;
      }
    }
  }

  if (!tidesChanged && fs.existsSync(targetPath)) {
    console.log(`[PAT] No tide prediction or OSF changes detected for ${todayStr}; skipping write.`);
    return;
  }

  const outputPayload = {
    updatedAt: needPat ? nowIso : (existingData.updatedAt || nowIso),
    osfUpdatedAt: osfSuccessCount > 0 ? nowIso : (existingData.osfUpdatedAt || null),
    date: todayStr,
    source: 'INCOIS Predicted & Actual Tide (PAT) / Survey of India',
    sourceUrl: 'https://incois.gov.in/oceanservices/PAT/index.html',
    totalStations: stationEntries.length,
    stations: stationsOutput
  };

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, JSON.stringify(outputPayload, null, 2), 'utf8');
  console.log(`[PAT] Saved ${stationEntries.length} stations to ${targetPath}`);
}

main().catch(err => {
  console.error('[PAT] Fatal ingestion error:', err);
  process.exit(1);
});
