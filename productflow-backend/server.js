const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const cheerio = require('cheerio');

const app = express();
const PORT = process.env.PORT || 4000;

const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'items.json');
const RENDERS_DIR = path.join(__dirname, 'renders');

// --- make sure the folders we write to actually exist (this was missing before) ---
for (const dir of [DATA_DIR, RENDERS_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/renders', express.static(RENDERS_DIR));

// ---------------------------------------------------------------------------
// Simple JSON "items" store (used by the legacy-todo.html demo page)
// ---------------------------------------------------------------------------
function readItems() {
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify([], null, 2));
  }
  return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
}

function writeItems(items) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(items, null, 2));
}

app.get('/api/items', (req, res) => {
  res.json(readItems());
});

app.post('/api/items', (req, res) => {
  const { title } = req.body;
  if (!title || !title.trim()) {
    return res.status(400).json({ error: 'Judul item wajib diisi' });
  }
  const items = readItems();
  const newItem = { id: Date.now(), title: title.trim(), done: false };
  items.push(newItem);
  writeItems(items);
  res.status(201).json(newItem);
});

// ---------------------------------------------------------------------------
// Health check — the main app (index.html) polls this to show
// "Online + FFmpeg" / "Online (No FFmpeg)" / "Offline (Local Mode)"
// ---------------------------------------------------------------------------
function checkFfmpeg() {
  return new Promise((resolve) => {
    execFile('ffmpeg', ['-version'], (err) => resolve(!err));
  });
}

app.get('/api/health', async (req, res) => {
  const ffmpeg = await checkFfmpeg();
  res.json({ status: 'ok', ffmpeg });
});

// ---------------------------------------------------------------------------
// Product extraction — fetches the given URL server-side (avoids CORS) and
// pulls out title / brand / price / description from standard meta tags.
// ---------------------------------------------------------------------------
function firstMatch(...candidates) {
  for (const c of candidates) {
    if (c && String(c).trim()) return String(c).trim();
  }
  return '';
}

function resolveUrl(maybeRelative, base) {
  try { return new URL(maybeRelative, base).href; } catch { return ''; }
}

function guessImages($, baseUrl) {
  const urls = new Set();

  const metaImgs = [
    $('meta[property="og:image:secure_url"]').attr('content'),
    $('meta[property="og:image"]').attr('content'),
    $('meta[name="twitter:image"]').attr('content'),
    $('meta[name="twitter:image:src"]').attr('content')
  ];
  // og:image can appear multiple times; grab every one, not just the first match.
  $('meta[property="og:image"], meta[property="og:image:url"]').each((_, el) => {
    metaImgs.push($(el).attr('content'));
  });

  for (const raw of metaImgs) {
    if (!raw) continue;
    const resolved = resolveUrl(raw, baseUrl);
    if (resolved) urls.add(resolved);
  }

  // Fallback: largest-looking <img> tags on the page (common product-gallery markup).
  if (urls.size === 0) {
    $('img').each((_, el) => {
      if (urls.size >= 6) return;
      const src = $(el).attr('src') || $(el).attr('data-src');
      if (!src || src.startsWith('data:')) return;
      const resolved = resolveUrl(src, baseUrl);
      if (resolved) urls.add(resolved);
    });
  }

  return Array.from(urls).slice(0, 6);
}

function guessPrice($) {
  const metaPrice = firstMatch(
    $('meta[property="product:price:amount"]').attr('content'),
    $('meta[property="og:price:amount"]').attr('content'),
    $('meta[itemprop="price"]').attr('content')
  );
  if (metaPrice) {
    const currency = firstMatch(
      $('meta[property="product:price:currency"]').attr('content'),
      $('meta[property="og:price:currency"]').attr('content'),
      'USD'
    );
    const symbol = currency === 'USD' ? '$' : currency + ' ';
    return `${symbol}${metaPrice}`;
  }
  // Fall back to sniffing visible text for a currency-looking token.
  const bodyText = $('body').text();
  const match = bodyText.match(/(?:Rp\s?[\d.,]+|\$\s?\d[\d,]*\.?\d{0,2}|USD\s?\d[\d,]*\.?\d{0,2})/);
  return match ? match[0].trim() : '';
}

app.post('/api/extract', async (req, res) => {
  const { url } = req.body || {};
  if (!url) return res.status(400).json({ error: 'URL wajib diisi' });

  let target;
  try {
    target = new URL(url);
  } catch {
    return res.status(400).json({ error: 'Format URL tidak valid' });
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const response = await fetch(target.href, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        // Some sites block requests with no UA / no accept header.
        'User-Agent': 'Mozilla/5.0 (compatible; ProductFlowPersonal/1.0; +http://localhost)',
        Accept: 'text/html,application/xhtml+xml'
      }
    });
    clearTimeout(timeout);

    if (!response.ok) {
      return res.status(502).json({ error: `Gagal mengambil halaman (status ${response.status})` });
    }

    const html = await response.text();
    const $ = cheerio.load(html);

    const title = firstMatch(
      $('meta[property="og:title"]').attr('content'),
      $('title').first().text(),
      target.pathname.split('/').filter(Boolean).pop(),
      target.hostname
    ).slice(0, 120);

    const description = firstMatch(
      $('meta[property="og:description"]').attr('content'),
      $('meta[name="description"]').attr('content')
    ).slice(0, 300);

    const brand = firstMatch(
      $('meta[property="og:site_name"]').attr('content'),
      target.hostname.split('.').slice(-2, -1)[0]
    );

    const price = guessPrice($);
    const images = guessImages($, target.href);

    res.json({ title, brand, description, price, images, domain: target.hostname });
  } catch (err) {
    const reason = err.name === 'AbortError' ? 'Waktu permintaan habis (timeout)' : err.message;
    res.status(502).json({ error: `Ekstraksi gagal: ${reason}` });
  }
});

// ---------------------------------------------------------------------------
// Image download proxy — lets the browser save a scraped product photo even
// when the source site doesn't send CORS headers (most don't). The backend
// fetches the image server-side (no CORS involved) and streams it back with
// an attachment header so the browser saves it as a real file.
// ---------------------------------------------------------------------------
app.get('/api/download-image', async (req, res) => {
  const { url, filename } = req.query;
  if (!url) return res.status(400).json({ error: 'URL wajib diisi' });

  let target;
  try {
    target = new URL(String(url));
  } catch {
    return res.status(400).json({ error: 'URL tidak valid' });
  }
  if (!['http:', 'https:'].includes(target.protocol)) {
    return res.status(400).json({ error: 'Hanya URL http/https yang didukung' });
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const response = await fetch(target.href, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ProductFlowPersonal/1.0; +http://localhost)' }
    });
    clearTimeout(timeout);

    if (!response.ok) {
      return res.status(502).json({ error: `Gagal mengunduh gambar (status ${response.status})` });
    }
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) {
      return res.status(415).json({ error: 'URL tersebut bukan file gambar' });
    }

    const ext = (contentType.split('/')[1] || 'jpg').split(';')[0].replace('jpeg', 'jpg');
    const safeBase = String(filename || 'product-image').replace(/[^a-z0-9_-]+/gi, '_').slice(0, 60) || 'product-image';
    const buf = Buffer.from(await response.arrayBuffer());

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${safeBase}.${ext}"`);
    res.send(buf);
  } catch (err) {
    const reason = err.name === 'AbortError' ? 'Waktu permintaan habis (timeout)' : err.message;
    res.status(502).json({ error: `Gagal mengunduh gambar: ${reason}` });
  }
});

// ---------------------------------------------------------------------------
// Video rendering — builds a real MP4 slideshow from the storyboard using
// FFmpeg: one color-card "scene" per storyboard entry, with the on-screen
// text and narration burned in via drawtext, concatenated in order.
// ---------------------------------------------------------------------------
const ASPECT_DIMS = {
  '9:16': [1080, 1920],
  '16:9': [1920, 1080],
  '1:1': [1080, 1080],
  '4:5': [1080, 1350]
};

const SCENE_COLORS = ['0x0B1020', '0x111827', '0x182338', '0x11203A'];

function findSystemFont() {
  const candidates = [
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
    'C:\\Windows\\Fonts\\arial.ttf',
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
    '/System/Library/Fonts/Supplemental/Arial.ttf'
  ];
  return candidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || null;
}

function escapeDrawtext(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, '\u2019')
    .replace(/:/g, '\\:')
    .replace(/%/g, '\\%');
}

function wrapText(str, maxChars) {
  const words = String(str || '').split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > maxChars) {
      if (line) lines.push(line.trim());
      line = w;
    } else {
      line = (line + ' ' + w).trim();
    }
  }
  if (line) lines.push(line.trim());
  return lines.slice(0, 4).join('\n');
}

// Rough average glyph width for a bold sans-serif font, as a fraction of
// font size. Used to pick a safe wrap width so text never overflows the
// frame (ffmpeg's drawtext won't auto-wrap for us).
const AVG_GLYPH_WIDTH_RATIO = 0.58;

function maxCharsForWidth(frameWidth, fontSize) {
  const usableWidth = frameWidth * 0.86; // keep a margin on both sides
  return Math.max(6, Math.floor(usableWidth / (fontSize * AVG_GLYPH_WIDTH_RATIO)));
}

function buildFilterGraph(storyboard, w, h, font) {
  const fontOpt = font ? `:fontfile='${font.replace(/\\/g, '/').replace(/:/g, '\\:')}'` : '';
  const inputs = [];
  const filters = [];
  const labels = [];

  storyboard.forEach((scene, i) => {
    const dur = Math.max(1, Math.min(20, Number(scene.duration) || 5));
    const color = SCENE_COLORS[i % SCENE_COLORS.length];
    inputs.push('-f', 'lavfi', '-t', String(dur), '-i', `color=c=${color}:s=${w}x${h}:r=30`);

    const headlineSize = Math.round(Math.min(h * 0.035, w * 0.058));
    const narrationSize = Math.round(Math.min(h * 0.022, w * 0.036));
    const headline = wrapText(scene.onScreenText, maxCharsForWidth(w, headlineSize));
    const narration = wrapText(scene.narration, maxCharsForWidth(w, narrationSize));
    const label = `v${i}`;

    const steps = [];
    if (font && headline) {
      steps.push(`drawtext=text='${escapeDrawtext(headline)}'${fontOpt}:fontcolor=0x39C6E6:fontsize=${headlineSize}:line_spacing=10:x=(w-text_w)/2:y=h*0.62`);
    }
    if (font && narration) {
      steps.push(`drawtext=text='${escapeDrawtext(narration)}'${fontOpt}:fontcolor=white:fontsize=${narrationSize}:line_spacing=8:x=(w-text_w)/2:y=h*0.74`);
    }

    if (steps.length === 0) {
      filters.push(`[${i}:v]null[${label}]`);
    } else {
      filters.push(`[${i}:v]${steps.join(',')}[${label}]`);
    }
    labels.push(`[${label}]`);
  });

  const concatFilter = `${labels.join('')}concat=n=${storyboard.length}:v=1:a=0[outv]`;
  filters.push(concatFilter);

  return { inputs, filterComplex: filters.join(';') };
}

app.post('/api/render-video', async (req, res) => {
  const { title, storyboard, aspectRatio } = req.body || {};
  if (!Array.isArray(storyboard) || storyboard.length === 0) {
    return res.status(400).json({ error: 'Storyboard kosong, tidak ada yang bisa dirender' });
  }

  const ffmpegOk = await checkFfmpeg();
  if (!ffmpegOk) {
    return res.status(503).json({ error: 'FFmpeg tidak ditemukan di server. Install FFmpeg dan pastikan ada di PATH.' });
  }

  const [w, h] = ASPECT_DIMS[aspectRatio] || ASPECT_DIMS['9:16'];
  const font = findSystemFont();
  const { inputs, filterComplex } = buildFilterGraph(storyboard, w, h, font);

  const fileName = `${crypto.randomBytes(6).toString('hex')}.mp4`;
  const outputPath = path.join(RENDERS_DIR, fileName);

  const args = [
    '-y',
    ...inputs,
    '-filter_complex', filterComplex,
    '-map', '[outv]',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    outputPath
  ];

  const proc = spawn('ffmpeg', args);
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d.toString(); });

  proc.on('close', (code) => {
    if (code !== 0 || !fs.existsSync(outputPath)) {
      console.error('FFmpeg render failed:\n', stderr.slice(-2000));
      return res.status(500).json({ error: 'Render FFmpeg gagal. Lihat log server untuk detail.' });
    }
    res.json({ videoUrl: `/renders/${fileName}`, title: title || 'Campaign Video' });
  });
});

app.listen(PORT, () => {
  console.log(`ProductFlow backend berjalan di http://localhost:${PORT}`);
  console.log(`Aplikasi utama: http://localhost:${PORT}`);
  console.log(`Demo to-do lama (tidak terkait): http://localhost:${PORT}/legacy-todo.html`);
});
