export function isMatchingVersionHeading(
  headingText: string,
  cleanVersion: string,
): boolean

export function extractChangelogSection(
  markdown: string,
  tagName: string,
): string | null

export function stripGitTagSignature(rawMessage: string): string

export function readAnnotatedTagNotes(tagName: string): string | null

export function resolveReleaseNotes(options?: {
  tagName?: string
  changelogPath?: string
}): {
  source: 'changelog' | 'git-tag' | 'none'
  notes: string
}
