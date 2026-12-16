import { ContentBrief } from '@intelligo/shared';
import { hashApprovalToken } from '@intelligo/shared/approval';
import type { Metadata } from 'next';
import Image from 'next/image';
import { z } from 'zod';
import { BrandLogo } from '@/components/brand/BrandLogo';
import { readServerEnv } from '@/lib/server-env';
import { getAdminSupabase } from '@/lib/supabase/admin';
import { ConfirmForm } from './ConfirmForm';

function BriefView({ brief }: { brief: unknown }) {
  const parsed = ContentBrief.safeParse(brief);
  if (!parsed.success) return <p className="text-sm text-muted">Brief belum lengkap.</p>;
  return (
    <div className="grid gap-1 text-sm" data-testid="brief">
      <p>
        <span className="font-semibold">Hook:</span> {parsed.data.hooks.join(' / ')}
      </p>
      <p>
        <span className="font-semibold">Angle:</span> {parsed.data.angle}
      </p>
      <ol className="list-decimal pl-5">
        {parsed.data.slides.map((s, i) => (
          <li key={i}>{s.heading}</li>
        ))}
      </ol>
      <p>
        <span className="font-semibold">CTA:</span> {parsed.data.cta}
      </p>
    </div>
  );
}

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { robots: { index: false, follow: false } };

const Row = z.object({
  decided_at: z.string().nullable(),
  closed_at: z.string().nullable(),
  expires_at: z.string().nullable(),
  stage: z.enum(['brief', 'final']),
  content_items: z.object({
    title: z.string(),
    status: z.string(),
    caption: z.string().nullable(),
    asset_urls: z.array(z.string()),
    brief: z.unknown(),
  }),
});

async function loadApproval(
  token: string,
): Promise<{ row: z.infer<typeof Row> | null; open: boolean }> {
  const secret = readServerEnv().APPROVAL_LINK_SECRET;
  if (!secret || token.length < 20 || token.length > 100) return { row: null, open: false };
  const { data } = await getAdminSupabase()
    .from('approvals')
    .select(
      'decided_at, closed_at, expires_at, stage, content_items(title, status, caption, asset_urls, brief)',
    )
    .in('channel', ['email', 'whatsapp'])
    .eq('token_hash', hashApprovalToken(token, secret))
    .maybeSingle();
  const parsed = Row.safeParse(data);
  if (!parsed.success) return { row: null, open: false };
  const row = parsed.data;
  const open =
    !row.decided_at &&
    !row.closed_at &&
    (!row.expires_at || new Date(row.expires_at).getTime() > Date.now()) &&
    row.content_items.status ===
      (row.stage === 'brief' ? 'awaiting_brief_approval' : 'awaiting_approval');
  return { row, open };
}

/**
 * Email or WhatsApp approval link. Opening it only shows the preview; the decision is saved after an
 * explicit POST on this page, never on GET (spec section 7).
 */
export default async function ApprovalLinkPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ d?: string }>;
}) {
  const { token } = await params;
  const { d } = await searchParams;
  const { row, open } = await loadApproval(token);
  return (
    <main className="mx-auto grid max-w-lg gap-4 px-4 py-8">
      <BrandLogo />
      {!row || !open ? (
        <p className="text-sm text-muted" data-testid="approval-link-invalid">
          Tautan approval ini sudah dipakai, kedaluwarsa, atau kontennya sudah diputuskan.
        </p>
      ) : (
        <section className="grid gap-3 rounded-2xl border border-line bg-surface p-4">
          <h1 className="font-display text-lg font-bold">{row.content_items.title}</h1>
          <ol className="flex snap-x gap-2 overflow-x-auto pb-1">
            {row.content_items.asset_urls.map((url, i) => (
              <li key={url} className="w-40 shrink-0 snap-start">
                <Image
                  src={url}
                  alt={`Slide ${i + 1}`}
                  width={1080}
                  height={1350}
                  unoptimized
                  className="aspect-[4/5] w-full rounded-lg border border-line object-cover"
                />
              </li>
            ))}
          </ol>
          {row.stage === 'brief' ? (
            <BriefView brief={row.content_items.brief} />
          ) : (
            <p className="text-sm whitespace-pre-wrap">{row.content_items.caption}</p>
          )}
          <ConfirmForm token={token} suggested={d === 'reject' ? 'reject' : 'approve'} />
        </section>
      )}
    </main>
  );
}
