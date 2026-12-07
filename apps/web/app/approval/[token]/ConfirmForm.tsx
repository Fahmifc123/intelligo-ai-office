'use client';

import { useActionState } from 'react';
import { confirmEmailDecision, type ConfirmState } from './actions';

export function ConfirmForm({
  token,
  suggested,
}: {
  token: string;
  suggested: 'approve' | 'reject';
}) {
  const [state, action, pending] = useActionState<ConfirmState, FormData>(confirmEmailDecision, {
    status: 'idle',
  });
  if (state.status === 'done') {
    return (
      <p role="status" className="rounded-xl bg-surface-2 p-3 text-sm font-semibold">
        {state.decision === 'approve'
          ? 'Disetujui. Konten akan diproses Publisher.'
          : 'Ditolak. Konten tidak akan tayang.'}
      </p>
    );
  }
  if (state.status === 'invalid') {
    return (
      <p role="alert" className="text-sm text-accent">
        Tautan sudah dipakai, kedaluwarsa, atau konten sudah diputuskan lewat kanal lain.
      </p>
    );
  }
  return (
    <form action={action} className="flex flex-wrap gap-2">
      <input type="hidden" name="token" value={token} />
      <button
        type="submit"
        name="decision"
        value="approve"
        disabled={pending}
        className={`rounded-full px-5 py-2 text-sm font-semibold ${suggested === 'approve' ? 'bg-accent text-accent-ink' : 'border border-line'}`}
      >
        Ya, approve
      </button>
      <button
        type="submit"
        name="decision"
        value="reject"
        disabled={pending}
        className={`rounded-full px-5 py-2 text-sm font-semibold ${suggested === 'reject' ? 'bg-accent text-accent-ink' : 'border border-line'}`}
      >
        Tolak
      </button>
    </form>
  );
}
