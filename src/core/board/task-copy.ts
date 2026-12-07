import { taskLink } from '../../shared/task-link.js';
import { BRIEF_SECTIONS, type Issue, PRIORITY_INFO, PROVIDER_INFO, SECTION_INFO, STATUS_INFO, githubRef } from './model.js';

/**
 * A whole task as Markdown, for Copy › Task as Markdown: its title and key, what it is (status,
 * priority, labels, estimate, due date), where it lives (its link, the tracker, GitHub, the pull
 * request) and every section of its brief that has words. Browser-safe: the Mac app builds it.
 */

type Copied = Pick<Issue, 'key' | 'title' | 'status' | 'priority' | 'labels' | 'estimate' | 'due' | 'brief' | 'link' | 'github' | 'pr' | 'branch'>;

function facts(issue: Copied): string[] {
  return [
    `- **Key:** ${issue.key}`,
    `- **Status:** ${STATUS_INFO[issue.status].label}`,
    `- **Priority:** ${PRIORITY_INFO[issue.priority].label}`,
    ...(issue.labels.length ? [`- **Labels:** ${issue.labels.join(', ')}`] : []),
    ...(issue.estimate ? [`- **Estimate:** ${issue.estimate} ${issue.estimate === 1 ? 'point' : 'points'}`] : []),
    ...(issue.due ? [`- **Due:** ${issue.due}`] : []),
  ];
}

function links(issue: Copied): string[] {
  const own = taskLink(issue.key);
  return [
    ...(own ? [`- **Link:** ${own}`] : []),
    ...(issue.link ? [`- **${PROVIDER_INFO[issue.link.provider].label}:** [${issue.link.key}](${issue.link.url})`] : []),
    ...(issue.github ? [`- **GitHub issue:** [${githubRef(issue.github)}](${issue.github.url})`] : []),
    ...(issue.pr ? [`- **Pull request:** [#${issue.pr.number} ${issue.pr.title}](${issue.pr.url})`] : []),
    ...(issue.branch ? [`- **Branch:** \`${issue.branch}\``] : []),
  ];
}

export function taskAsMarkdown(issue: Copied): string {
  const sections = BRIEF_SECTIONS.flatMap((s) => {
    const text = issue.brief[s]?.trim();
    return text ? [`## ${SECTION_INFO[s].label}\n\n${text}`] : [];
  });
  return [`# ${issue.key}: ${issue.title}`, [...facts(issue), ...links(issue)].join('\n'), ...sections].join('\n\n') + '\n';
}
