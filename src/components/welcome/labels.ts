const LABELS: Record<string, string> = { GITHUB: "GitHub", SLACK: "Slack", GMAIL: "Gmail", READAI: "Read.ai", HUBSPOT: "HubSpot", LINEAR: "Linear", JIRA: "Jira", GCAL: "Google Calendar", MANUAL: "Posts" };

export function providerLabel(provider: string) {
  return LABELS[provider] ?? provider.charAt(0) + provider.slice(1).toLowerCase();
}
