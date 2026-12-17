'use client';

import { zipSync } from 'fflate';
import Image from 'next/image';
import { useEffect, useState } from 'react';

interface Props {
  title: string;
  urls: string[];
  onError(message: string): void;
}

function fileName(title: string, index: number, url: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  const ext = url.split('?')[0]?.split('.').pop() ?? 'jpg';
  return `${slug || 'konten'}-${String(index + 1).padStart(2, '0')}.${ext}`;
}

/** Packs every slide into one ZIP; fetched as blobs because storage is on another origin. */
async function downloadAll(title: string, urls: string[]): Promise<void> {
  const files: Record<string, Uint8Array> = {};
  for (const [i, url] of urls.entries()) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    files[fileName(title, i, url)] = new Uint8Array(await res.arrayBuffer());
  }
  // Images are already compressed: store them as-is.
  const zipped = zipSync(files, { level: 0 });
  const href = URL.createObjectURL(new Blob([zipped as BlobPart], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = href;
  a.download = `${fileName(title, 0, 'x.zip').replace(/-01\.zip$/, '')}.zip`;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
}

/** Buttons for a carousel: a side-by-side preview of all slides and a download of every file. */
export function SlideActions({ title, urls, onError }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const download = () => {
    setBusy(true);
    downloadAll(title, urls)
      .catch(() => onError('Gagal mengunduh slide. Coba lagi.'))
      .finally(() => setBusy(false));
  };

  return (
    <>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          data-testid="preview-slides"
          onClick={() => setOpen(true)}
          className="rounded-lg border border-line px-2.5 py-1 text-xs font-semibold hover:bg-surface-2"
        >
          Pratinjau {urls.length} slide
        </button>
        <button
          type="button"
          data-testid="download-slides"
          disabled={busy}
          onClick={download}
          className="rounded-lg border border-line px-2.5 py-1 text-xs font-semibold hover:bg-surface-2 disabled:opacity-60"
        >
          {busy ? 'Mengunduh...' : 'Unduh semua (ZIP)'}
        </button>
      </div>
      {open ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Pratinjau ${title}`}
          data-testid="slide-preview"
          className="fixed inset-0 z-50 flex flex-col bg-black/85 p-4"
          onClick={() => setOpen(false)}
        >
          <div className="mb-3 flex items-center justify-between gap-2 text-white">
            <p className="truncate text-sm font-semibold">
              {title} · {urls.length} slide
            </p>
            <div className="flex shrink-0 gap-2" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                disabled={busy}
                onClick={download}
                className="rounded-lg border border-white/40 px-3 py-1 text-xs font-semibold disabled:opacity-60"
              >
                {busy ? 'Mengunduh...' : 'Unduh semua (ZIP)'}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg border border-white/40 px-3 py-1 text-xs font-semibold"
              >
                Tutup
              </button>
            </div>
          </div>
          <ol
            className="flex min-h-0 flex-1 items-center gap-3 overflow-x-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {urls.map((url, i) => (
              <li key={url} className="h-full max-h-[80vh] shrink-0">
                <Image
                  src={url}
                  alt={`Slide ${i + 1}`}
                  width={1080}
                  height={1350}
                  unoptimized
                  className="h-full w-auto rounded-lg"
                />
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </>
  );
}
