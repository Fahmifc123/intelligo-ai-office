import type { StageHandler } from '../runner';

/**
 * Approval Desk: opens one approval per channel and waits for Fahmi. Never approves anything
 * itself. Telegram and email channels are added by the notifier (approval/notify.ts).
 */
export function gatekeeperHandler(
  openChannels: (orgId: string, contentId: string) => Promise<string[]>,
): StageHandler {
  return {
    role: 'gatekeeper',
    from: 'qa_passed',
    async process(item, ctx) {
      const channels = await openChannels(ctx.orgId, item.id);
      await ctx.progress(`Menunggu keputusan Fahmi (${channels.join(', ')})`);
      return {
        to: 'awaiting_approval',
        summary: `Menunggu approval: ${item.title}`,
      };
    },
  };
}
