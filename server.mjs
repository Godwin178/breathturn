// BreathTurn — hands-free reading paced by live breathing (Presage SmartSpectra)
// API key is read ONLY from the SMARTSPECTRA_API_KEY environment variable.
// It is never logged, stored, or sent to the browser.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { SmartSpectraSDK, CameraSelection, breathingMetrics, cardioMetrics, decodeMetrics } from '@smartspectra/node-sdk';

const PORT = process.env.PORT || 8080;
const clients = new Set();
let sdk = null;
let state = { status: 'idle', hint: 'Tick consent, then press Start.', breathingRate: null, pulseRate: null, chest: null, confidence: null };

function broadcast() {
  const data = `data: ${JSON.stringify(state)}\n\n`;
  for (const res of clients) res.write(data);
}
function lastValue(arr) {
  if (!Array.isArray(arr) || !arr.length) return null;
  const m = arr[arr.length - 1];
  return { value: m.value ?? null, confidence: m.confidence ?? null };
}
function extract(decoded) {
  // Decoded payload nests measurements under breathing/cardio groups.
  const b = decoded?.breathing ?? decoded ?? {};
  const c = decoded?.cardio ?? decoded ?? {};
  const br = lastValue(b.breathingRate);
  const pr = lastValue(c.pulseRate);
  const chest = lastValue(b.chestBreathing);
  if (br?.value) { state.breathingRate = Math.round(br.value * 10) / 10; state.confidence = br.confidence; }
  if (pr?.value) state.pulseRate = Math.round(pr.value);
  if (chest?.value != null) state.chest = chest.value;
}

async function startSession(mode, filePath) {
  const apiKey = process.env.SMARTSPECTRA_API_KEY;
  if (!apiKey) { state = { ...state, status: 'error', hint: 'SMARTSPECTRA_API_KEY is not set. Get a free key at physiology.presagetech.com and restart with it in your environment.' }; broadcast(); return; }
  if (sdk) { try { await sdk.stopAsync(); await sdk.destroy(); } catch {} sdk = null; }
  sdk = new SmartSpectraSDK({ apiKey, requestedMetrics: [...breathingMetrics, ...cardioMetrics], enableTelemetry: false });
  sdk.on('processingStatus', (s) => { state.status = ['uninitialized','idle','starting','running','stopping','error'][s] ?? String(s); broadcast(); });
  sdk.on('validationStatus', (code, ts, hint) => { state.hint = hint || state.hint; broadcast(); });
  sdk.on('metrics', (buf) => { try { extract(decodeMetrics(buf)); } catch {} broadcast(); });
  sdk.on('error', (code, message) => { state.status = 'error'; state.hint = `SmartSpectra error ${code}: ${message}`; broadcast(); });
  if (mode === 'file' && filePath) sdk.useFile(filePath, { interframeDelayMs: 33 });
  else sdk.useCamera(CameraSelection.default, { width: 1280, height: 720 });
  sdk.start();
  state.hint = mode === 'file' ? 'Measuring from video file…' : 'Measuring live from your camera. Face the camera, chest visible.';
  broadcast();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/') {
    const html = await readFile(new URL('./public/index.html', import.meta.url));
    res.writeHead(200, { 'content-type': 'text/html' }); return res.end(html);
  }
  if (url.pathname === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    clients.add(res); res.write(`data: ${JSON.stringify(state)}\n\n`);
    req.on('close', () => clients.delete(res)); return;
  }
  if (url.pathname === '/start' && req.method === 'POST') {
    let body = ''; for await (const ch of req) body += ch;
    const { consent, mode, filePath } = JSON.parse(body || '{}');
    if (!consent) { res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: 'Camera consent is required.' })); }
    await startSession(mode, filePath);
    res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true }));
  }
  if (url.pathname === '/stop' && req.method === 'POST') {
    if (sdk) { try { await sdk.stopAsync(); await sdk.destroy(); } catch {} sdk = null; }
    state = { status: 'idle', hint: 'Stopped. No frames or vitals were stored.', breathingRate: null, pulseRate: null, chest: null, confidence: null };
    broadcast(); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true }));
  }
  res.writeHead(404); res.end('not found');
});
server.listen(PORT, () => console.log(`BreathTurn at http://localhost:${PORT}`));
