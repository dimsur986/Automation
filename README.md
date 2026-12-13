# ProductFlow AI — Personal Studio

Aplikasi personal untuk riset & perencanaan konten dari link produk
(affiliate/dropship): foto produk asli, hook, skrip, caption multi-platform,
storyboard, jadwal posting, dan tracking link afiliasi.

**Workflow yang diasumsikan:** render video/gambar final dikerjakan di luar
app ini (CapCut, Premiere, Canva, Photoshop, dll). Di halaman **Review & QC**
ada tombol **"Export Paket Produksi"** yang mengunduh sekaligus: shot list
storyboard, skrip, caption semua platform, link afiliasi (format teks), dan
semua foto produk — tinggal diimpor ke software editing pilihanmu. Fitur
render MP4 via FFmpeg dan export carousel PNG di app ini tetap ada, tapi
sifatnya opsional untuk preview cepat saja, bukan untuk hasil akhir.

## Menjalankan

```bash
cd productflow-backend
npm install
npm start
```

Lalu buka **http://localhost:4000** — frontend dan backend sekarang jalan
di satu server yang sama, jadi tidak perlu konfigurasi apa pun.

Butuh **FFmpeg** terpasang dan ada di PATH sistem (untuk fitur render video
di menu "Video Studio & FFmpeg"). Tanpa FFmpeg, aplikasi tetap bisa dipakai
penuh untuk hook/skrip/caption/storyboard/carousel — hanya fitur render MP4
yang akan menampilkan error yang jelas.

## Penyesuaian untuk pemakaian pribadi (produksi di luar app)

1. **`/api/extract` sekarang mengambil foto produk asli** dari `og:image` /
   `twitter:image` (dengan fallback ke `<img>` di halaman), bukan sekadar
   generate kartu placeholder. Kalau halaman produk tidak punya foto sama
   sekali, aplikasi tetap fallback ke placeholder dan memberi peringatan di
   layar supaya kamu tahu harus upload foto manual.
2. **`GET /api/download-image`** — proxy unduh gambar. Banyak situs produk
   tidak mengirim header CORS, jadi browser tidak bisa `fetch()` foto
   mereka langsung dari client-side. Endpoint ini mengambil gambar dari
   sisi server (tidak kena CORS) lalu mengirim balik dengan
   `Content-Disposition: attachment` supaya benar-benar ter-download sebagai
   file, bukan cuma terbuka di tab baru.
3. **Tombol "Export Paket Produksi"** (halaman Review & QC) dan **tombol
   unduh foto** (halaman Produk Saya) — menyiapkan semua aset tekstual +
   foto dalam satu klik, siap dibawa ke software editing eksternal.

## Riwayat perbaikan (dari repo sebelumnya)

Repo ini sebelumnya berisi dua proyek yang tidak nyambung satu sama lain.
Yang sudah diperbaiki:

1. **Backend sekarang benar-benar mengimplementasikan endpoint yang dipanggil
   frontend** — `GET /api/health`, `POST /api/extract`, `POST /api/render-video`.
   Sebelumnya `server.js` hanya berisi to-do list CRUD (`/api/items`) yang
   tidak berhubungan sama sekali dengan fitur-fitur di `index.html`.
2. **Port disamakan.** Backend sebelumnya jalan di port 3000, sementara
   frontend secara default menghubungi `http://localhost:4000`. Sekarang
   backend jalan di port 4000 (bisa diubah lewat env var `PORT`).
3. **Folder `public/` salah lokasi.** `server.js` mencari
   `productflow-backend/public/`, tapi file statis sebelumnya ada di
   `public/` di root repo — tidak pernah ketemu. Sekarang aplikasi utama
   (`index.html`) ada di `productflow-backend/public/index.html` dan
   benar-benar ter-serve.
4. **Bug folder `data/` hilang.** `fs.writeFileSync` ke `data/items.json`
   akan gagal (`ENOENT`) karena foldernya tidak pernah dibuat. Sekarang
   folder `data/` dan `renders/` dibuat otomatis saat server start.
5. **`/api/extract` sekarang scraping sungguhan** (ambil `og:title`,
   `og:description`, `og:site_name`, harga dari meta tag produk) memakai
   `cheerio`, bukan sekadar menebak dari slug URL.
6. **`/api/render-video` sekarang benar-benar merender MP4** pakai FFmpeg:
   satu "kartu" warna per scene storyboard, dengan judul (on-screen text)
   dan narasi di-overlay pakai `drawtext`, otomatis word-wrap, lalu
   digabung sesuai urutan dan durasi di storyboard.
7. Demo to-do list lama (tidak terkait dengan ProductFlow AI) masih ada,
   dipindah ke **`/legacy-todo.html`** supaya tidak membingungkan dengan
   aplikasi utama.

## Struktur

```
productflow-backend/
├── server.js            → Express: static hosting + /api/health, /api/extract,
│                           /api/render-video, /api/items
├── package.json
├── public/
│   ├── index.html         → aplikasi utama ProductFlow AI
│   └── legacy-todo.html   → demo to-do list lama (opsional, tidak terkait)
├── data/                 → dibuat otomatis (items.json)
└── renders/              → dibuat otomatis (hasil render MP4)
```

## Catatan

- Semua data produk/kampanye/jadwal tersimpan di `localStorage` browser
  (bukan di database server) — kecuali video hasil render FFmpeg yang
  disimpan di `renders/`.
- `/api/extract` melakukan fetch ke URL yang kamu masukkan dari sisi
  server untuk menghindari CORS. Pastikan hanya memasukkan URL produk
  yang kamu percaya.
