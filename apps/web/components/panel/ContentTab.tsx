'use client';

import {
  CONTENT_BOARD_COLUMNS,
  CONTENT_FORMATS,
  CONTENT_PILLARS,
  CONTENT_STATUS_LABELS,
  ContentBrief,
  ContentPillar,
  DESIGN_STYLE_LABELS,
  DesignStyle,
  IMAGE_BACKEND_LABELS,
  ImageBackend,
  type ContentEventType,
  type ContentFormat,
  type MemberRole,
} from '@intelligo/shared';
import Image from 'next/image';
import { useState, useTransition } from 'react';
import {
  addContentIdea,
  decideContent,
  rescheduleContent,
  retryContent,
  sendToFinalGate,
} from '@/app/actions/content';
import {
  DeleteContentButton,
  DeleteGateButton,
  RequestIdeas,
  ResetContentButton,
} from './ContentControls';
import { SlideActions } from './SlidePreview';
import { formatDateTimeWib, formatTimeWib } from '@/lib/format';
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

const DECISION_LABELS: Record<string, string> = {
  approve: 'setuju',
  revise: 'revisi',
  reject: 'tolak',
  schedule: 'ubah jadwal',
};

/** Date as the value of a datetime-local input in WIB. */
function toWibInput(date: Date | null): string {
  if (!date) return '';
  return new Date(date.getTime() + 7 * 3600_000).toISOString().slice(0, 16);
}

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
  const ideas = items.filter((i) => i.status === 'awaiting_brief_approval');
  const waiting = items.filter((i) => i.status === 'awaiting_approval');
  const upcoming = items.filter((i) => i.status === 'approved' || i.status === 'scheduled');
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
      {canAdd ? (
        <div className="grid gap-2">
          <RequestIdeas
            pending={Boolean(snapshot.settings?.ideas_requested_at)}
            onError={onError}
          />
          <NewIdeaForm snapshot={snapshot} onError={onError} />
          {isOwner ? (
            <ResetContentButton
              count={items.filter((i) => i.status !== 'posted').length}
              onError={onError}
            />
          ) : null}
        </div>
      ) : null}

      <details open aria-label="Persetujuan ide" className="group/gate grid gap-2">
        <summary className="cursor-pointer">
          <h3 className="inline text-xs font-bold tracking-wide text-muted uppercase">
            Gerbang 1: persetujuan ide ({ideas.length})
          </h3>
        </summary>
        {isOwner ? (
          <DeleteGateButton
            status="awaiting_brief_approval"
            count={ideas.length}
            label="ide"
            onError={onError}
          />
        ) : null}
        {ideas.length === 0 ? <p className="text-sm text-muted">Belum ada.</p> : null}
        {ideas.map((item) => (
          <CollapsibleCard
            key={item.id}
            item={item}
            canDecide={isOwner}
            onError={onError}
            snapshot={snapshot}
          />
        ))}
      </details>

      <details open aria-label="Meja Approval" className="group/gate grid gap-2">
        <summary className="cursor-pointer">
          <h3 className="inline text-xs font-bold tracking-wide text-muted uppercase">
            Gerbang 2: persetujuan final ({waiting.length})
          </h3>
        </summary>
        {waiting.length === 0 ? <p className="text-sm text-muted">Belum ada.</p> : null}
        {waiting.map((item) => (
          <CollapsibleCard
            key={item.id}
            item={item}
            canDecide={isOwner}
            onError={onError}
            snapshot={snapshot}
          />
        ))}
      </details>

      {upcoming.length > 0 ? (
        <details open aria-label="Siap tayang" className="group/gate grid gap-2">
          <summary className="cursor-pointer">
            <h3 className="inline text-xs font-bold tracking-wide text-muted uppercase">
              Disetujui, menunggu tayang ({upcoming.length})
            </h3>
          </summary>
          {upcoming.map((item) => (
            <CollapsibleCard
              key={item.id}
              item={item}
              canDecide={isOwner}
              onError={onError}
              snapshot={snapshot}
            />
          ))}
        </details>
      ) : null}

      {attention.length > 0 ? (
        <details open aria-label="Perlu perhatian" className="group/gate grid gap-2">
          <summary className="cursor-pointer">
            <h3 className="inline text-xs font-bold tracking-wide text-muted uppercase">
              Perlu perhatian ({attention.length})
            </h3>
          </summary>
          {attention.map((item) => (
            <CollapsibleCard
              key={item.id}
              item={item}
              canDecide={isOwner}
              onError={onError}
              snapshot={snapshot}
            />
          ))}
        </details>
      ) : null}

      <section aria-label="Pipeline konten" className="grid gap-2">
        <h3 className="text-xs font-bold tracking-wide text-muted uppercase">Pipeline</h3>
        {CONTENT_BOARD_COLUMNS.filter(
          (s) =>
            !['awaiting_brief_approval', 'awaiting_approval', 'approved', 'scheduled'].includes(s),
        ).map((status) => {
          const column = items.filter((i) => i.status === status);
          return (
            <details key={status} open={column.length > 0 && status !== 'posted'}>
              <summary className="cursor-pointer text-sm font-semibold">
                {CONTENT_STATUS_LABELS[status]}{' '}
                <span className="font-normal text-muted">({column.length})</span>
              </summary>
              <ul className="mt-1 grid gap-1">
                {column.map((item) => (
                  <li key={item.id} data-testid="content-row" data-status={item.status}>
                    <details className="rounded-lg bg-surface-2 px-2.5 py-1.5 text-sm">
                      <summary className="flex cursor-pointer items-center justify-between gap-2">
                        <span className="min-w-0 truncate">{item.title}</span>
                        <span className="shrink-0 text-xs text-muted">
                          {item.locked_by
                            ? `${agentName(snapshot, item.locked_by)} sedang mengerjakan · `
                            : ''}
                          {formatTimeWib(item.updated_at)}
                        </span>
                      </summary>
                      <ContentTimeline snapshot={snapshot} contentId={item.id} />
                      {isOwner ? (
                        <div className="mt-2">
                          <DeleteContentButton
                            contentId={item.id}
                            title={item.title}
                            onError={onError}
                          />
                        </div>
                      ) : null}
                    </details>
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
  const [speakerPhoto, setSpeakerPhoto] = useState('');
  const [designStyle, setDesignStyle] = useState<DesignStyle>('illustrated');
  const [pending, startTransition] = useTransition();

  const submit = (): void => {
    startTransition(async () => {
      const result = await addContentIdea({
        title,
        pillar,
        format,
        classId: classId || null,
        speakerPhoto: speakerPhoto.trim() || null,
        designStyle,
      });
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
        Mode desain
        <select
          value={designStyle}
          onChange={(e) => setDesignStyle(DesignStyle.parse(e.target.value))}
          className="rounded-lg border border-line bg-surface px-2 py-1.5 text-sm font-normal"
        >
          {DesignStyle.options.map((d) => (
            <option key={d} value={d}>
              {DESIGN_STYLE_LABELS[d]}
            </option>
          ))}
        </select>
        <span className="font-normal text-muted">
          Text-first: tipografi tegas tanpa gambar AI, cepat dan teks selalu tepat.
        </span>
      </label>
      <label className="grid gap-1 text-xs font-semibold">
        Foto pembicara (opsional)
        <input
          value={speakerPhoto}
          onChange={(e) => setSpeakerPhoto(e.target.value)}
          placeholder="Nama file di brand/speakers, misal: budi-santoso"
          className="rounded-lg border border-line bg-surface-2 px-2 py-1.5 text-sm font-normal"
        />
        <span className="font-normal text-muted">
          Foto asli dipakai apa adanya. Tanpa foto, cover memakai ilustrasi AI dengan tokoh fiktif.
        </span>
      </label>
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

function agentName(snapshot: OfficeSnapshot, id: string): string {
  return snapshot.agents.find((a) => a.id === id)?.name ?? id;
}

const EVENT_LABELS: Record<ContentEventType, string> = {
  claimed: 'mulai',
  progress: 'proses',
  handoff: 'serah ke tahap berikut',
  transition: 'pindah tahap',
  error: 'gagal',
  approved: 'disetujui',
  revision: 'revisi',
  rejected: 'ditolak',
  posted: 'tayang',
  would_post: 'simulasi tayang',
  notified: 'notifikasi terkirim',
};

/** Who did what on one content item, newest first, from content_events. */
function ContentTimeline({ snapshot, contentId }: { snapshot: OfficeSnapshot; contentId: string }) {
  const events = snapshot.contentEvents.filter((e) => e.content_id === contentId);
  if (events.length === 0) {
    return <p className="mt-1 text-xs text-muted">Belum ada catatan proses.</p>;
  }
  return (
    <ol
      className="mt-2 grid gap-1 border-l border-line pl-2 text-xs"
      data-testid="content-timeline"
    >
      {events.map((e) => (
        <li key={String(e.id)} className={e.type === 'error' ? 'text-warn' : undefined}>
          <span className="text-muted">{formatTimeWib(e.created_at)}</span> ·{' '}
          <span className="font-semibold">
            {e.agent_id ? agentName(snapshot, e.agent_id) : e.actor}
          </span>{' '}
          <span className="text-muted">({EVENT_LABELS[e.type]})</span>
          {e.message ? `: ${e.message}` : ''}
        </li>
      ))}
    </ol>
  );
}

function CollapsibleCard(props: Parameters<typeof ContentCard>[0]) {
  const { item } = props;
  return (
    <details className="rounded-lg border border-line bg-surface">
      <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-sm">
        <span className="min-w-0 flex-1 font-semibold">{item.title}</span>
        <span className="text-xs text-muted">
          {CONTENT_STATUS_LABELS[item.status]}
          {item.scheduled_at ? ` · ${formatDateTimeWib(item.scheduled_at)}` : ''}
        </span>
      </summary>
      <div className="p-2 pt-0">
        <ContentCard {...props} />
      </div>
    </details>
  );
}

function ContentCard({
  item,
  canDecide,
  onError,
  snapshot,
}: {
  snapshot: OfficeSnapshot;
  item: ContentItemRow;
  canDecide: boolean;
  onError(message: string): void;
}) {
  const [note, setNote] = useState('');
  const [revising, setRevising] = useState(false);
  // Slides picked for a final-gate revision (1-based); sent as "slide 1,3 ..." like on WhatsApp.
  const [picked, setPicked] = useState<number[]>([]);
  const togglePick = (n: number): void =>
    setPicked((current) =>
      current.includes(n) ? current.filter((x) => x !== n) : [...current, n].sort((a, b) => a - b),
    );
  const revisionNote = (picked.length > 0 ? `slide ${picked.join(',')} ` : '') + note.trim();
  const [schedule, setSchedule] = useState(toWibInput(item.scheduled_at));
  const [styleChoice, setStyleChoice] = useState<DesignStyle>(item.design_style);
  const [backendChoice, setBackendChoice] = useState<ImageBackend | ''>(item.image_backend ?? '');
  const gate = item.status === 'awaiting_brief_approval' || item.status === 'awaiting_approval';
  const brief = ContentBrief.safeParse(item.brief);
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
      {item.status === 'awaiting_brief_approval' && brief.success ? (
        <div className="grid gap-1 rounded-lg bg-surface-2 p-2.5 text-sm" data-testid="brief">
          <p>
            <span className="font-semibold">Hook:</span> {brief.data.hooks.join(' / ')}
          </p>
          <p>
            <span className="font-semibold">Angle:</span> {brief.data.angle}
          </p>
          <ol className="list-decimal pl-5">
            {brief.data.slides.map((s, i) => (
              <li key={i}>
                {s.heading}
                {s.body ? <span className="text-muted"> - {s.body}</span> : null}
              </li>
            ))}
          </ol>
          <p>
            <span className="font-semibold">CTA:</span> {brief.data.cta}
          </p>
        </div>
      ) : null}
      {item.scheduled_at ? (
        <p className="text-xs text-muted">
          Jadwal tayang: {formatDateTimeWib(item.scheduled_at)} WIB
        </p>
      ) : null}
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
      {item.asset_urls.length > 0 ? (
        <SlideActions title={item.title} urls={item.asset_urls} onError={onError} />
      ) : null}
      {item.caption ? (
        <p className="line-clamp-6 text-sm whitespace-pre-wrap">{item.caption}</p>
      ) : null}
      {item.hashtags?.length ? (
        <p className="text-xs text-muted">{item.hashtags.join(' ')}</p>
      ) : null}
      {item.review_notes && !gate ? (
        <p className="rounded-lg bg-surface-2 px-2 py-1.5 text-xs">
          <span className="font-semibold">Catatan:</span> {item.review_notes}
        </p>
      ) : null}

      {canDecide && gate ? (
        <div className="grid gap-2">
          {item.status === 'awaiting_approval' ? (
            <label className="grid gap-1 text-xs font-semibold">
              Jadwal tayang (WIB, opsional)
              <input
                type="datetime-local"
                value={schedule}
                onChange={(e) => setSchedule(e.target.value)}
                className="rounded-lg border border-line bg-surface-2 px-2 py-1.5 text-sm font-normal"
              />
            </label>
          ) : null}
          {item.status === 'awaiting_brief_approval' ? (
            <div className="grid grid-cols-2 gap-2">
              <label className="grid gap-1 text-xs font-semibold">
                Mode desain
                <select
                  value={styleChoice}
                  onChange={(e) => setStyleChoice(DesignStyle.parse(e.target.value))}
                  className="rounded-lg border border-line bg-surface px-2 py-1.5 text-sm font-normal"
                >
                  {DesignStyle.options.map((d) => (
                    <option key={d} value={d}>
                      {DESIGN_STYLE_LABELS[d]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-xs font-semibold">
                Mesin gambar
                <select
                  value={backendChoice}
                  onChange={(e) =>
                    setBackendChoice(e.target.value ? ImageBackend.parse(e.target.value) : '')
                  }
                  className="rounded-lg border border-line bg-surface px-2 py-1.5 text-sm font-normal"
                >
                  <option value="">Bawaan worker</option>
                  {ImageBackend.options.map((b) => (
                    <option key={b} value={b}>
                      {IMAGE_BACKEND_LABELS[b]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}
          {revising ? (
            <div className="grid gap-2 rounded-lg border border-line p-2">
              {item.status === 'awaiting_approval' && item.asset_urls.length > 0 ? (
                <div className="grid gap-1">
                  <span className="text-xs font-semibold">
                    Pilih slide yang direvisi{' '}
                    <span className="font-normal text-muted">
                      (kosongkan untuk merevisi seluruh carousel)
                    </span>
                  </span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {item.asset_urls.map((url, i) => {
                      const n = i + 1;
                      const on = picked.includes(n);
                      return (
                        <button
                          key={url}
                          type="button"
                          aria-pressed={on}
                          aria-label={`Slide ${n}`}
                          onClick={() => togglePick(n)}
                          className={`relative overflow-hidden rounded-md border-2 ${on ? 'border-accent' : 'border-transparent opacity-70 hover:opacity-100'}`}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={url} alt={`Pratinjau slide ${n}`} className="block w-full" />
                          <span
                            className={`absolute left-1 top-1 rounded-full px-1.5 text-[10px] font-bold ${on ? 'bg-accent text-accent-ink' : 'bg-surface text-ink'}`}
                          >
                            {n}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <span className="text-xs text-muted">
                    {picked.length > 0
                      ? `Slide ${picked.join(', ')} dikirim beserta pratinjaunya; slide lain tidak diubah.`
                      : 'Semua slide boleh diubah. Pratinjau seluruh carousel tetap dikirim.'}
                  </span>
                </div>
              ) : null}
              <label className="grid gap-1 text-xs font-semibold">
                Prompt revisi
                <textarea
                  rows={4}
                  value={note}
                  maxLength={980}
                  placeholder="Contoh: rapikan kalimat salah kaprah, tambahkan 1 gambar laptop dengan grafik"
                  onChange={(e) => setNote(e.target.value)}
                  className="rounded-lg border border-line bg-surface-2 px-2 py-1.5 text-sm font-normal"
                />
                <span className="justify-self-end font-normal text-muted">
                  {revisionNote.length}/1000
                </span>
              </label>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                run(() =>
                  decideContent({
                    contentId: item.id,
                    decision: 'approve',
                    // Same option words as the WhatsApp reply; the worker reads them.
                    ...(item.status === 'awaiting_brief_approval'
                      ? {
                          note: [
                            styleChoice === 'text_first' ? 'text-first' : 'normal',
                            backendChoice === 'openai' ? 'api' : backendChoice,
                          ]
                            .filter(Boolean)
                            .join(' '),
                        }
                      : {}),
                    ...(item.status === 'awaiting_approval' && schedule
                      ? { scheduledAt: schedule }
                      : {}),
                  }),
                )
              }
              className="rounded-full bg-accent px-4 py-1.5 text-sm font-semibold text-accent-ink disabled:opacity-50"
            >
              {item.status === 'awaiting_brief_approval' ? 'Setujui ide' : 'Setujui'}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                revising
                  ? run(() =>
                      decideContent({ contentId: item.id, decision: 'revise', note: revisionNote }),
                    )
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
      {canDecide && item.status === 'needs_human' && item.asset_urls.length > 0 ? (
        <button
          type="button"
          disabled={pending}
          onClick={() => run(() => sendToFinalGate({ contentId: item.id }))}
          className="justify-self-start rounded-full bg-accent px-3 py-1.5 text-sm font-semibold text-accent-ink"
        >
          Kirim ke persetujuan final (WA)
        </button>
      ) : null}
      {canDecide && (item.status === 'approved' || item.status === 'scheduled') ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-xs font-semibold">
            Ubah jadwal (WIB)
            <input
              type="datetime-local"
              value={schedule}
              onChange={(e) => setSchedule(e.target.value)}
              className="rounded-lg border border-line bg-surface-2 px-2 py-1.5 text-sm font-normal"
            />
          </label>
          <button
            type="button"
            disabled={pending || !schedule}
            onClick={() =>
              run(() => rescheduleContent({ contentId: item.id, scheduledAt: schedule }))
            }
            className="rounded-full border border-line px-3 py-1.5 text-sm font-semibold"
          >
            Simpan jadwal
          </button>
        </div>
      ) : null}
      {item.human_notes.length > 0 ? (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted">
            Riwayat keputusan ({item.human_notes.length})
          </summary>
          <ol className="mt-1 grid gap-1" data-testid="human-notes">
            {item.human_notes.map((n, i) => (
              <li key={i}>
                {formatDateTimeWib(new Date(n.at))} · {n.by} ·{' '}
                {n.stage === 'brief' ? 'ide' : 'final'} · {DECISION_LABELS[n.decision]}
                {n.note ? `: ${n.note}` : ''}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      <details className="text-xs">
        <summary className="cursor-pointer text-muted">Proses dan siapa yang mengerjakan</summary>
        <ContentTimeline snapshot={snapshot} contentId={item.id} />
      </details>
      {canDecide ? (
        <DeleteContentButton contentId={item.id} title={item.title} onError={onError} />
      ) : null}
      {!canDecide && gate ? (
        <p className="text-xs text-muted">Hanya Owner yang bisa memutuskan.</p>
      ) : null}
    </article>
  );
}
