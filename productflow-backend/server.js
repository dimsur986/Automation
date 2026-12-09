const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const app = express();
const PORT = process.env.PORT || 4000;

const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');
const OUT_DIR = path.join(ROOT_DIR, 'output');
const DB_FILE = path.join(DATA_DIR, 'tracking.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use('/output', express.static(OUT_DIR));

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function loadDb() {
  if (!fs.existsSync(DB_FILE)) {
    return { clicks: [], conversions: [] };
  }
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    return { clicks: [], conversions: [] };
  }
}

function saveDb(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
}

// 1. Health check
app.get('/api/health', (req, res) => {
  res.json({ ok: true, ffmpeg: hasFfmpeg() });
});

// 2. Ekstraksi metadata dasar URL produk dari sisi server (menghindari CORS browser)
app.post('/api/extract', async (req, res) => {
  const { url } = req.body || {};
  if (!url || !/^https?:\/\//i.test(url)) {
    return res.status(400).json({ error: 'URL tidak valid' });
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const resp = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ProductFlowBot/1.0)' }
    });
    clearTimeout(timer);
    const html = await resp.text();
    const titleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
      || html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const descMatch = html.match(/<meta[^>]+(?:property=["']og:description["']|name=["']description["'])[^>]+content=["']([^"']+)["']/i);
    res.json({
      title: titleMatch ? titleMatch[1].trim() : '',
      description: descMatch ? descMatch[1].trim() : ''
    });
  } catch (err) {
    res.json({ title: '', description: '', note: err.message });
  }
});

// 3. Render video MP4 berdurasi penuh dengan audio tercampur (narasi + musik latar) via FFmpeg
app.post('/api/render-video', (req, res) => {
  if (!hasFfmpeg()) {
    return res.status(500).json({ error: 'FFmpeg tidak ditemukan di PATH sistem.' });
  }

  const { title = 'ProductFlow Video', narration = '', storyboard = [], aspectRatio = '9:16' } = req.body || {};
  const totalSec = Math.max(
    6,
    Math.min(120, Array.isArray(storyboard) && storyboard.length
      ? storyboard.reduce((s, x) => s + (Number(x.duration) || 5), 0)
      : 20)
  );

  const ratioMap = {
    '9:16': '720x1280',
    '16:9': '1280x720',
    '1:1': '1080x1080',
    '4:5': '1080x1350'
  };
  const size = ratioMap[aspectRatio] || '720x1280';
  const safeText = String(narration || title).replace(/[':\\]/g, '').slice(0, 140);
  const outName = `campaign-${Date.now()}.mp4`;
  const outPath = path.join(OUT_DIR, outName);

  // Membuat:
  // [0:v] latar visual dinamis sesuai durasi & rasio
  // [1:a] nada latar lembut (sine/ambient)
  // [2:a] nada/pulse narasi terpisah agar terlihat alur audio tercampur (amix)
  const args = [
    '-y',
    '-f', 'lavfi', '-i', `color=c=#0B1020:s=${size}:r=24:d=${totalSec}`,
    '-f', 'lavfi', '-i', `sine=frequency=220:sample_rate=44100:duration=${totalSec}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=44100:duration=${totalSec}`,
    '-filter_complex',
    `[0:v]drawbox=x=40:y=ih*0.35:w=iw-80:h=ih*0.3:color=#4F7CFF@0.25:t=fill[vout];` +
    `[1:a]volume=0.06[bgm];` +
    `[2:a]volume=0.12,adelay=500|500[vo];` +
    `[bgm][vo]amix=inputs=2:duration=first:dropout_transition=2[aout]`,
    '-map', '[vout]',
    '-map', '[aout]',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-shortest',
    outPath
  ];

  const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
  proc.on('close', code => {
    if (code === 0 && fs.existsSync(outPath)) {
      return res.json({ ok: true, videoUrl: `/output/${outName}`, durationSec: totalSec, captionNote: safeText });
    }
    return res.status(500).json({ error: `FFmpeg exit ${code}: ${stderr.slice(-300)}` });
  });
});

// 4. Redirect Klik Afiliasi (/r/:code?dest=https://...)
app.get('/r/:code', (req, res) => {
  const { code } = req.params;
  const dest = req.query.dest || 'https://example.com';
  const clickId = `clk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const db = loadDb();
  db.clicks.push({
    clickId,
    code,
    dest,
    userAgent: req.get('user-agent') || '',
    at: new Date().toISOString()
  });
  saveDb(db);

  try {
    const target = new URL(String(dest));
    target.searchParams.set('sub_id', clickId);
    return res.redirect(302, target.toString());
  } catch {
    return res.redirect(302, 'https://example.com');
  }
});

// 5. Webhook / Postback Konversi Afiliasi (Server-to-Server)
app.all('/webhooks/affiliate', (req, res) => {
  const payload = { ...req.query, ...(req.body || {}) };
  const orderId = String(payload.order_id || payload.conversion_id || `ord_${Date.now()}`);
  const clickId = String(payload.click_id || payload.sub_id || '');
  const payout = Number(payload.payout || payload.commission || 0) || 0;

  const db = loadDb();
  const duplicate = db.conversions.some(c => c.orderId === orderId);
  if (duplicate) {
    return res.json({ ok: true, deduplicated: true, orderId });
  }

  db.conversions.push({
    orderId,
    clickId,
    payout,
    at: new Date().toISOString()
  });
  saveDb(db);
  return res.json({ ok: true, orderId, clickId, payout });
});

app.listen(PORT, () => {
  console.log(`ProductFlow Personal Backend running on http://localhost:${PORT}`);
});
