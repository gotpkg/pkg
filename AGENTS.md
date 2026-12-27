# pkg

Use Workbench for process decisions the human leaves open. Their explicit instructions in this conversation take precedence over all Workbench guidance, including the setup steps below.

Workbench loads from `.workbench`, a gitignored link that `mise install` restores: when `.workbench` is missing or dangling, the harness loads no Workbench content and tasks that call `workbench` fail.

This file holds only what is true of this project. The process itself comes from the Workbench package.

## First-run setup

Before any other work, check that `.workbench/rules/workbench.md` exists. When it is missing or dangling, or `workbench` is not on `PATH`, this machine is not set up for the project yet:

1. Run `./scripts/bootstrap`. It installs mise if it is missing, trusts `mise.toml`, runs `mise install` (which links `.workbench`) and `mise run setup`, and finishes with `workbench project doctor`. Run without a terminal, it never edits the human's shell startup files.
2. Read what `workbench project doctor` reported. If `agent-shell-path` failed, ask the human before running `./scripts/bootstrap --configure-shell`, or show them the lines its fix gives. If `gh-auth` warned, walk them through `gh auth login`. `mise run doctor` checks again.
3. Stay in this session: read `.workbench/rules/workbench.md` now and follow it, reading each skill it names from `.workbench/skills/<name>/SKILL.md`. Orient with `workbench workflow status`, or `mise exec -- workbench workflow status` while `workbench` is not on this shell's `PATH`.
4. Tell the human that `/reload-plugins` in Claude Code or Oh My Pi (`/restart` in Oh My Pi if that is not enough) loads Workbench's skills and contract without losing this conversation, and that in other harnesses a new session does.

Harnesses without a Workbench plugin declaration, such as Codex, Cursor, or GitHub Copilot, do not load Workbench themselves: read `.workbench/rules/workbench.md` and the skills in `.workbench/skills/` directly.

## Purpose and layout

`pkg` is a human-first command-line tool in Rust for installing and managing software with mise's bootstrap packages and tools. `pkg install brew:wget` installs a package and records it in the global mise config, so `mise bootstrap` restores it on a new machine. Mark is the main user; agents and scripts drive the same commands with `--output json` and the discovery commands (`cli search`, `schema`, `docs`, `context show`), which `--help` keeps out of the person's list.

- `crates/pkg/`: the shipped CLI. `src/registry.rs` declares the command contract; `src/commands/` holds each command's registry entry, typed library adapter, and text renderer; `src/environment.rs` captures process defaults; `src/progress/` draws the live display for package changes on a terminal, from core's steps and plans and the mise lines it recognizes (`recorded/` holds mise's output it is tested against); `src/shims/` is the table (`catalog.rs`), the pure rules (`decide.rs`) and the file and process code behind `pkg shims`, and stays out of `pkg-core`; `docs/` is the Markdown compiled into the binary for `docs search` (`docs/cli.md` is generated); `tests/cli/` runs the real binary against a fake mise and fake catalogs.
- `crates/pkg-core/`: the reusable, unpublished Rust library. `src/lib.rs` owns the API contract; operation modules implement `Client` methods with typed requests/outcomes/errors; `src/mise/`, `src/declarations.rs`, and `src/catalog/` own process/config/network effects. `Settings` supplies all locations and the child environment. Core reports progress through the caller's callback and never writes to the terminal. `guides/rust-library.md` is the consumer guide.
- `xtask/`: the unpublished release helper, `cargo xtask package`, `cargo xtask installer` and `cargo xtask checksums`.
- `.agents/skills/`: `designing-human-first-clis` (the CLI contract: text for people by default, JSON and discovery for agents) and `writing-rust` (this repository's Rust conventions). Read both before changing commands.

## Commands

- `mise run dev -- <arguments>` runs the CLI from source, such as `mise run dev -- search ffmpeg`. Commands that change something run the real mise against your real config, so use `--dry-run` while developing.
- `mise run cli:reference` regenerates `crates/pkg/docs/cli.md` after a registry change; the tests fail until it matches.
- `mise run build`, `test`, `lint`, `doc`: Cargo over the workspace.
- `mise run package [-- <target>]` writes `artifacts/pkg-<target>.tar.gz` (`.zip` on Windows), this machine's target by default.
- `mise run release:installer` and `mise run release:checksums` write the installer and the `SHA256SUMS` manifest for the archives in `artifacts/`.
- `mise run release` publishes the GitHub release through Knope; only release.yml runs it.

## Platform rules and preview

- One registry entry per command generates the parser, `--help`, `schema`, `cli search` and the reference. Never add a Clap argument, a default or an output field outside it.
- Text for people is the default; `--output json` gives one JSON result on stdout and one structured error on stderr with a stable exit status. Progress and warnings go to stderr: with text output on a terminal, `install`, `update`, `sync`, `remove` and `prune` show a live display there, and otherwise mise's progress lines pass through as they arrive. No prompts; every modifying command has `--dry-run`, which installs, uninstalls and writes nothing.
- pkg runs every mise command as `mise -C <home>`, writes new declarations only through mise (`write_targets.packages` and `write_targets.tools` decide the file), and edits a config file itself only to remove an entry from mise's write target.
- A reviewer exercises a change with the built binary: first against the test fixtures (`mise run test`), then on the real machine with reads (`list`, `info`, `search`, `outdated`, `context show`) and `--dry-run` for every change, in both text and `--output json`, including the failure the change affects. Run a real install or removal only when the change needs it, and say so.
