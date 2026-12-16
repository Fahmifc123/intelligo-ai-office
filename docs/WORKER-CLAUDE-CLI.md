# Worker konten dengan Claude Code CLI (tanpa API key)

Strategist dan Copywriter memanggil `claude -p` (mode headless Claude Code) yang login memakai
langganan Claude. Worker tidak membutuhkan `ANTHROPIC_API_KEY` untuk peran ini.

## Sekali di VPS

1. Pasang Node 22 dan Claude Code: `npm install -g @anthropic-ai/claude-code`.
2. Login tahan lama: jalankan `claude setup-token`, ikuti tautan di browser, salin token yang muncul.
3. Simpan token hanya di env worker, misalnya `/etc/intelligo/worker.env`:
   `CLAUDE_CODE_OAUTH_TOKEN=...` (izin file 600, jangan di-commit, jangan ditempel di chat).
4. Pastikan `CONTENT_LLM_BACKEND=cli` (bawaan). Bila `claude` tidak ada di PATH service,
   isi `CLAUDE_CLI_PATH` dengan path lengkapnya (`which claude`).
5. Uji: `claude -p "balas ok" --output-format json --tools ""` harus berakhir `"is_error":false`.

## Cara kerjanya

- Setiap panggilan berjalan di folder sementara yang kosong, tanpa tool, tanpa MCP, dan tanpa
  menyimpan sesi. Jawaban diminta dalam JSON sesuai skema lalu divalidasi Zod; bila tidak valid
  dicoba sekali lagi, setelah itu item masuk jalur coba ulang biasa.
- Pemakaian token dicatat di `llm_usage` dengan model berawalan `cli:` dan biaya 0 (langganan).

## Kuota habis

Bila CLI melapor batas pemakaian tercapai, item dikembalikan tanpa menghabiskan jatah coba ulang,
pipeline konten dijeda (`Pause` di dashboard), dan pemberitahuan dikirim ke WhatsApp (dan Telegram bila diisi). Setelah kuota
pulih, lanjutkan dari tombol jeda di Papan Konten.

## Login kedaluwarsa

Bila CLI melapor belum login, tahap gagal dengan pesan "Claude Code belum login di worker" dan
mengikuti jalur coba ulang lalu `needs_human`. Ulangi langkah 2 dan 3, restart worker.

# Desain dengan Codex CLI dan Finisher

## Sekali di VPS

1. Pasang Codex CLI: `npm install -g @openai/codex`.
2. Login dengan akun ChatGPT: `codex login` (di VPS tanpa browser: `codex login --device-auth`).
   Kredensial tersimpan di `~/.codex` milik user service worker; jangan disalin ke repo.
3. Pastikan `IMAGE_BACKEND=codex` (bawaan). Bila `codex` tidak di PATH service, isi `CODEX_CLI_PATH`.

## Alur desain

1. Template merender teks slide (font Inter, warna navy + oranye) dengan ruang kosong untuk logo.
2. Codex `$imagegen` hanya membuat ilustrasi cover tanpa teks, logo, atau wajah. Codex berjalan
   di folder sementara dengan sandbox `workspace-write`.
3. Finisher (`apps/worker/src/content/design/finisher.ts`) menempel logo resmi dari `brand/`,
   memasang foto pembicara asli dari `brand/speakers/` bila diisi, lalu membuat tiga ukuran:
   feed 1080x1350, square 1080x1080, story 1080x1920.
4. Bila ide memakai foto pembicara, ilustrasi AI dilewati sama sekali.

Kuota Codex habis diperlakukan sama seperti kuota Claude: pipeline dijeda dan WhatsApp diberi tahu.

# Publikasi lewat Tebar

1. Di dashboard Tebar: buat API key dengan akses baca-tulis. Simpan sebagai `TEBAR_API_KEY` di env
   worker saja.
2. Ambil id akun Instagram: `curl -H "Authorization: Bearer $TEBAR_API_KEY" https://api.tebar.app/v1/accounts`,
   isi `TEBAR_ACCOUNT_IDS` (pisahkan koma bila lebih dari satu).
3. Daftarkan webhook (`POST /v1/webhooks`) ke `https://<domain dashboard>/api/tebar/webhook` dengan
   event `post.published` dan `post.failed`. Simpan `secret` (`whsec_...`) yang muncul sekali sebagai
   `TEBAR_WEBHOOK_SECRET` di env web (Vercel).
4. Matikan dry-run di Pengaturan bila sudah siap tayang sungguhan.

Alur: setelah Fahmi menyetujui di gerbang final, Publisher mengirim post ke Tebar beserta jadwalnya
dan status menjadi "Terjadwal". Tebar yang menayangkan pada waktunya, lalu webhook mengubah status
menjadi "Tayang" (dengan permalink) atau "Gagal" (dengan alasannya).

Pengaman:
- Publisher menolak item tanpa `approved_at` dan `approved_by`.
- Setiap post memakai `Idempotency-Key` yang disimpan sebelum request, jadi coba ulang atau worker
  yang mati di tengah jalan tidak pernah membuat post ganda.
- Webhook dicek tanda tangannya (HMAC-SHA256, toleransi 5 menit) dan event ganda diabaikan.
- "Ulangi" pada item gagal meminta Tebar mencoba ulang post yang sama, bukan membuat post baru.
- Jadwal item yang sudah ada di Tebar diubah langsung di Tebar.
