'use client';

import type { MemberRole } from '@intelligo/shared';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { ChatPanel } from '@/components/panel/ChatPanel';
import { AgentContentActivity } from '@/components/panel/AgentContentActivity';
import { OpsPanel, type PanelTab } from '@/components/panel/OpsPanel';
import { Avatar } from '@/components/ui/Avatar';
import { useDemoFeed } from '@/lib/office/demo-feed';
import { useOfficeRealtime, type RealtimeStatus } from '@/lib/office/realtime';
import { loadOfficeSnapshot } from '@/lib/office/snapshot';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { OfficeStore, useOfficeSnapshot } from '@/lib/office/store';
import type { AgentSummary, OfficeSnapshot } from '@/lib/office/types';
import { Header } from './Header';
import { OfficeCanvas } from './OfficeCanvas';

interface Props {
  initial: OfficeSnapshot;
  viewer: { email: string; role: MemberRole };
}

/** The live office: Supabase Realtime feeds the store. */
export function OfficeApp({ initial, viewer }: Props) {
  const store = useMemo(() => new OfficeStore(initial), [initial]);
  const realtime = useOfficeRealtime(store);
  return (
    <OfficeView
      store={store}
      realtime={realtime}
      viewer={viewer}
      onRefresh={async () => {
        const snapshot = await loadOfficeSnapshot(getBrowserSupabase());
        if (snapshot.agents.length > 0) store.replace(snapshot);
      }}
      renderChat={(agent, snapshot) => (
        <>
          <AgentContentActivity agent={agent} snapshot={snapshot} />
          <ChatPanel key={agent.id} agent={agent} role={viewer.role} />
        </>
      )}
    />
  );
}

const PREVIEW_VIEWER = { email: 'pratinjau', role: 'viewer' } as const;

/** Preview mode (no database): demo data, simulated office life, everything read-only. */
export function PreviewOfficeApp({ initial }: { initial: OfficeSnapshot }) {
  const store = useMemo(() => new OfficeStore(initial), [initial]);
  const realtime = useDemoFeed(store);
  return (
    <OfficeView
      store={store}
      realtime={realtime}
      viewer={PREVIEW_VIEWER}
      banner="Mode pratinjau: database belum terhubung. Data di bawah adalah contoh; kirim tugas, chat, dan approval aktif setelah Supabase disambungkan."
      renderChat={(agent, snapshot) => (
        <>
          <AgentContentActivity agent={agent} snapshot={snapshot} />
          <PreviewChat agent={agent} />
        </>
      )}
    />
  );
}

function PreviewChat({ agent }: { agent: AgentSummary }) {
  return (
    <div className="grid content-start gap-3 p-4 text-sm" data-testid="chat-panel">
      <div className="flex items-center gap-3">
        <Avatar name={agent.name} color={agent.appearance.shirt} />
        <div>
          <p className="font-semibold">{agent.name}</p>
          <p className="text-xs text-muted">{agent.role}</p>
        </div>
      </div>
      <p className="text-muted">{agent.focus}</p>
      <p className="rounded-xl bg-surface-2 px-3 py-2 text-muted">
        Chat dengan {agent.name} aktif setelah database dan API key terhubung.
      </p>
    </div>
  );
}

interface ViewProps {
  store: OfficeStore;
  realtime: RealtimeStatus;
  viewer: { email: string; role: MemberRole };
  banner?: string;
  /** Reloads the snapshot from the database; absent in preview mode. */
  onRefresh?: () => Promise<void>;
  renderChat: (agent: AgentSummary, snapshot: OfficeSnapshot) => ReactNode;
}

const PANEL_MIN = 320;
const PANEL_MAX = 900;
const PANEL_DEFAULT = 400;
const PANEL_KEY = 'office-panel-width';

/** Width of the right panel, dragged with the splitter and remembered per browser. */
function usePanelWidth(): [number, (w: number) => void, (e: ReactPointerEvent) => void] {
  const [width, setWidth] = useState(PANEL_DEFAULT);
  useEffect(() => {
    // Read after hydration (the server renders the default width).
    const frame = requestAnimationFrame(() => {
      try {
        const saved = Number(window.localStorage.getItem(PANEL_KEY));
        if (saved >= PANEL_MIN && saved <= PANEL_MAX) setWidth(saved);
      } catch {
        // Storage blocked: keep the default width.
      }
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const resize = useCallback((w: number) => {
    const next = Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, w, 0)));
    setWidth(next);
    try {
      window.localStorage.setItem(PANEL_KEY, String(next));
    } catch {
      // Storage blocked: the width still applies for this visit.
    }
  }, []);
  const start = useCallback(
    (event: ReactPointerEvent) => {
      event.preventDefault();
      const move = (e: PointerEvent) =>
        // The panel sits at the right edge (16px page gutter).
        resize(Math.min(window.innerWidth * 0.7, window.innerWidth - e.clientX - 16));
      const stop = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', stop);
        document.body.style.cursor = '';
      };
      document.body.style.cursor = 'col-resize';
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', stop);
    },
    [resize],
  );
  return [width, resize, start];
}

/** The manager answers team-wide progress questions ("chat semua"). */
const TEAM_CHAT_AGENT = 'manager';

function OfficeView({ store, realtime, viewer, banner, onRefresh, renderChat }: ViewProps) {
  const snapshot = useOfficeSnapshot(store);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [labelsVisible, setLabelsVisible] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<PanelTab>('team');
  const select = useCallback((id: string) => {
    // Clicking a character or a team row opens the chat with that agent.
    setSelectedId(id);
    setTab('chat');
  }, []);
  // Without a selection the chat goes to the manager, who reports on the whole team.
  const [panelWidth, resizePanel, startResize] = usePanelWidth();
  const selectedAgent =
    snapshot.agents.find((a) => a.id === selectedId) ??
    snapshot.agents.find((a) => a.id === TEAM_CHAT_AGENT);

  return (
    <div className="grid min-h-full grid-rows-[auto_1fr] gap-3 px-4 py-3 lg:h-full">
      <Header
        snapshot={snapshot}
        role={viewer.role}
        email={viewer.email}
        realtime={realtime}
        labelsVisible={labelsVisible}
        onToggleLabels={() => setLabelsVisible((v) => !v)}
        onError={setNotice}
      />
      {banner ? (
        <p
          data-testid="preview-banner"
          className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-muted"
        >
          {banner}
        </p>
      ) : null}
      {notice ? (
        <div
          role="alert"
          className="flex items-center justify-between rounded-xl bg-accent-soft px-3 py-2 text-sm text-accent"
        >
          {notice}
          <button type="button" className="font-semibold" onClick={() => setNotice(null)}>
            Tutup
          </button>
        </div>
      ) : null}
      <main
        className="grid min-h-0 gap-3 lg:grid-cols-[minmax(0,1fr)_8px_var(--panel-w)] lg:gap-1"
        style={{ '--panel-w': `${panelWidth}px` } as CSSProperties}
      >
        <section
          aria-label="Kantor"
          className="h-[65vw] min-h-[260px] overflow-hidden rounded-2xl border border-line bg-surface lg:h-auto"
        >
          <OfficeCanvas
            agents={snapshot.agents}
            states={snapshot.states}
            selectedId={selectedId}
            labelsVisible={labelsVisible}
            onSelect={select}
            approvalCount={
              Object.values(snapshot.contentItems).filter(
                (c) => c.status === 'awaiting_approval' || c.status === 'awaiting_brief_approval',
              ).length
            }
            onApprovalDesk={() => setTab('content')}
          />
        </section>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Geser untuk mengubah lebar panel"
          aria-valuenow={panelWidth}
          aria-valuemin={PANEL_MIN}
          aria-valuemax={PANEL_MAX}
          tabIndex={0}
          onPointerDown={startResize}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') resizePanel(panelWidth + 24);
            if (event.key === 'ArrowRight') resizePanel(panelWidth - 24);
          }}
          onDoubleClick={() => resizePanel(PANEL_DEFAULT)}
          className="hidden cursor-col-resize touch-none rounded-full bg-line/40 transition-colors hover:bg-accent focus:bg-accent focus:outline-none lg:block"
        />
        <aside
          aria-label="Panel operasional"
          className="flex min-h-[520px] flex-col overflow-hidden rounded-2xl border border-line bg-surface lg:min-h-0"
        >
          <OpsPanel
            snapshot={snapshot}
            role={viewer.role}
            selectedId={selectedId}
            tab={tab}
            onTab={setTab}
            onSelect={select}
            onError={setNotice}
            onRefresh={onRefresh}
            chat={selectedAgent ? renderChat(selectedAgent, snapshot) : undefined}
          />
        </aside>
      </main>
    </div>
  );
}
