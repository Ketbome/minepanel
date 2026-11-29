// One rule for every Discord webhook the panel accepts, so the instance-wide
// webhook and the per-server integrations cannot drift apart. Discord also hands
// out `ptb.`/`canary.` hosts, versioned API paths and `?thread_id=` URLs.
export const DISCORD_WEBHOOK_URL_PATTERN = /^https:\/\/(?:ptb\.|canary\.)?(?:discord|discordapp)\.com\/api(?:\/v\d+)?\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]+(?:\?[A-Za-z0-9_=&%.-]+)?$/;

export const DISCORD_WEBHOOK_INVALID_MESSAGE = 'url must be a Discord webhook URL';

export function isDiscordWebhookUrl(value: string): boolean {
  return DISCORD_WEBHOOK_URL_PATTERN.test(value.trim());
}
