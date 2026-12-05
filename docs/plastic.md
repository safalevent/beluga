# Plastic SCM (Unity Version Control) projects

A project can be shared on Plastic SCM instead of GitHub. Beluga does not need a GitHub account or a git remote for it.

## How it works

Beluga keeps a local git repository for the project. Plastic is where the work is shared.

- Git stays on this computer. Beluga uses it for worktrees, merges, diffs and history, as for any project.
- Plastic is where the work is shared. It takes the place of the GitHub remote.
- The git ref `refs/beluga/plastic` marks the last commit on main that Plastic has.

Beluga finds a Plastic workspace by its `.plastic` folder (`isPlasticWorkspace`, `src/workspaces/plastic.ts`). It uses the `cm` command from the Plastic client, with the login the client already has. Beluga never asks for a password.

A project counts as "on Plastic" when its main folder has a `.plastic` folder and git has no remote for main (`onPlastic`, `src/core/branch-state.ts`). A project with both a GitHub remote and Plastic keeps the GitHub flows.

## Adding a Plastic project

1. Add the folder in the Add projects sheet (`projects.add`). No other step is needed.
2. Beluga makes the project's git repository in its own folder, beside the project's worktrees (`setUpSideGit`, `src/workspaces/side-git.ts`). It commits the workspace once.
3. The row says `Added` and how tasks will work, for example `Each task works in an instant copy. It takes seconds and almost no space. Nothing is added to your Plastic workspace.`

Beluga writes nothing into the workspace: no `.git`, no `.gitignore`, no line in `ignore.conf`. So Plastic sees no new files, and nothing waits to be checked in.

### Git outside the project folder

**Decision:** git for a Plastic workspace is kept outside it, in Beluga's folder. Every flow stays on git; only the git folder moves.

- **Where:** `<Beluga's worktrees folder>/../git/<project id>`, on the same drive as the project's worktrees, so instant copies still work. The list of such projects is `gitDirs` in `projects.json`.
- **How git finds it:** every git run in the project folder, or below it, gets `GIT_DIR` and `GIT_WORK_TREE` (`gitEnv`, `src/workspaces/git.ts`). A test fails when code starts `git` without it (`tests/git-spawn-env.test.ts`).
- **Worktrees:** ordinary git worktrees. Their `.git` file points to the git folder, so an agent runs plain `git` there.
- **What git leaves out:** `.plastic/`, `.beluga/` and the rules in Plastic's `ignore.conf` (such as `Library` and `Temp`), in the git folder's `info/exclude`. A rule that starts with `^` is a Plastic regular expression, and git skips it.
- **Main folder:** there is no git there. A chat in the main folder uses `cm`. The "Let your agent handle it" run gets the git folder's path in its task, and may name only that one (`--git-dir`, `--work-tree`).
- **Turns in the main folder** is not available: a turn commits in the main folder. Project Settings says so, and tasks get worktrees.

**Why not less git:** stock git cannot skip the files of a first commit. A commit whose files are only hashed fails at the next commit. Leaving the art out of git would lose an agent's change to an asset at merge. A Plastic workspace per task would download the project for each task, and make branches the team sees.

**Cost:** git keeps one copy of the workspace in Beluga's folder. A 4 GB workspace takes about 50 s once. Each task then costs what its worktree mode costs:

| Disk | Default for each task |
|---|---|
| Can clone (Windows Dev Drive, APFS, btrfs, XFS) | An instant copy: seconds, and almost no space |
| Cannot clone (NTFS, another drive) | Code only when the project is heavy, else a full copy. Project Settings offers a Dev Drive on Windows 11. |

### Changing it later

Project Settings › General › Git (`projects.setGitPlace`):

- **Outside the project:** Beluga moves `<project>/.git` to its own folder and points the worktrees there (`git worktree repair`).
- **In the project folder:** the reverse. Beluga also adds `.plastic/` to `.gitignore` and `.git` and `.beluga` to `ignore.conf`, as the old Set Up Git did.

Beluga refuses the move while a merge or rebase is stopped halfway, and moves git out only when tasks do not take turns in the main folder.

### Projects set up with git in the folder

A Plastic project set up earlier (Set Up Git made `<project>/.git`) keeps working as it is. Nothing moves by itself. To take git out of the workspace, pick Git › Outside the project. The lines that Set Up Git added to `.gitignore` and `ignore.conf` stay.

## Every GitHub flow and its Plastic equivalent

| GitHub flow | API (daemon) | Plastic project |
|---|---|---|
| Fetch, background fetch | `git.fetch`, `git.fetchIfStale` | **Check**: `cm status` reads the workspace's changeset and whether Plastic has newer ones. It runs on the same timer as fetches. |
| Update main | `git.updateMain` | **Update from Plastic**: `cm update`, then what came in becomes one commit on main. Only from a clean main folder with nothing waiting to check in. |
| Push main | `git.pushMain`, branch step `push_main` (Mac, phone, MCP `git_push_main`) | **Check In main to Plastic**: `cm checkin` of only the files that main's commits changed, with their subjects as the comment. Your other edits in the main folder stay out. |
| Let your agent handle it (diverged, conflicts) | `git.askClaude` | A run in the main folder that may use `cm status/update/checkin/merge/diff/log/find`, commit on main and edit files with conflict markers. It never runs `cm undo` or deletes. |
| Create PR, Create Draft PR, Create PR with your agent | `workbench.quickPr`, `workbench.createPr` | **Request Plastic Review** (`git.plasticReview`, branch step `plastic_review`): see [Code reviews](#code-reviews). Or **Merge into main…** (`workspaces.merge`) or **Straight to main** (`workspaces.land`), then Check In. |
| Merge PR, Merge When Ready, Squash and Merge | `workbench.mergePr` | Merge into main on this computer, then Check In. |
| Task goes Done when its PR merges | `sweepShipped` | The task goes Done when its worktree merges into main (as for any project without GitHub). |
| Draft PR when a task moves to In Review | `reviewPrFor` | Skipped: no PR to ask for. |
| Push to an open PR | `workbench.pushPr` | **Update Plastic Review**: the same step checks in the new commits to the review's branch. |
| PR review state (approved, changes requested) | `workbench.prConversation` | The review's status from `cm find review`, read on the Check timer: In review, Reviewed, Rework required. Comments stay in the Plastic client. |
| PR checks, re-run checks | `workbench.rerunChecks` | No equivalent (Plastic has no checks). |
| Issues page | `issues.*` | No equivalent. The page says the project has no GitHub repository; tasks live on the board. |
| Pull Requests page | `issues.pulls`, `issues.openPull` | No equivalent. The page says the project has no GitHub repository. |
| Actions (CI) page | `ci.*` | No equivalent. The page says the project has no GitHub repository. |
| Sentinel GitHub trigger | `sentinel` trigger `github` | The `plastic` trigger: a new changeset on the project's Plastic branch starts the sentinel (see [sentinel.md](sentinel.md)). |
| Sync fork, Create PR on the original | `git.syncFork` | No equivalent (Plastic has no forks). Hidden. |
| GitHub row on the project home, Open on GitHub | `git.github`, `git.githubRepo` | Hidden. |
| Clone tab: your GitHub repositories | `projects.myRepos` | No equivalent. Make the Plastic workspace with the Plastic client, then add its folder. |
| Usage tab: PR counts | `stats.get` | Counts stay empty without GitHub (as today). |
| Plan PR | plans (`src/core/plans/plan-git.ts`) | A plan offers Merge into Main in place of Open PR; gh is never asked about it. |

## Worktrees and Dev Drive

- A task's worktree is a git worktree, as for any project. Its branch is one Plastic level (`beluga-<name>`, or the task key alone), so a Plastic review branch can take the same name.
- On a Windows Dev Drive, instant copies of a Plastic project leave the `.plastic` folder behind. The copy never acts as a second Plastic workspace, and its work lands in main through git.
- A task goes Done when its worktree merges into main. Check In then shares main on Plastic.
- `tests/plastic-only-project.test.ts` walks a Plastic-only project from Add, with git outside its folder, to a merged task on the phone, and checks that `gh` never runs.

## What the screens show

- **Project home**: Check In main to Plastic (when main has commits Plastic lacks), Update from Plastic, Check, and a status line such as `Plastic /main cs:57 · checked 2 min ago`.
- **A worktree's branch control**: Merge into main… and Request Plastic Review. With a review: its state (In review, Reviewed, Rework required, or `N commits not in review` with Update Plastic Review first). Then Check In main to Plastic after it merges or lands.
- **Phone**: the same branch control. The `push_main` step checks in to Plastic, and the `plastic_review` step requests or updates the review. The phone has no project home buttons, as for git.

## Code reviews

A worktree on a Plastic project can ask for a Plastic code review, the way a GitHub project opens a pull request (`requestPlasticReview`, `src/workspaces/plastic.ts`).

The main folder's workspace stays on main. So Beluga keeps a second Plastic workspace per project, only for reviews, in `~/.beluga/plastic-reviews/<project>-<id>`. It is a partial (Gluon) workspace: it holds only the files the current review changes, so its size does not grow with the project. Request Plastic Review does this:

1. Make the review workspace with `cm workspace create`, the first time. It downloads nothing.
2. Undo what a failed try left: `cm partial undo`, then delete the files Plastic never had (the `PR` lines of `cm status --private --machinereadable`). Undo keeps those, and the patch would stop on them.
3. Make the child branch `/main/<worktree branch>` with `cm branch create`.
4. Switch to it and load only the changed files: `cm partial switch br:<branch> --configure -/ +/<file> … --ignorefailed`. `-/` unloads the files an earlier review loaded. New files are not on Plastic yet, so `--ignorefailed` skips them. Long lists go on in more `cm partial configure` calls, 200 paths each.
5. Check out the loaded files (`cm partial checkout … --ignorefailed`). Plastic finds a change by size and time, so a same-size edit made just after the download looks unchanged without it.
6. Apply the worktree's commits (since main) to the review workspace as a patch (`git apply`). The worktree and its git index do not change.
7. Check them in with `cm partial checkin - --all --private --dependencies`, then open the review with `cm codereview br:<branch> <title>`. `--dependencies` brings a new file's new folder along.

The new branch starts at Plastic's newest changeset on /main, which may be newer than the worktree's base. The patch changes only the lines that the worktree changed, so a teammate's newer edits stay in the review. When a teammate changed the same lines, the patch does not apply, nothing is checked in, and Beluga says to update main from Plastic and bring it into the worktree first. Update Plastic Review applies only the commits since the last check-in.

The worktree keeps the review's number, branch and the last commit checked in (`plasticReview` on the worktree's record). Commits after that commit show as `N commits not in review`, and Update Plastic Review checks them in. The review's status comes from `cm find review` each time Beluga checks Plastic.

> [!NOTE]
> The review is where people look at the work. Merging still happens on this computer: Merge into main…, then Check In main to Plastic. Beluga does not merge the review's branch in Plastic.

## Limits

- The first time Beluga sees a Plastic project, it takes main as matching Plastic. Commits made in git before that are checked in by hand once.
- A renamed file is checked in as a delete and an add, so Plastic does not keep the move.
- `cm status` output differs between Plastic versions. Beluga reads only the branch, the changeset and "head" from it. It counts main as matching Plastic by itself only when the workspace is at head and `cm status --short` lists nothing.
- Check In and Update from Plastic work only while the main folder's workspace is on the project's Plastic branch: the first branch Beluga saw it on, kept in git config `beluga.plasticBranch`. To move the project to another branch, switch the workspace in Plastic and change that value.
- The partial review workspace was checked once on Unity Cloud with `cm` 11.0.16.10371. Not checked: how `-/` treats a review workspace that an older Beluga made as a full workspace. If it keeps the old files, delete that folder in `~/.beluga/plastic-reviews/` and Beluga makes a new one.
- `cm` 11 answers `cm find review --format={status}` with `Status Under review`. Beluga drops the `Status ` part.
- Only committed work goes to a review. Uncommitted changes stay in the worktree.
- After Continue After Merge, the worktree keeps its old review. A new one is not opened by itself.
