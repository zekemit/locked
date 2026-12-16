/** Bundled presets (D10). The hub can only propose an id; nothing applies until the user confirms in the extension. */
export interface Preset {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly mode: 'always' | 'schedule';
  /** Canonical patterns (already normalized). */
  readonly patterns: readonly string[];
  readonly coolingOffSec: number;
  readonly maxOverrideDurationMin: number;
}

export const PRESETS: readonly Preset[] = [
  {
    id: 'deep-work',
    name: 'Deep Work',
    description: 'Blocks social feeds, video and chat sites during your working hours so the next task stays in front of you.',
    mode: 'schedule',
    patterns: ['reddit.com', 'x.com', 'twitter.com', 'facebook.com', 'instagram.com', 'tiktok.com', 'youtube.com', 'twitch.tv', 'netflix.com', 'discord.com'],
    coolingOffSec: 15,
    maxOverrideDurationMin: 15,
  },
  {
    id: 'social-detox',
    name: 'Social Detox',
    description: 'Blocks the major social networks at all times. Overrides need a written reason and a short wait.',
    mode: 'always',
    patterns: ['facebook.com', 'instagram.com', 'x.com', 'twitter.com', 'tiktok.com', 'snapchat.com', 'reddit.com', 'pinterest.com', 'tumblr.com', 'threads.net'],
    coolingOffSec: 20,
    maxOverrideDurationMin: 15,
  },
  {
    id: 'news-fast',
    name: 'News Fast',
    description: 'Blocks general news sites and aggregators so headlines stop interrupting the day.',
    mode: 'always',
    patterns: ['news.google.com', 'news.ycombinator.com', 'cnn.com', 'bbc.com', 'nytimes.com', 'theguardian.com', 'foxnews.com', 'washingtonpost.com', 'reuters.com', 'apnews.com'],
    coolingOffSec: 15,
    maxOverrideDurationMin: 15,
  },
];

export function getPreset(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id);
}
