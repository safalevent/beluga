# Plastic SCM (Unity Version Control) projects

A project can be shared on Plastic SCM instead of GitHub. Beluga does not need a GitHub account or a git remote for it.

## How it works

The project's main folder is a Plastic workspace and a local git repository at the same time.

- Git stays on this computer. Beluga uses it for worktrees, merges, diffs and history, as for any project.
- Plastic is where the work is shared. It takes the place of the GitHub remote.
- The git ref `refs/beluga/plastic` marks the last commit on main that Plastic has.

Beluga finds a Plastic workspace by its `.plastic` folder (`isPlasticWorkspace`, `src/workspaces/plastic.ts`). It uses the `cm` command from the Plastic client, with the login the client already has. Beluga never asks for a password.

A project counts as "on Plastic" when its main folder has a `.plastic` folder and git has no remote for main (`onPlastic`, `src/core/main-sync.ts`). A project with both a GitHub remote and Plastic keeps the GitHub flows.

## Adding a Plastic project

1. Add the folder in the Add projects sheet.
2. Beluga says the folder is on Plastic and offers Set Up Git (`projects.initGit`).
3. Beluga runs `git init`, adds `.plastic/` to `.gitignore` and `.git` and `.beluga` to Plastic's `ignore.conf`, and makes a first commit.

> [!NOTE]
> Plastic gets no new files from this step. The first commit is what Plastic already has, so nothing waits to be checked in.

## Every GitHub flow and its Plastic equivalent

| GitHub flow | API (daemon) | Plastic project |
|---|---|---|
| Fetch, background fetch | `git.fetch`, `git.fetchIfStale` | **Check**: `cm status` reads the workspace's changeset and whether Plastic has newer ones. It runs on the same timer as fetches. |
| Update main | `git.updateMain` | **Update from Plastic**: `cm update`, then what came in becomes one commit on main. Only from a clean main folder with nothing waiting to check in. |
| Push main | `git.pushMain`, branch step `push_main` (Mac, phone, MCP `git_push_main`) | **Check In main to Plastic**: `cm checkin` of only the files that main's commits changed, with their subjects as the comment. Your other edits in the main folder stay out. |
| Let your agent handle it (diverged, conflicts) | `git.askClaude` | A run in the main folder that may use `cm status/update/checkin/merge/diff/log/find`, commit on main and edit files with conflict markers. It never runs `cm undo` or deletes. |
| Create PR, Create Draft PR, Create PR with your agent | `workbench.quickPr`, `workbench.createPr` | **Merge into main…** (`workspaces.merge`) or **Straight to main** (`workspaces.land`), then Check In. Create PR is not offered. |
| Merge PR, Merge When Ready, Squash and Merge | `workbench.mergePr` | Merge into main on this computer, then Check In. |
| Task goes Done when its PR merges | `sweepShipped` | The task goes Done when its worktree merges into main (as for any project without GitHub). |
| Draft PR when a task moves to In Review | `reviewPrFor` | Skipped: no PR to ask for. |
| PR checks, conversation, review comments, re-run checks | `workbench.prConversation`, `workbench.rerunChecks` | No equivalent yet. Plastic code reviews are a separate task. |
| Issues page | `issues.*` | No equivalent. The page says the project has no GitHub repository; tasks live on the board. |
| Pull Requests page | `issues.pulls`, `issues.openPull` | No equivalent. The page says the project has no GitHub repository. |
| Actions (CI) page | `ci.*` | No equivalent. The page says the project has no GitHub repository. |
| Sentinel GitHub trigger | `sentinel` trigger `github` | No equivalent yet. A "new changeset on Plastic" trigger is a separate task. Schedule and webhook triggers work. |
| Sync fork, Create PR on the original | `git.syncFork` | No equivalent (Plastic has no forks). Hidden. |
| GitHub row on the project home, Open on GitHub | `git.github`, `git.githubRepo` | Hidden. |
| Clone tab: your GitHub repositories | `projects.myRepos` | No equivalent. Make the Plastic workspace with the Plastic client, then add its folder. |
| Usage tab: PR counts | `stats.get` | Counts stay empty without GitHub (as today). |
| Plan PR | plans (`src/core/plans/plan-git.ts`) | Not checked yet: a separate task looks at plans without GitHub. |

## What the screens show

- **Project home**: Check In main to Plastic (when main has commits Plastic lacks), Update from Plastic, Check, and a status line such as `Plastic /main cs:57 · checked 2 min ago`.
- **A worktree's branch control**: Merge into main…, then Check In main to Plastic after it merges or lands.
- **Phone**: the same `push_main` branch step checks in to Plastic. The phone has no project home buttons, as for git.

## Limits

- The first time Beluga sees a Plastic project, it takes main as matching Plastic. Commits made in git before that are checked in by hand once.
- A renamed file is checked in as a delete and an add, so Plastic does not keep the move.
- `cm status` output differs between Plastic versions. Beluga reads only the branch, the changeset and "head" from it.
