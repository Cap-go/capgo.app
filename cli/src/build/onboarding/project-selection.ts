import type { CapacitorProjectCandidate } from './project-discovery.js'

export function projectCandidateLabel(candidate: CapacitorProjectCandidate): string {
  if (candidate.appId)
    return `${candidate.relativeDir} — appId: ${candidate.appId}`
  return candidate.packageName
    ? `${candidate.packageName} — ${candidate.relativeDir}`
    : candidate.relativeDir
}
