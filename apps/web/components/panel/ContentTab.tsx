'use client';

import {
  CONTENT_BOARD_COLUMNS,
  CONTENT_FORMATS,
  CONTENT_PILLARS,
  CONTENT_STATUS_LABELS,
  ContentPillar,
  type ContentFormat,
  type MemberRole,
} from '@intelligo/shared';
import Image from 'next/image';
import { useState, useTransition } from 'react';
import { addContentIdea, decideContent, retryContent } from '@/app/actions/content';
import { formatTimeWib } from '@/lib/format';
import type { ContentItemRow, OfficeSnapshot } from '@/lib/office/types';

const PILLAR_LABELS: Record<ContentPillar, string> = {
  bootcamp: 'Bootcamp',
  private_course: 'Private course',
  tips: 'Tips',
  testimoni: 'Testimoni',
  jadwal: 'Jadwal',
};

const FORMAT_LABELS: Record<ContentFormat, string> = {
  poster: 'Poster',
  carousel: 'Carousel',
  reel: 'Reel',
};

const ATTENTION = new Set(['needs_human', 'failed', 'revision_requested']);

interface Props {
  snapshot: OfficeSnapshot;
  role: MemberRole;
  onError(message: string): void;
}

/** Papan Konten (Fase 10): ideas, the approval desk, and the pipeline by status. */
export function ContentTab({ snapshot, role, onError }: Props) {
  const items = Object.values(snapshot.contentItems).sort(
    (a, b) => b.updated_at.getTime() - a.updated_at.getTime(),
  );
  const waiting = items.filter((i) => i.status === 'awaiting_approval');
  const attention = items.filter((i) => ATTENTION.has(i.status));
  const canAdd = role === 'owner' || role === 'staff';
  const isOwner = role === 'owner';

  return (
    <div className="grid gap-4" data-testid="content-tab">
      {snapshot.settings?.content_paused ? (
        <p className="rounded-xl bg-warn/10 px-3 py-2 text-sm font-semibold text-warn">
          Semua agen konten sedang di-pause. Tidak ada pekerjaan baru yang diambil.
        </p>
      ) : null}
      {canAdd ? <NewIdeaForm snapshot={snapshot} onError={onError} /> : null}

      <section aria-label="Meja Approval" className="grid gap-2">
        <h3 className="text-xs font-bold tracking-wide text-muted uppercase">
          Menunggu approval Fahmi ({waiting.length})
        </h3>
        {waiting.length === 0 ? <p className="text-sm text-muted">Belum ada.</p> : null}
        {waiting.map((item) => (
          <ContentCard key={item.id} item={item} canDecide={isOwner} onError={onError} />
        ))}
      </section>

      {attention.length > 0 ? (
        <section aria-label="Perlu perhatian" className="grid gap-2">
          <h3 className="text-xs font-bold tracking-wide text-muted uppercase">
            Perlu perhatian ({attention.length})
          </h3>
          {attention.map((item) => (
            <ContentCard key={item.id} item={item} canDecide={isOwner} onError={onError} />
          ))}
        </section>
      ) : null}

      <section aria-label="Pipeline konten" className="grid gap-2">
        <h3 className="text-xs font-bold tracking-wide text-muted uppercase">Pipeline</h3>
        {CONTENT_BOARD_COLUMNS.filter((s) => s !== 'awaiting_approval').map((status) => {
          const column = items.filter((i) => i.status === status);
          return (
            <details key={status} open={column.length > 0 && status !== 'posted'}>
              <summary className="cursor-pointer text-sm font-semibold">
                {CONTENT_STATUS_LABELS[status]}{' '}
                <span className="font-normal text-muted">({column.length})</span>
              </summary>
              <ul className="mt-1 grid gap-1">
                {column.map((item) => (
                  <li
                    key={item.id}
                    data-testid="content-row"
                    data-status={item.status}
                    className="flex items-center justify-between gap-2 rounded-lg bg-surface-2 px-2.5 py-1.5 text-sm"
                  >
                    <span className="min-w-0 truncate">{item.title}</span>
                    <span className="shrink-0 text-xs text-muted">
                      {item.locked_by ? 'sedang dikerjakan · ' : ''}
                      {formatTimeWib(item.updated_at)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          );
        })}
      </section>
    </div>
  );
}

function NewIdeaForm({
  snapshot,
  onError,
}: {
  snapshot: OfficeSnapshot;
  onError(m: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [pillar, setPillar] = useState<ContentPillar>('bootcamp');
  const [format, setFormat] = useState<Exclude<ContentFormat, 'reel'>>('carousel');
  const [classId, setClassId] = useState<string>('');
  const [pending, startTransition] = useTransition();

  const submit = (): void => {
    startTransition(async () => {
      const result = await addContentIdea({ title, pillar, format, classId: classId || null });
      if (!result.ok) onError(result.error);
      else {
        setTitle('');
        setOpen(false);
      }
    });
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="justify-self-start rounded-full border border-line px-3 py-1.5 text-sm font-semibold"
      >
        Tambah ide
      </button>
    );
  }
  return (
    <fieldset disabled={pending} className="grid gap-2 rounded-xl border border-line p-3">
      <label className="grid gap-1 text-xs font-semibold">
        Ide konten
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Misal: Promo Bootcamp Batch 22 untuk fresh graduate"
          className="rounded-lg border border-line bg-surface-2 px-2 py-1.5 text-sm font-normal"
        />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-xs font-semibold">
          Pilar
          <select
            value={pillar}
            onChange={(e) => setPillar(ContentPillar.parse(e.target.value))}
            className="rounded-lg border border-line bg-surface px-2 py-1.5 text-sm font-normal"
          >
            {CONTENT_PILLARS.map((p) => (
              <option key={p} value={p}>
                {PILLAR_LABELS[p]}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-semibold">
          Format
          <select
            value={format}
            onChange={(e) => setFormat(e.target.value === 'poster' ? 'poster' : 'carousel')}
            className="rounded-lg border border-line bg-surface px-2 py-1.5 text-sm font-normal"
          >
            {CONTENT_FORMATS.filter((f) => f !== 'reel').map((f) => (
              <option key={f} value={f}>
                {FORMAT_LABELS[f]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="grid gap-1 text-xs font-semibold">
        Kelas terkait (opsional)
        <select
          value={classId}
          onChange={(e) => setClassId(e.target.value)}
          className="rounded-lg border border-line bg-surface px-2 py-1.5 text-sm font-normal"
        >
          <option value="">Tidak terkait kelas</option>
          {snapshot.classes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.nama_kelas}
            </option>
          ))}
        </select>
      </label>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={submit}
          disabled={title.trim().length < 3}
          className="rounded-full bg-accent px-4 py-1.5 text-sm font-semibold text-accent-ink disabled:opacity-50"
        >
          {pending ? 'Menyimpan...' : 'Simpan ide'}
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

function ContentCard({
  item,
  canDecide,
  onError,
}: {
  item: ContentItemRow;
  canDecide: boolean;
  onError(message: string): void;
}) {
  const [note, setNote] = useState('');
  const [revising, setRevising] = useState(false);
  const [pending, startTransition] = useTransition();
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>): void => {
    startTransition(async () => {
      const result = await fn();
      if (!result.ok && result.error) onError(result.error);
    });
  };

  return (
    <article
      data-testid="content-card"
      data-status={item.status}
      className="grid gap-2 rounded-xl border border-line p-3"
    >
      <header className="flex items-start justify-between gap-2">
        <p className="font-semibold">{item.title}</p>
        <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-semibold">
          {CONTENT_STATUS_LABELS[item.status]}
        </span>
      </header>
      {item.asset_urls.length > 0 ? (
        <ol className="flex snap-x gap-1.5 overflow-x-auto pb-1" aria-label="Slide">
          {item.asset_urls.map((url, i) => (
            <li key={url} className="w-28 shrink-0 snap-start">
              <a href={url} target="_blank" rel="noreferrer">
                <Image
                  src={url}
                  alt={`Slide ${i + 1}`}
                  width={1080}
                  height={1350}
                  unoptimized
                  className="aspect-[4/5] w-full rounded-lg border border-line object-cover"
                />
              </a>
            </li>
          ))}
        </ol>
      ) : null}
      {item.caption ? (
        <p className="line-clamp-6 text-sm whitespace-pre-wrap">{item.caption}</p>
      ) : null}
      {item.hashtags?.length ? (
        <p className="text-xs text-muted">{item.hashtags.join(' ')}</p>
      ) : null}
      {item.review_notes && item.status !== 'awaiting_approval' ? (
        <p className="rounded-lg bg-surface-2 px-2 py-1.5 text-xs">
          <span className="font-semibold">Catatan:</span> {item.review_notes}
        </p>
      ) : null}

      {canDecide && item.status === 'awaiting_approval' ? (
        <div className="grid gap-2">
          {revising ? (
            <label className="grid gap-1 text-xs font-semibold">
              Catatan revisi
              <textarea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="rounded-lg border border-line bg-surface-2 px-2 py-1.5 text-sm font-normal"
              />
            </label>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() => run(() => decideContent({ contentId: item.id, decision: 'approve' }))}
              className="rounded-full bg-accent px-4 py-1.5 text-sm font-semibold text-accent-ink disabled:opacity-50"
            >
              Approve
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                revising
                  ? run(() => decideContent({ contentId: item.id, decision: 'revise', note }))
                  : setRevising(true)
              }
              className="rounded-full border border-line px-4 py-1.5 text-sm font-semibold"
            >
              {revising ? 'Kirim revisi' : 'Revisi'}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => run(() => decideContent({ contentId: item.id, decision: 'reject' }))}
              className="px-2 py-1.5 text-sm font-semibold text-muted hover:text-accent"
            >
              Tolak
            </button>
          </div>
        </div>
      ) : null}
      {canDecide && (item.status === 'failed' || item.status === 'needs_human') ? (
        <button
          type="button"
          disabled={pending}
          onClick={() => run(() => retryContent({ contentId: item.id }))}
          className="justify-self-start rounded-full border border-line px-3 py-1.5 text-sm font-semibold"
        >
          {item.status === 'failed' ? 'Coba posting lagi' : 'Kembalikan ke brief'}
        </button>
      ) : null}
      {!canDecide && item.status === 'awaiting_approval' ? (
        <p className="text-xs text-muted">Hanya Owner yang bisa memutuskan.</p>
      ) : null}
    </article>
  );
}
