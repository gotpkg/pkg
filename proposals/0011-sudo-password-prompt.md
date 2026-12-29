---
id: proposal.0011
title: Sudo Password Prompt for Package Changes
authors: [Mark Malstrom]
status: draft
pull-request: https://github.com/gotpkg/pkg/pull/52
issues: []
supersedes: []
---

# Sudo Password Prompt for Package Changes

## Summary

In a terminal, `pkg install`, `update`, `sync`, `remove` and `prune` let sudo ask for the person's password when a step needs root, with the live display paused for the question. Today those steps fail unless sudo needs no password. Piped and JSON runs still never wait.

## Motivation

On 2026-12-23 `pkg update` failed on tangerine, Mark's Ubuntu 26.04 machine, in a terminal with pkg 0.1.4 and mise 2026.12.16. mise updated itself, updated a plugin, upgraded one Flatpak, and then stopped:

```text
mise ERROR sudo requires a password but no TTY is available. Run manually:
  sudo env DEBIAN_FRONTEND=noninteractive apt-get update
error: sudo requires a password but no TTY is available. Run manually:
```

A person was at that terminal, and `sudo apt-get update` typed there would have asked for the password and continued. Under pkg nothing can ask.

- That machine's config declares 51 `apt:` packages. `pkg update` with no names always reaches apt, because mise refreshes apt's package lists through sudo before it looks for upgrades, so the command fails there on every run unless sudo already holds credentials for that terminal.
- `pkg install apt:<name>` and `pkg sync` fail the same way (observed, see below). A failed install takes its declaration back out of the config and then suggests `pkg search` and `pkg info`, which do not help.
- Mark's MacBook is in the same position for any step that needs root: `sudo -n true` fails there too, because sudo asks for Touch ID or a password. Beads `pkg-4kn` recorded this for casks whose installer needs root, from mise's source, before it was seen anywhere.
- pkg's own error line ends at "Run manually:" with the command cut off.

The workarounds are to run `sudo -v` in the same terminal first, which works (observed), to run the `mise` command by hand and lose pkg's receipt and rollback, or to give the account passwordless sudo, which changes the machine's security to suit a tool.

## Domain grounding

### Established context

Observations were made on 2026-12-23 in a disposable container that matches tangerine: the `ubuntu:26.04` image (Ubuntu 26.04.1 LTS), sudo-rs 0.2.13-0ubuntu1.3 as the default `sudo`, sudo 1.9.17p2-1ubuntu3.3 as `/usr/bin/sudo.ws`, the stock sudoers file, a user in the `sudo` group whose sudo needs a password, the released pkg 0.1.4 and mise 2026.12.16. Commands ran on a pseudo-terminal driven by `expect` unless a line says otherwise, and every experiment ran against both sudo implementations with the same result unless stated. Source references are to mise at tag `v2026.12.16`, sudo at `v1.9.17p2` and sudo-rs at `v0.2.13`.

How sudo asks:

- sudo asks on the terminal device and reads the password there, whatever its standard streams are ([sudo(8)](https://www.sudo.ws/docs/man/sudo.man/); [`tgetpass.c`](https://github.com/sudo-project/sudo/blob/v1.9.17p2/src/tgetpass.c) opens `/dev/tty` first). Observed: with stdin, stdout and stderr all redirected away from the terminal, both implementations still asked on the terminal and accepted the answer.
- `sudo -n` never asks and fails when a password is needed. `sudo -A` runs a helper program instead of using the terminal: "a (possibly graphical) helper program is executed to read the user's password and output the password to the standard output. If the `SUDO_ASKPASS` environment variable is set, it specifies the path to the helper program" (sudo(8)).
- The helper convention is the one git documents for `GIT_ASKPASS`: the prompt is the helper's one argument and the answer is the first line of its standard output ([git(1)](https://git-scm.com/docs/git)). sudo runs the helper as the invoking user and reads its stdout through a pipe (`tgetpass.c`; [`askpass.rs`](https://github.com/trifectatechfoundation/sudo-rs/blob/v0.2.13/src/pam/askpass.rs) in sudo-rs).
- sudo remembers a successful authentication for a while, per terminal: 5 minutes in upstream sudo (sudo(8)), 15 in sudo-rs ([sudoers(5)](https://github.com/trifectatechfoundation/sudo-rs/blob/v0.2.13/docs/man/sudoers.5.md)). The administrator can change the time or set it to zero, which asks every time.
- Ubuntu's default `sudo` is sudo-rs from 25.10 onwards ([release notes](https://documentation.ubuntu.com/release-notes/25.10/)). sudo-rs has `-A` since 0.2.11 ([CHANGELOG](https://github.com/trifectatechfoundation/sudo-rs/blob/main/CHANGELOG.md)). Observed: Ubuntu 25.10's sudo-rs 0.2.8 rejects `-A` with its usage text, and `sudo --help` there does not list `--askpass`; 0.2.13 and sudo 1.9.17p2 both list it.

How mise decides ([`sudo.rs`](https://github.com/jdx/mise/blob/v2026.12.16/crates/mise-ui/src/sudo.rs)):

- mise treats a run as attended when its own stderr is a terminal and its `prompt` setting is on. Attended, it runs `sudo <command>` with the terminal and lets sudo ask.
- Unattended, mise runs `sudo -A <command>` when `SUDO_ASKPASS` is set. Otherwise it first runs `sudo -n true` and, when that fails, stops with `sudo requires a password but no TTY is available`. The `SUDO_ASKPASS` branch exists since mise 2026.11.16; pkg accepts mise from 2026.11.9.
- mise documents the helper branch for [`mise bootstrap remote --ask-sudo-password`](https://github.com/jdx/mise/blob/v2026.12.16/docs/bootstrap/remote.md), which sets `SUDO_ASKPASS` to a small script that runs mise itself, and for [login shells](https://github.com/jdx/mise/blob/v2026.12.16/docs/bootstrap/shell.md). A dry run prints `sudo -A <command>` and does not call the helper.
- Only sudo has this branch. With `doas` or `run0`, mise adds their no-prompt flag when unattended.
- The steps of pkg's commands that go through this code are installs and upgrades with apt, dnf, pacman, apk, zypper, snap, MacPorts and AUR helpers, creating Homebrew's prefix, and cask installers and uninstallers that need root, to which mise passes the same choice (`askpass` becomes `sudo -A` in its cask shim). mise runs Flatpak and `mas` without it.

What happens under pkg, which pipes mise's stdout and stderr ([`Mise::run`](../crates/pkg-core/src/mise/mod.rs)) and so always makes mise unattended:

| Run                                                                                                                        | Result                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pkg install apt:tree`, `pkg update apt:tree` and `pkg sync`; install and update also with `--output json` and no terminal | mise's error above; `MISE_FAILED`, exit 6; no question                                                                                                                                              |
| `sudo -v`, then `pkg install apt:tree` or `pkg update apt:tree` in the same shell                                          | Succeeds with no further question                                                                                                                                                                   |
| `pkg update apt:tree` with `SUDO_ASKPASS` naming a script that asks on `/dev/tty`                                          | mise runs `sudo -A env DEBIAN_FRONTEND=noninteractive apt-get update`; sudo runs the script once; the answer is accepted; the second sudo command of the run (`apt-get install`) does not ask again |
| `pkg install apt:tree` and `pkg sync` with the same script                                                                 | Succeed after one answer                                                                                                                                                                            |
| The script answers wrongly                                                                                                 | sudo runs it three times, then fails; mise reports `sudo exited with non-zero status: exit code 1`; exit 6                                                                                          |
| The script exits 1 without output, or does not exist                                                                       | sudo tries once and fails without retrying; exit 6                                                                                                                                                  |
| The script needs `/dev/tty` and pkg has no controlling terminal                                                            | The script cannot open it; three empty answers; exit 6                                                                                                                                              |
| `--output json` without a terminal, with a script that answers from its environment                                        | Succeeds: a person's own `SUDO_ASKPASS` already works under pkg today                                                                                                                               |
| `--dry-run` of `sync` and `update`, and `pkg outdated`, with `SUDO_ASKPASS` set                                            | The script never runs                                                                                                                                                                               |
| `MISE_PROMPT=0` with `SUDO_ASKPASS` set                                                                                    | mise still runs `sudo -A`                                                                                                                                                                           |

In those runs sudo started the script as the invoking user, with the question as its only argument (`[sudo: authenticate] Password: ` from sudo-rs, `[sudo] password for tester: ` from sudo), with pkg's environment, with stdin at `/dev/null`, and in pkg's session and foreground process group, so it could open `/dev/tty` and read from it. A script behind a symlink in a directory with mode 0700 worked the same way.

The live display and the question collide. With the display on and the answer held back for 1.5 seconds, the script's question landed at the end of the display's line, and the display's next redraw cleared that line; it redrew 15 times before the answer arrived (read from the pseudo-terminal's bytes).

Related tools:

- `mise bootstrap remote --ask-sudo-password` asks once before anything changes, checks the answer with `sudo -k -S -v`, keeps it in memory, and serves it to its helper over a socket in a private directory ([`remote_sudo.rs`](https://github.com/jdx/mise/blob/v2026.12.16/crates/mise-system/src/remote_sudo.rs)). Its reason for not relying on `sudo -v`: mise runs hooks and task commands in sessions of their own, where the remembered password does not count.
- Homebrew passes `-A` to sudo whenever `SUDO_ASKPASS` is set ([brew(1)](https://docs.brew.sh/Manpage)).
- topgrade, which updates everything on a machine as `pkg update` does, offers `pre_sudo` (run `sudo -v` at the start) and `sudo_loop` (refresh in the background), both off by default, and warns that the loop lets anyone at the keyboard interrupt the run and use the open sudo session ([`config.example.toml`](https://github.com/topgrade-rs/topgrade/blob/main/config.example.toml)).
- indicatif's [`MultiProgress::suspend`](https://docs.rs/indicatif/0.18.6/indicatif/struct.MultiProgress.html#method.suspend) hides the bars, runs a closure, and redraws; other threads that draw wait until it returns. `console` 0.16.6, which indicatif already brings in, can read a line with echo off from `/dev/tty` when stdin is not a terminal.

### Relevant constraints and principles

- sudo owns authentication: who is asked, how many tries they get, how long an answer is remembered, and which PAM modules take part, Touch ID among them. `SUDO_ASKPASS` is the extension point sudo provides for a program that sits between sudo and the person. Typing the password into sudo on the person's behalf, keeping it, or going around sudo's policy takes over sudo's job.
- A password question has to be visible and unmistakable. The person must be able to tell that sudo is asking and what for, and what they type must not appear.
- A password should pass through as few processes and channels as possible, and never through arguments, the environment, a file or a log.
- A region that redraws and another writer cannot share a terminal unless one of them stops. Proposal 0003 settled that for mise's lines; a question is a second writer.
- Where nobody can answer, a question is a hang. Scripts, CI jobs and agents rely on pkg failing at once.
- mise decides whether a step needs root and runs sudo. pkg can supply the means to answer and nothing more.
- `pkg-core` never writes to the terminal ([the library contract](../crates/pkg-core/src/lib.rs)).

### Quality bar

- In a terminal, a person completes `pkg update` on a machine whose sudo needs a password by typing it when sudo asks, and is asked no more often than sudo itself would ask.
- The question is never hidden or overwritten, and what is typed is never shown.
- The password goes from the terminal to sudo through one short-lived process. The pkg that runs the command never holds it.
- No run that cannot be answered waits: `--output json`, a redirected stream, `CI`.
- When sudo has nothing to ask, because credentials are remembered, the rule is `NOPASSWD`, or pkg runs as root, the run looks exactly as it does today.
- When authentication fails, the command ends with sudo's own explanation and the terminal stays usable.

### Remaining uncertainty

- macOS was not observed. On Mark's MacBook, `/etc/pam.d/sudo_local` enables `pam_tid`. From sudo's source, `-A` changes where a typed password comes from and leaves the PAM stack alone, so Touch ID should appear and, when it succeeds, the helper should not run. That is an inference.
- Cask installers that need root were read in mise's source, not run.
- `doas` and `run0` were not exercised.
- mise writes its `$ sudo -A ...` log line before it starts sudo, and in every observed run pkg had shown that line before the helper started. Nothing guarantees the order.
- How long a person takes to answer is unbounded here. sudo's own `passwd_timeout` was not observed to apply to a helper.

## Existing baseline

`pkg bootstrap` with text output in a terminal is the one place pkg lets sudo ask today. It gives mise the terminal ([`bootstrap.rs`](../crates/pkg-core/src/mise/bootstrap.rs)), mise is attended, and sudo asks in its own words exactly as it would for a command typed by hand. That is worth keeping: the person answers sudo itself, pkg never sees the answer, and sudo's policy applies untouched. What it costs is everything pkg does with mise's output: there is no live display, no capture, and no error sentence of pkg's own. Without a terminal it starts mise in a session of its own so nothing can wait at `/dev/tty`.

The five package commands run mise piped, with stdin closed, in pkg's own session. Preserve the capture, the display, the receipts, the rollback of a failed install, and the mise commands themselves. Staying in the person's terminal session was never designed, but two things depend on it: the `sudo -v` workaround, and a helper's ability to open the terminal.

A person's own `SUDO_ASKPASS` already reaches mise, because the CLI passes its environment on, and mise already uses it. That behavior stays.

`mise bootstrap remote --ask-sudo-password` is the closest thing to the intended result: output stays captured, and sudo is answered through `SUDO_ASKPASS` by a script that runs the tool itself. It collects the password before the run because its hosts have no terminal. pkg has one.

## Proposed solution

For the length of a package change in a terminal, pkg makes itself sudo's askpass helper. It sets `SUDO_ASKPASS` for mise to a small script that runs `pkg askpass`. mise then runs `sudo -A` for each step that needs root, and sudo calls the helper only when it actually needs a password. The helper asks the pkg that is running the command to take its display off the screen, shows sudo's question on the terminal, reads the answer without echo, hands it to sudo, and exits; the display comes back.

mise still runs piped with the same arguments, so the display, the receipts and the error sentences keep working. sudo still decides everything about authentication. The password passes through the helper only.

```text
pkg update, in a terminal, on a machine whose sudo needs a password
→ mise updates itself and upgrades the Flatpak, as today
→ mise reaches apt: the display leaves the screen, mise's line naming the sudo command is above, and sudo's own question follows
→ the person types the password; nothing is echoed; the display returns and apt runs
→ the next sudo command of the run does not ask, while sudo remembers the answer

the same command with --output json, with a stream redirected, or with CI set
→ no question; mise fails at once as today, and pkg's error says what to do
```

The question comes when mise reaches the step, which can be minutes into a long update. Asking at the start would need pkg to know beforehand that a step will need root; see Alternatives considered.

This draft recommends the askpass approach over the two others raised with it. The human has not selected one yet; see Open questions.

## Detailed design

### When pkg offers to answer

pkg decides once per run. It offers its helper when all of these hold:

- The command is `install`, `update`, `sync`, `remove` or `prune`, and not a dry run.
- The run shows the live display ([Progress in a terminal](../crates/pkg/docs/packages.md#progress-in-a-terminal)), and stdin is a terminal as well.
- The system is macOS or Linux.
- `SUDO_ASKPASS` is unset or empty in pkg's environment. A helper the person chose is used as it is today, and pkg adds nothing.
- The first `sudo` on `PATH` lists `--askpass` in its `--help`. One that does not, such as sudo-rs before 0.2.11, would reject the command mise builds, and credentials it already remembers would stop working. With no `sudo` on `PATH`, pkg does not offer.
- pkg could create the directory and socket described below. When it cannot, the run goes on without the offer.

When it offers, pkg adds `SUDO_ASKPASS` to the environment of every mise command of that run. Nothing else about how mise runs changes: the same arguments, stdout and stderr piped, stdin closed.

In every other run pkg changes nothing, and a step that needs a password fails as described under When nobody can answer.

### What the person sees

- Nothing new when sudo does not need a password.
- When it does: the display is off the screen, the lines mise has written so far are above, among them mise's line naming the sudo command, and the question is sudo's own text. pkg adds no question of its own and does not reword sudo's.
- What they type is not shown. After they answer, the display returns and the step continues.
- A wrong answer is sudo's to handle: it says so and asks again, as often as its policy allows (three times by default in both implementations). When sudo gives up, the step fails like any other mise failure, with sudo's own lines on stderr, exit status 6, and a failed install's declaration taken back out.
- Ctrl-C at the question ends the command as Ctrl-C does today and leaves the terminal echoing again.
- pkg sets no time limit on the answer.

### The helper

A new command, `pkg askpass`, registered like every other command and hidden from `--help` as the discovery commands are:

- `pkg askpass [--pause <socket>] <prompt>` shows `<prompt>` on the controlling terminal with control characters removed, reads one line from it with echo off, restores the terminal, and writes that line and a newline to stdout. This is the askpass convention, so sudo can call it.
- With `--pause`, it first connects to that socket and waits for the reply described under Pausing the display, and keeps the connection open until it has finished. When nothing is listening there, it asks anyway.
- Its stdout carries the answer and nothing else, in either output format, as `pkg shims run` leaves stdout to the tool it runs.
- With no controlling terminal, or when input ends before a line, it writes nothing to stdout and fails with `PRECONDITION_FAILED`. sudo then reports that no password was provided.
- It never writes the answer anywhere but stdout, and never includes it in an error, and clears its copy before it exits.

For each run in which pkg offers, it creates a directory only the person can enter, with an unpredictable name, in the system's temporary directory. The directory holds the socket and an executable script that runs the same pkg executable as `pkg askpass --pause <socket> -- "$1"`. `SUDO_ASKPASS` names that script, as mise's own helper is a script that runs mise. pkg removes the directory when the command ends, whatever the outcome. A pkg that is killed leaves it behind; it holds no secret.

`pkg update` runs every step that can need root before it upgrades tools, pkg among them, so the helper is still the executable that started the command. That order must stay.

### Pausing the display

- pkg listens on the socket for the length of the run and serves one connection at a time. A second helper waits its turn, so two questions never share the screen.
- When a helper connects, pkg writes above the display the lines it has received from mise, takes the display off the screen, and replies. From then until the connection closes, pkg writes nothing to the terminal; lines that arrive from mise are held.
- When the connection closes, for any reason, pkg writes the held lines and draws the display again.
- The socket carries no secret. A stray connection can pause the display until it disconnects and can do nothing else.

### When nobody can answer

When mise fails because the elevator needs a password and mise had no way to ask (today's `sudo requires a password but no TTY is available`), pkg's error changes:

- Its message says that a step needs the sudo password and that this run could not ask for it. It no longer ends with mise's "Run manually:".
- Its suggestions are to run the same command in a terminal, and to run `sudo -v` in the same terminal first, which works because mise runs in the person's terminal session. For a failed install they replace the `pkg search` and `pkg info` suggestions.
- The code stays `MISE_FAILED` with exit status 6, and `details` keeps mise's command and status.

mise's wording is not an interface. When pkg does not recognize the failure, the error is what it is today.

### The library

`pkg-core` asks nothing and sets nothing. A frontend that can ask puts `SUDO_ASKPASS` in `Settings::child_env`, which is how the CLI does it and how any helper already works today. The library's part is the error above: recognizing mise's refusal, the message, and one new recovery action for authenticating with `sudo -v` first, beside the existing one for running in a terminal.

### Current sources this changes

- [`crates/pkg/docs/packages.md`](../crates/pkg/docs/packages.md): a new section on steps that need root, covering when sudo can ask, what the person sees, a person's own `SUDO_ASKPASS`, and the failure and its two ways out. "Progress in a terminal" gains the pause. "Output for scripts and agents" replaces "pkg never prompts. The one exception is `pkg bootstrap`" with the rule above: pkg asks nothing of its own, sudo may ask in a terminal during a package change, and `--output json` never waits.
- The command registry ([`crates/pkg/src/commands/`](../crates/pkg/src/commands/)): the `askpass` entry, and a sentence in the descriptions of the five commands. [`crates/pkg/docs/cli.md`](../crates/pkg/docs/cli.md) is regenerated.
- [`crates/pkg-core/src/lib.rs`](../crates/pkg-core/src/lib.rs), the API contract: under Context and effects, how a host lets sudo ask through the child environment; the new recovery action.
- [`guides/rust-library.md`](../guides/rust-library.md): the same, among its limits and edge cases.
- The website's guides, which each say that only `pkg bootstrap` lets anything ask: [`index.md`](../site/app/content/docs/docs/index.md), [`automation.md`](../site/app/content/docs/docs/automation.md), [`setup.md`](../site/app/content/docs/docs/setup.md), and a short part of [`packages.md`](../site/app/content/docs/docs/packages.md) on sudo.
- [`.agents/skills/designing-human-first-clis/SKILL.md`](../.agents/skills/designing-human-first-clis/SKILL.md) ("No prompts") and the platform rules in [`AGENTS.md`](../AGENTS.md): pkg still asks nothing of its own; sudo's question in a terminal is the stated exception, beside `pkg bootstrap`.
- [`VISION.md`](../VISION.md), "Ask for exactly what was typed": see Policies and decisions checked.

[`crates/pkg/docs/setup.md`](../crates/pkg/docs/setup.md) and `pkg bootstrap` do not change.

## Compatibility

- Runs with `--output json`, with stderr or stdin redirected, with `CI` set, with `TERM` `dumb`, and every dry run: the same mise commands with the same environment as today. The only difference is the text and suggestions of one error.
- Runs that show the display on a machine where sudo needs no password: mise's sudo commands gain `-A`, visible in mise's `$ sudo ...` lines, and behave the same.
- Runs that show the display where sudo needs a password and has none remembered: a question where there was an immediate failure. A person who relied on that failure in a terminal gets a question instead; Ctrl-C ends it.
- Everything mise starts during such a run inherits `SUDO_ASKPASS`. A hook or postinstall script that runs `sudo -A` reaches pkg's helper and the person is asked. Such a program can already ask on the terminal directly.
- A person's own `SUDO_ASKPASS` behaves as today.
- With mise 2026.11.9 to 2026.11.15, which ignore `SUDO_ASKPASS`, and with `doas` or `run0`, runs behave as today.
- Library consumers: one new recovery action; no request or result changes.

## Implications on adoption

Nothing to set up. The question needs mise 2026.11.16 or newer and a sudo that has `-A`; pkg's minimum mise stays 2026.11.9. Machines whose sudo never asks see no change. A person who does not want to be asked mid-run can still run `sudo -v` first or grant themselves `NOPASSWD`.

## Scope

- The decision of when to offer, the per-run directory, script and socket, and their cleanup.
- The `pkg askpass` command.
- The display's pause and return.
- The error for mise's refusal, and its recovery actions.
- The current sources listed above.
- Tests against the fake mise, which will run `SUDO_ASKPASS` as sudo does, on a pseudo-terminal and off one.

### Out of scope

- `pkg bootstrap` and `pkg setup`. Bootstrap already lets sudo ask by giving mise the terminal, and neither has the live display.
- `doas` and `run0`. mise has no helper branch for them.
- Asking before the run starts, or keeping sudo's credentials alive during it. See Alternatives considered.
- Other questions a program might ask during a package change, such as a Git sign-in. Only sudo's password has a helper convention that mise already drives.
- Windows, where none of this applies.
- pkg's error line keeping only the first line of any multi-line mise error. This proposal gives the sudo refusal its own message; the general defect is Beads `pkg-6my`.

## Preview

- Repository shape: a CLI and the library it consumes.
- Artifact: the installable executable built from the reviewed revision, delivered locally with its path in the review report.
- Reason: the change is what a person sees and types in a terminal while sudo waits. Only running it shows that.
- Exercise, in a disposable Ubuntu 26.04 container like the one used for grounding, with sudo-rs and then sudo as the default, a user whose sudo needs a password, and a declared `apt:` package: `install`, `update` and `sync` with the right password; a wrong one and then the right one; three wrong ones; Ctrl-C at the question; a second run while sudo remembers; `CI=1`; stderr piped; `--output json`; `--dry-run`; and the person's own `SUDO_ASKPASS`. Text and JSON, compared with a build of `main`.
- On tangerine, `pkg update` for real, with Mark answering sudo. This is the failure that started the proposal, and it changes that machine's software as any update does.
- On the MacBook, the five commands with `--dry-run`. Installing and removing a cask whose installer needs root would show Touch ID with the helper; it changes the Mac, so it runs only if Mark agrees at review.
- Cleanup: remove the container and its image. Nothing else is installed.

## Policies and decisions checked

No policy or decision records exist; `policies/` and `decisions/` hold only their READMEs. This proposal establishes neither. Checked against [VISION.md](../VISION.md):

- "Ask for exactly what was typed" says that pkg adds no prompts of its own and that only `pkg bootstrap` in a terminal lets mise and the programs it runs ask for passwords and answers. This proposal conflicts with the second half and revises it: in a terminal, sudo may also ask for the person's password during a package change. The first half stands, since the question is sudo's. The vision is updated when the change is accepted.
- "Human-first, agent-complete": the question exists only for a person at a terminal. JSON and piped runs never wait, and their error names the way out.
- "mise decides, pkg translates": mise still decides which steps need root and still runs sudo. pkg uses the helper branch mise already has.
- "Keep mise the single owner": the directory and socket last for one run and record nothing.
- The same operations through `pkg-core`: the library gains no terminal code. Any frontend supplies its own helper through the child environment.

## Future directions

- Asking at the start of `pkg update` when mise's plan shows a sudo command, so a long update can be left alone. It needs the plan queries proposal 0003 left out for their 2.2 to 5.8 seconds.
- Showing, with the question, the command sudo was asked to run, read from the process that started the helper. It would also cover programs other than mise that call the helper.
- A typed detail in the error so that an agent can tell this failure from other mise failures without reading the message.
- A live display and the same helper for `pkg bootstrap`.
- Helpers for `doas` and `run0`, if mise grows a way to drive them.

## Alternatives considered

- Authenticate first: pkg runs `sudo -v` on the terminal before it starts mise. It is the smallest change, and the workaround shows it works. But pkg would have to know that a step will need root before mise decides it. Guessing from the manager's name copies knowledge that belongs to mise, and asking on every run asks for a password that `pkg install node` never needs. The remembered answer can also run out before mise reaches the step, or not exist where the administrator set the time to zero, and then the run fails midway as it does today. topgrade ships this as an option, off by default, with a second option to keep refreshing and a warning about what that exposes.
- Hand mise the terminal, as `pkg bootstrap` does. sudo asks directly and any other program can ask too. Proposal 0003 rejected it for these commands: pkg can no longer read mise's output, so the display, the completion lines and pkg's error sentence go, and each of the five requests needs a terminal option in the library.
- Have the running pkg ask and send the answer to the helper over the socket, as mise does for remote hosts. One process would own the terminal. But the password would then pass through the socket and stay in the long-running process, and anything that could reach the socket could request it. With the helper asking, the socket carries nothing worth taking.
- Collect the password before the run and serve it, as `mise bootstrap remote` and Ansible do. It suits hosts without a terminal. Here it means asking before knowing whether sudo will ask, and holding the password for the whole run.
- Run mise in a pseudo-terminal. Rejected by proposal 0003 for its cost; it would also make mise attended, and sudo would then ask on the terminal under pkg's display.
- Change mise so that a run with a controlling terminal counts as attended. sudo would ask on the terminal while pkg's display redraws over it, so pkg would still need to know when a question is up.
- Keep failing and only improve the error. It keeps "no prompts" whole, and it is what this proposal does where nobody can answer. In a terminal it leaves the person to do by hand what sudo would have asked for.
- Tell people to grant passwordless sudo. That decides a machine's security to suit a package tool.

## Open questions

- [NEEDS CLARIFICATION: Which approach should this proposal settle on: the askpass helper this draft recommends, authenticating first with `sudo -v`, or handing mise the terminal? The rest of the draft assumes the helper.]
- [NEEDS CLARIFICATION: Should sudo be able to ask only where the live display shows and stdin is a terminal, as drafted, so that `CI` and `TERM=dumb` turn it off, or wherever stdin and stderr are terminals, as `pkg bootstrap` decides it? The first never waits in a CI job that has a terminal; the second also asks on a terminal that cannot redraw.]
