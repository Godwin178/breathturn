// BreathTurn — hands-free reading paced by live breathing (Presage SmartSpectra)
// API key sources, in order: (1) SMARTSPECTRA_API_KEY environment variable,
// (2) demo mode only: a key pasted into the page's password field, sent over
// HTTPS to this process, held ONLY in process memory for that one session,
// never logged, never written to disk, never broadcast, cleared on Stop/timeout.
// Demo mode (DEMO_MODE=1) additionally requires a short-lived one-time token
// (link fragment #t=..., sent as a header, never in a URL the server logs),
// limits start attempts, auto-stops, and only plays the server-side DEMO_CLIP.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { SmartSpectraSDK, CameraSelection, breathingMetrics, cardioMetrics, decodeMetrics } from '@smartspectra/node-sdk';

const PORT = process.env.PORT || 8080;
const HOST = process.env.HOST || '127.0.0.1';
const DEMO = process.env.DEMO_MODE === '1';
const DEMO_CLIP = process.env.DEMO_CLIP || '';
const TOKEN_TTL_MS = 20 * 60 * 1000;
const SESSION_MAX_MS = 5 * 60 * 1000;
const demoToken = DEMO ? (process.env.DEMO_TOKEN || randomBytes(24).toString('base64url')) : null;
const tokenBorn = Date.now();
let startAttempts = 0;
let autoStop = null;

const clients = new Set();
let sdk = null;
let state = { status: 'idle', hint: 'Tick consent, then press Start.', breathingRate: null, pulseRate: null, chest: null, confidence: null, startedAt: null };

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
  const b = decoded?.breathing ?? decoded ?? {};
  const c = decoded?.cardio ?? decoded ?? {};
  const br = lastValue(b.breathingRate);
  const pr = lastValue(c.pulseRate);
  const chest = lastValue(b.chestBreathing);
  if (br?.value) { state.breathingRate = Math.round(br.value * 10) / 10; state.confidence = br.confidence; }
  if (pr?.value) state.pulseRate = Math.round(pr.value);
  if (chest?.value != null) state.chest = chest.value;
}
function tokenOk(req) {
  if (!DEMO) return true;
  if (Date.now() - tokenBorn > TOKEN_TTL_MS) return false;
  const got = Buffer.from(String(req.headers['x-demo-token'] || ''));
  const want = Buffer.from(demoToken);
  return got.length === want.length && timingSafeEqual(got, want);
}
async function stopSession(hint) {
  if (autoStop) { clearTimeout(autoStop); autoStop = null; }
  if (sdk) { try { await sdk.stopAsync(); await sdk.destroy(); } catch {} sdk = null; }
  state = { status: 'idle', hint: hint || 'Stopped. No frames or vitals were stored. Any pasted key was cleared from memory.', breathingRate: null, pulseRate: null, chest: null, confidence: null, startedAt: null };
  broadcast();
}

async function startSession(mode, filePath, pastedKey) {
  let apiKey = process.env.SMARTSPECTRA_API_KEY || (DEMO ? pastedKey : null);
  if (!apiKey) {
    state = { ...state, status: 'error', hint: DEMO
      ? 'No API key received. Paste your Presage API key into the password field, then press Start again.'
      : 'SMARTSPECTRA_API_KEY is not set. Get a free key at physiology.presagetech.com and restart with it in your environment.' };
    broadcast(); return;
  }
  if (sdk) { try { await sdk.stopAsync(); await sdk.destroy(); } catch {} sdk = null; }
  try {
    sdk = new SmartSpectraSDK({ apiKey, requestedMetrics: [...breathingMetrics, ...cardioMetrics], enableTelemetry: false });
  } catch (e) {
    apiKey = null;
    state = { ...state, status: 'error', hint: 'SmartSpectra rejected the session setup. Check the API key and try again.' };
    broadcast(); return;
  }
  apiKey = null; // drop our reference; the SDK holds what it needs internally
  sdk.on('processingStatus', (s) => { state.status = ['uninitialized','idle','starting','running','stopping','error'][s] ?? String(s); broadcast(); });
  sdk.on('validationStatus', (code, ts, hint) => { state.hint = hint || state.hint; broadcast(); });
  sdk.on('metrics', (buf) => { try { extract(decodeMetrics(buf)); } catch {} broadcast(); });
  sdk.on('error', (code, message) => { state.status = 'error'; state.hint = `SmartSpectra error ${code}: ${message}`; broadcast(); });
  if (mode === 'file') {
    const clip = DEMO ? DEMO_CLIP : filePath;
    if (!clip) { state = { ...state, status: 'error', hint: 'No demo clip configured on the server.' }; broadcast(); return; }
    sdk.useFile(clip, { interframeDelayMs: 33 });
  } else sdk.useCamera(CameraSelection.default, { width: 1280, height: 720 });
  sdk.start();
  state.status = 'starting';
  state.startedAt = Date.now();
  state.hint = mode === 'file' ? 'Measuring from video file…' : 'Measuring live from your camera. Face the camera, chest visible.';
  broadcast();
  if (DEMO) { if (autoStop) clearTimeout(autoStop); autoStop = setTimeout(() => stopSession('Demo session timed out and stopped. Any pasted key was cleared from memory.'), SESSION_MAX_MS); }
}

const HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
};
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = (code, obj) => { res.writeHead(code, { ...HEADERS, 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (url.pathname === '/') {
    const html = await readFile(new URL('./public/index.html', import.meta.url));
    res.writeHead(200, { ...HEADERS, 'content-type': 'text/html' }); return res.end(html);
  }
  if (url.pathname === '/events') {
    if (!tokenOk(req)) return json(403, { error: 'Demo link expired or invalid. Ask for a fresh link.' });
    res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream', connection: 'keep-alive' });
    clients.add(res); res.write(`data: ${JSON.stringify(state)}\n\n`);
    req.on('close', () => clients.delete(res)); return;
  }
  if (url.pathname === '/state') {
    if (!tokenOk(req)) return json(403, { error: 'Demo link expired or invalid.' });
    return json(200, state);
  }
  if (url.pathname === '/start' && req.method === 'POST') {
    if (!tokenOk(req)) return json(403, { error: 'Demo link expired or invalid. Ask for a fresh link.' });
    if (DEMO && ++startAttempts > 3) return json(429, { error: 'Too many start attempts for this demo link.' });
    let body = '';
    for await (const ch of req) { body += ch; if (body.length > 4096) return json(413, { error: 'Request too large.' }); }
    let parsed; try { parsed = JSON.parse(body || '{}'); } catch { return json(400, { error: 'Bad request.' }); }
    body = '';
    const { consent, mode, filePath } = parsed;
    let pastedKey = typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : null;
    parsed.apiKey = null;
    if (!consent) { pastedKey = null; return json(400, { error: 'Camera consent is required.' }); }
    await startSession(DEMO ? 'file' : mode, filePath, pastedKey);
    pastedKey = null;
    return json(200, { ok: true });
  }
  if (url.pathname === '/stop' && req.method === 'POST') {
    if (!tokenOk(req)) return json(403, { error: 'Demo link expired or invalid.' });
    await stopSession();
    return json(200, { ok: true });
  }
  res.writeHead(404, HEADERS); res.end('not found');
});
server.listen(PORT, HOST, () => {
  console.log(`BreathTurn at http://${HOST}:${PORT}${DEMO ? ' (demo mode, token-gated, 20 min link)' : ''}`);
  if (DEMO && !process.env.DEMO_TOKEN) console.log(`Demo link fragment: #t=${demoToken}`);
});
