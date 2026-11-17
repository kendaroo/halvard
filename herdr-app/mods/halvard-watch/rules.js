// Halvard's rules for a team and a task file, as the watchtower reads them. This module
// imports nothing from Herdr, so tests check it against the engine's own rules:
// core/config/team.ts for the team and core/workflow/tasks.ts for task metadata.

import { HARNESSES, teamError, taskMetadataError } from './contracts.js';
export { HARNESSES } from './contracts.js';
export function validTeam(team) {
  if (teamError(team)) return null;
  return { lead: team.lead, dev: team.dev, reviewer: team.reviewer, investigator: team.investigator ?? null };
}

const METADATA = /^<!-- halvard (.+) -->$/m;

// The first paragraph under a "## <heading>" line, or null.
function section(text, heading) {
  const start = text.indexOf(`\n## ${heading}\n`);
  if (start < 0) return null;
  const body = text.slice(start + heading.length + 5).split(/\n## /)[0].trim();
  return body.split(/\n\s*\n/)[0].replace(/\s+/g, " ").trim() || null;
}

// { title, status, next } when the file is a Halvard task on this branch, else null. Only
// metadata Halvard accepts names a branch, so the card never shows a task Halvard ignores.
export function parseTask(source, branch, name) {
  if (typeof source !== "string" || !branch) return null;
  const match = source.match(METADATA);
  if (!match) return null;
  let metadata;
  try {
    metadata = JSON.parse(match[1]);
  } catch {
    return null;
  }
  if (taskMetadataError(metadata) || metadata.branch !== branch) return null;
  // Sections are found by their \n## lines, so Windows line ends are read as \n.
  const text = source.replace(/\r\n/g, "\n");
  return {
    title: text.match(/^# (.+)$/m)?.[1] ?? (metadata.title || name),
    status: text.match(/^\*\*Status:\*\* (.+?)\.?$/m)?.[1] ?? null,
    next: section(text, "Next step"),
  };
}
