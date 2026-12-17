# Aset merek resmi

File di folder ini ditempel apa adanya oleh skrip Finisher (`apps/worker/src/content/design/finisher.ts`).
AI tidak pernah menggambar logo.

- `logo-light-bg.png`: logo untuk latar terang.
- `logo-dark-bg.png`: logo untuk latar gelap (navy).
- `logos/`: varian resmi dari file master (horizontal dan ikon; warna penuh, navy, oranye,
  putih). Finisher memilih otomatis: latar terang memakai `horizontal-color`, latar oranye
  memakai `horizontal-white`, latar navy memakai `logo-dark-bg.png`.
- `speakers/<nama>.jpg`: foto pembicara/trainer asli. Dipakai apa adanya (hanya dipotong dan diperkecil),
  tidak pernah dibuat atau diubah AI. Nama file = slug yang diisi di kolom "Foto pembicara" ide konten.

Ganti file dengan versi resmi terbaru bila logo berubah; nama file harus tetap.

## Playbook konten

`brand/playbooks/` berisi panduan brainstorming dan produksi carousel (first text, image elements, alur persuasi, checklist). Agen strategist dan designer mengikuti ringkasannya di `agents/prompts/`.
