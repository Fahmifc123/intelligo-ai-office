import type { AgentActivity, AgentId } from './schemas';

/** Rapat tim lasts 25 seconds (SPEC section 12.3, Tombol global). */
export const MEETING_DURATION_MS = 25_000;

/** Short Indonesian labels for each activity, used in chips, team list, and bubbles. */
export const ACTIVITY_LABELS: Record<AgentActivity, string> = {
  working: 'Bekerja',
  idle: 'Santai',
  break: 'Istirahat',
  meeting: 'Rapat',
  walking_to_review: 'Menuju review',
  reviewing: 'Mereview',
  offline: 'Offline',
};

export type SpotTarget =
  | { kind: 'desk' }
  | { kind: 'beside_desk'; agentId: AgentId }
  | { kind: 'group'; group: 'pantry' | 'meeting' | 'lounge' | 'wander' };

const GROUPS = new Set(['pantry', 'meeting', 'lounge', 'wander']);

/**
 * Parses agent_states.target_spot. Unknown or empty values fall back to a target derived
 * from the activity, so the office never renders an agent without a destination.
 */
export function resolveSpotTarget(activity: AgentActivity, targetSpot: string | null): SpotTarget {
  if (targetSpot?.startsWith('desk:')) {
    const agentId = targetSpot.slice('desk:'.length);
    if (agentId.length > 0) return { kind: 'beside_desk', agentId };
  }
  if (targetSpot === 'desk') return { kind: 'desk' };
  if (targetSpot && GROUPS.has(targetSpot)) {
    return { kind: 'group', group: targetSpot as 'pantry' | 'meeting' | 'lounge' | 'wander' };
  }
  switch (activity) {
    case 'break':
      return { kind: 'group', group: 'pantry' };
    case 'meeting':
      return { kind: 'group', group: 'meeting' };
    case 'idle':
      return { kind: 'group', group: 'lounge' };
    default:
      return { kind: 'desk' };
  }
}

/** Ambient status lines used by idle-tick and office modes. */
export const AMBIENT_LINES = {
  break: ['Ngopi dulu', 'Isi ulang air minum', 'Ngemil sebentar', 'Main game sebentar'],
  wander: ['Jalan-jalan bentar', 'Dengerin musik', 'Stretching', 'Main game sebentar', 'Scroll HP'],
  lunch: ['Makan siang', 'Ngopi dulu', 'Ngobrol santai'],
  meeting: ['Rapat mingguan'],
  /** Free agents at their desk: real work only shows when a task or content stage runs. */
  desk: ['Menunggu tugas', 'Main game sebentar', 'Dengerin musik', 'Scroll HP', 'Ngopi di meja'],
  backToDesk: 'Balik ke meja',
} as const;

/** Walking speed used by the office renderer (tiles per second). */
export const WALK_TILES_PER_SECOND = 2.3;

/**
 * Rough time for a character to walk between two points, used by the worker to let the
 * manager arrive before the review starts. Paths are longer than straight lines (aisles,
 * doors), hence the 1.4 factor.
 */
export function estimateWalkMs(
  from: readonly [number, number],
  to: readonly [number, number],
): number {
  const distance = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const ms = (distance * 1.4 * 1000) / WALK_TILES_PER_SECOND + 400;
  return Math.round(Math.min(9_000, Math.max(1_200, ms)));
}

/**
 * Default visual style for generated carousels, based on the Intelligo.id logo. The Owner can
 * replace it in /settings (settings.brand_guide).
 */
export const DEFAULT_BRAND_GUIDE = [
  'Brand Intelligo.id: lembaga pelatihan Data Science & AI di Bandung.',
  'Warna utama navy #023047 dan oranye #FF5400, ditambah putih; latar gradasi navy gelap dengan cahaya oranye di pojok bawah, atau krem terang untuk seri "Catatan Mentor".',
  'Judul sans-serif sangat tebal, frasa kunci dalam pill oranye berteks putih; aksen tiga garis pendek oranye di dekat judul.',
  'Visual: foto realistis sinematik (anak muda dengan laptop dan dashboard data, lampu hangat) atau mockup laptop; daftar dalam kartu membulat dengan ikon atau badge angka oranye.',
  'Slide terakhir selalu CTA: bar oranye penuh berisi link intelligo.id atau WhatsApp.',
  'Teks tebal sans-serif, judul besar, maksimal dua baris; tidak ada teks lain selain yang diminta.',
  'Konsisten antar slide: layout, warna, dan tipografi sama; slide pertama paling mencolok.',
].join('\n');
