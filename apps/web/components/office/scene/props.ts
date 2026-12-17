import type { AgentActivity } from '@intelligo/shared';

/** What a character holds or does while not walking. */
export type Prop =
  'laptop' | 'coffee' | 'game' | 'music' | 'stretch' | 'snack' | 'phone' | 'notes' | 'none';

const IDLE_PROPS: readonly Prop[] = ['coffee', 'game', 'music', 'phone', 'snack', 'stretch'];

function hash(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/**
 * Picks the prop from the activity and, for relaxed activities, from keywords in the status
 * text ("Ngopi dulu" -> coffee). Unknown texts get a stable per-agent choice.
 */
export function pickProp(activity: AgentActivity, statusText: string, agentId: string): Prop {
  if (activity === 'working') return 'laptop';
  if (activity === 'meeting') return 'notes';
  if (activity === 'reviewing' || activity === 'walking_to_review' || activity === 'offline') {
    return 'none';
  }
  const text = statusText.toLowerCase();
  if (/kopi|ngopi|teh|minum|air/.test(text)) return 'coffee';
  if (/game|main/.test(text)) return 'game';
  if (/musik|lagu|dengerin/.test(text)) return 'music';
  if (/stretch|peregangan|olahraga/.test(text)) return 'stretch';
  if (/ngemil|camilan|snack|makan/.test(text)) return 'snack';
  if (/hp|ponsel|scroll|chat|ngobrol/.test(text)) return 'phone';
  if (activity === 'break') return 'coffee';
  return IDLE_PROPS[hash(agentId) % IDLE_PROPS.length] ?? 'coffee';
}
