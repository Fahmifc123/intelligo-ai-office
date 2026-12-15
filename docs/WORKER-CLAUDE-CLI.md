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
pipeline konten dijeda (`Pause` di dashboard), dan pemberitahuan dikirim ke Telegram. Setelah kuota
pulih, lanjutkan dari tombol jeda di Papan Konten.

## Login kedaluwarsa

Bila CLI melapor belum login, tahap gagal dengan pesan "Claude Code belum login di worker" dan
mengikuti jalur coba ulang lalu `needs_human`. Ulangi langkah 2 dan 3, restart worker.
