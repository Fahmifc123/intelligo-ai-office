'use client';

import { useState, useTransition } from 'react';
import {
  deleteContent,
  deleteContentAtGate,
  resetContent,
  requestContentIdeas,
} from '@/app/actions/content';

/** "Cari ide baru": asks the strategist for 3 to 5 fresh ideas, optionally on a topic. */
export function RequestIdeas({
  pending,
  onError,
}: {
  /** A request is already waiting for the worker. */
  pending: boolean;
  onError(message: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [topic, setTopic] = useState('');
  const [busy, start] = useTransition();
  const [sent, setSent] = useState(false);

  const submit = (): void => {
    start(async () => {
      const result = await requestContentIdeas({ topic: topic.trim() || undefined });
      if (!result.ok) onError(result.error);
      else {
        setSent(true);
        setOpen(false);
        setTopic('');
      }
    });
  };

  if (pending || sent) {
    return (
      <p className="text-xs text-muted" data-testid="ideas-requested">
        Strategist sedang mencari ide baru. Ide akan muncul di bagian persetujuan ide.
      </p>
    );
  }
  if (!open) {
    return (
      <button
        type="button"
        data-testid="request-ideas"
        onClick={() => setOpen(true)}
        className="rounded-full border border-line px-3 py-1.5 text-sm font-semibold"
      >
        Cari ide baru
      </button>
    );
  }
  return (
    <fieldset disabled={busy} className="grid gap-2 rounded-xl border border-line p-3">
      <label className="grid gap-1 text-xs font-semibold">
        Topik (opsional)
        <input
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          placeholder="Misal: karier data untuk fresh graduate"
          className="rounded-lg border border-line bg-surface-2 px-2 py-1.5 text-sm font-normal"
        />
        <span className="font-normal text-muted">
          Kosongkan agar strategist memilih sendiri dari tren dan jadwal kelas.
        </span>
      </label>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={submit}
          className="rounded-full bg-accent px-4 py-1.5 text-sm font-semibold text-accent-ink"
        >
          {busy ? 'Mengirim...' : 'Cari 3 ide terbaik'}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-full border border-line px-4 py-1.5 text-sm font-semibold"
        >
          Batal
        </button>
      </div>
    </fieldset>
  );
}

/** Owner-only delete with an inline confirmation step. */
export function DeleteContentButton({
  contentId,
  title,
  onError,
}: {
  contentId: string;
  title: string;
  onError(message: string): void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, start] = useTransition();

  if (!confirming) {
    return (
      <button
        type="button"
        data-testid="delete-content"
        onClick={() => setConfirming(true)}
        className="text-xs font-semibold text-warn hover:underline"
      >
        Hapus
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs">
      <span>Hapus &quot;{title.slice(0, 40)}&quot; permanen?</span>
      <button
        type="button"
        disabled={busy}
        data-testid="confirm-delete"
        onClick={() =>
          start(async () => {
            const result = await deleteContent({ contentId });
            if (!result.ok) {
              onError(result.error);
              setConfirming(false);
            }
          })
        }
        className="rounded-full bg-warn px-3 py-1 font-semibold text-white disabled:opacity-60"
      >
        {busy ? 'Menghapus...' : 'Ya, hapus'}
      </button>
      <button
        type="button"
        onClick={() => setConfirming(false)}
        className="rounded-full border border-line px-3 py-1 font-semibold"
      >
        Batal
      </button>
    </span>
  );
}

/** Owner-only "Hapus semua" for one approval gate, with an inline confirmation. */
export function DeleteGateButton({
  status,
  count,
  label,
  onError,
}: {
  status: 'awaiting_brief_approval' | 'awaiting_approval';
  count: number;
  label: string;
  onError(message: string): void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, start] = useTransition();
  if (count === 0) return null;
  if (!confirming) {
    return (
      <button
        type="button"
        data-testid="delete-gate"
        onClick={() => setConfirming(true)}
        className="text-xs font-semibold text-warn hover:underline"
      >
        Hapus semua
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs">
      <span>
        Hapus {count} {label} permanen?
      </span>
      <button
        type="button"
        disabled={busy}
        data-testid="confirm-delete-gate"
        onClick={() =>
          start(async () => {
            const result = await deleteContentAtGate({ status });
            if (!result.ok) onError(result.error);
            setConfirming(false);
          })
        }
        className="rounded-full bg-warn px-3 py-1 font-semibold text-white disabled:opacity-60"
      >
        {busy ? 'Menghapus...' : 'Ya, hapus semua'}
      </button>
      <button
        type="button"
        onClick={() => setConfirming(false)}
        className="rounded-full border border-line px-3 py-1 font-semibold"
      >
        Batal
      </button>
    </span>
  );
}

/** Owner: delete every unposted item (ideas, drafts, in progress) to start over. */
export function ResetContentButton({
  count,
  onError,
}: {
  count: number;
  onError(message: string): void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, start] = useTransition();
  if (count === 0) return null;
  if (!confirming) {
    return (
      <button
        type="button"
        data-testid="reset-content"
        onClick={() => setConfirming(true)}
        className="text-xs font-semibold text-warn hover:underline"
      >
        Hentikan dan hapus semua konten
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs">
      <span>
        Hentikan semua agen konten dan hapus {count} konten yang belum tayang (termasuk yang sedang
        dikerjakan)?
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          start(async () => {
            const result = await resetContent();
            if (!result.ok) onError(result.error);
            setConfirming(false);
          })
        }
        className="rounded-full bg-warn px-3 py-1 font-semibold text-white disabled:opacity-60"
      >
        {busy ? 'Menghapus...' : 'Ya, hapus semua'}
      </button>
      <button
        type="button"
        onClick={() => setConfirming(false)}
        className="rounded-full border border-line px-3 py-1 font-semibold"
      >
        Batal
      </button>
    </span>
  );
}
