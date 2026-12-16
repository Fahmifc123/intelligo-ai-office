# Intelligo AI Office

Kantor virtual isometrik berisi 12 karyawan AI untuk operasional Intelligo ID. Spesifikasi lengkap ada di `SPEC.md`, aturan kerja ada di `CLAUDE.md`.

## Struktur

- `apps/web`: Next.js 15 (App Router), Tailwind v4, Supabase client
- `apps/worker`: Node worker, pg-boss, agent runner
- `packages/shared`: Zod schema, tipe, konfigurasi 12 agen, generator seed
- `config/office.layout.json`: grid, meja, zona, spot kantor
- `supabase/`: migrasi, seed, test pgTAP

## Menjalankan lokal

Prasyarat: Node 22.12+, pnpm 10, Docker (untuk Supabase lokal).

```bash
pnpm install
cp .env.example .env
pnpm db:start        # supabase start; salin anon key dan service role key ke .env
pnpm db:reset        # migrasi + seed 12 agen
pnpm db:test         # cek tabel, seed, RLS, realtime (pgTAP)
pnpm dev             # web di http://localhost:3000 + worker
```

Setelah mengubah `packages/shared/src/agents.config.ts`, jalankan `pnpm db:seed:gen` untuk membuat ulang `supabase/seed.sql`.

## Cek kualitas

```bash
pnpm typecheck && pnpm lint && pnpm test
```

Test lain:

```bash
pnpm db:test         # pgTAP: tabel, seed, RLS, view biaya, publikasi realtime
pnpm test:e2e        # Playwright; butuh `pnpm db:start`, worker berjalan dengan LLM_MODE=scripted
E2E_WEB_COMMAND='pnpm start' pnpm --filter @intelligo/web test:e2e   # terhadap build produksi (setelah `pnpm build`)
pnpm test:live       # pipeline asli ke Claude API; dilewati bila ANTHROPIC_API_KEY kosong
pnpm check:bundle    # build web lalu pastikan bundle client tidak memuat secret server
```

## Deploy

Vercel (web), Railway atau Fly.io (worker, satu instance), Supabase cloud, domain `office.intelligo.id`. Langkah lengkap, daftar environment variable, health check, dan alert ada di [docs/DEPLOY.md](docs/DEPLOY.md).

## Kantor Konten (Instagram) tanpa API key model

Pipeline konten berjalan dengan login langganan, bukan API key:
teks memakai Claude Code (`claude -p`), gambar memakai Codex (`$imagegen`), publikasi lewat Tebar.
Tidak ada yang tayang tanpa persetujuan manusia di dua gerbang: ide (gerbang 1) dan hasil akhir (gerbang 2).

### 1. Siapkan VPS dan worker

```bash
sudo useradd -m -s /bin/bash intelligo
sudo -iu intelligo
git clone <repo> /opt/intelligo-ai-office && cd /opt/intelligo-ai-office   # atau salin dengan izin user intelligo
pnpm install --frozen-lockfile
npm install -g @anthropic-ai/claude-code @openai/codex
```

### 2. Login Claude dan Codex (sekali, sebagai user `intelligo`)

- Claude: `claude setup-token`, buka tautannya, salin token. Isi `CLAUDE_CODE_OAUTH_TOKEN=` di `/etc/intelligo/worker.env`.
- Codex: `codex login --device-auth`, ikuti kode di browser. Login tersimpan di `~intelligo/.codex`.

Jangan menempel token di chat, repo, atau log.

### 3. Isi env worker (`/etc/intelligo/worker.env`, izin 600)

Minimal: `DATABASE_URL`, `ORG_ID`, `MODEL_WORK`, `MODEL_FAST`, `CLAUDE_CODE_OAUTH_TOKEN`,
`TEBAR_API_KEY`, `TEBAR_ACCOUNT_IDS`, `FONNTE_TOKEN`, `APPROVER_WA`, `WA_GROUP_ID`, `APPROVAL_LINK_SECRET`,
`PUBLIC_SITE_URL`,
`NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`. Contoh lengkap ada di `.env.example`.

### 4. Key Tebar dan webhook

1. Dashboard Tebar: buat API key baca-tulis, isi `TEBAR_API_KEY`.
2. `curl -H "Authorization: Bearer $TEBAR_API_KEY" https://api.tebar.app/v1/accounts`, salin `id` akun Instagram ke `TEBAR_ACCOUNT_IDS`.
3. Daftarkan webhook `https://<domain>/api/tebar/webhook` untuk `post.published` dan `post.failed`; simpan secret `whsec_...` sebagai `TEBAR_WEBHOOK_SECRET` di env Vercel.

### 4b. Notifikasi WhatsApp (Fonnte)

WhatsApp adalah saluran notifikasi utama; Telegram tetap bisa dipakai sebagai cadangan bila
variabelnya diisi.

1. Isi `FONNTE_TOKEN` (token perangkat Fonnte yang sudah tersambung) di env worker dan Vercel.
2. `APPROVER_WA` (opsional di mode grup): nomor yang boleh menyetujui lewat chat pribadi, dipisah koma.
3. Mode grup (disarankan): isi `WA_GROUP_ID` (misalnya `120363...@g.us`, lihat di dashboard Fonnte
   menu grup) di keduanya. Nomor Fonnte harus anggota grup. Semua notifikasi masuk ke grup;
   tautan di pesan mengarah ke dashboard (perlu login), bukan tautan keputusan sekali pakai.
   Tanpa `WA_GROUP_ID`, pesan dikirim pribadi ke nomor pertama `APPROVER_WA` dengan tautan
   keputusan bertanda tangan.
4. Opsional, balasan langsung: isi `FONNTE_WEBHOOK_SECRET` (acak, panjang) di Vercel, lalu di
   dashboard Fonnte isi webhook perangkat dengan
   `https://<domain>/api/fonnte/webhook?secret=<FONNTE_WEBHOOK_SECRET>`.
   - Di grup: mention nomor bot, lalu `SETUJU K7QX`, `REVISI K7QX <catatan>`, atau `TOLAK K7QX`.
     Kode boleh dihilangkan bila hanya satu konten yang menunggu.
   - Anggota grup mana pun yang me-mention bot dihitung sebagai penyetuju (keputusan Owner, lihat
     SPEC Fase 10). Jaga keanggotaan grup: menambah anggota sama dengan menambah penyetuju.
   - Di chat pribadi hanya nomor di `APPROVER_WA` yang dihitung.
   - Fonnte hanya punya satu webhook per perangkat: bila perangkat dipakai aplikasi lain yang
     sudah memakai webhook, lewati langkah ini dan setujui lewat dashboard.

### 5. Jalankan worker sebagai service (hidup lagi setelah crash atau reboot)

```bash
sudo cp deploy/systemd/intelligo-worker.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now intelligo-worker
journalctl -u intelligo-worker -f
```

### 6. Pemantauan

- Halaman **Karyawan** di dashboard: status worker (Aktif atau Tidak aktif), jeda kuota, hasil dan error tiap peran.
- Watchdog: isi `CRON_SECRET` di Vercel, lalu panggil `GET /api/cron/watchdog` dengan header
  `Authorization: Bearer <CRON_SECRET>` setiap 5 menit (misalnya cron-job.org atau UptimeRobot;
  cron bawaan Vercel paket Hobby hanya sekali sehari). Worker diam lebih dari 5 menit memberi satu
  alert WhatsApp (dan Telegram bila diisi), dan satu pesan lagi saat pulih.
- Kuota Claude atau Codex habis: pipeline dijeda otomatis dan WhatsApp diberi tahu.

### 7. Menyetujui konten

1. Ide masuk (dari kalender mingguan, Trend Scout, atau tombol "Tambah ide" di Papan Konten).
2. Gerbang 1: setujui, minta revisi, atau tolak ide di Papan Konten, WhatsApp (balas kode atau buka tautan), Telegram, atau tautan email.
3. Tim AI membuat desain, caption, dan QA.
4. Gerbang 2: periksa slide dan caption, isi jadwal tayang (WIB), lalu "Setujui".
5. Publisher mengirim ke Tebar; status berubah menjadi Terjadwal, lalu Tayang atau Gagal lewat webhook.

Mode uji: biarkan dry-run menyala di Pengaturan sampai siap tayang sungguhan.
Rincian teknis: `docs/WORKER-CLAUDE-CLI.md`.
