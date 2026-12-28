# CLI reference

`pkg` installs, removes, and finds packages with mise and records every install in your global mise config. People use the text output; scripts and agents add `--output json`. This page is generated from the command registry by `mise run cli:reference`; do not edit it by hand.

Every command follows one contract:

- **Results** are text for people by default. `--output json` writes the same result as one JSON document on stdout, compact when piped and indented on a terminal. Progress, warnings, and errors go to stderr: with text output on a terminal, `install`, `update`, `sync`, `remove`, and `prune` show their progress there as a live display, and otherwise mise's progress lines go to stderr as they arrive.
- **Collections** return `items`, `hasMore`, and `nextCursor`; pass `nextCursor` back as `--cursor` until `hasMore` is false.
- **Modifying commands** accept `--dry-run`, which makes the same checks and decisions as the real run and installs, uninstalls, and writes nothing. Receipts carry a `status` (`completed` or `dry-run`) and what changed.
- **Failures** write a message and hints to stderr, or with `--output json` one JSON document, and exit with the code's status (see below). Nothing is written to stdout.
- **No command prompts.** Missing input fails at once with `INVALID_ARGUMENT`.
- **mise runs in your home directory**, so only the global config counts. New declarations go to the files mise's `write_targets.packages` and `write_targets.tools` settings name. `pkg context show` prints them.

Discover a command with `pkg cli search "<task>"`, inspect it with `pkg schema <command>`, preview it with `--dry-run`, run it, and verify the result with `pkg list` or `pkg info <package>`.

## Options every command accepts

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--output <choice>` | `text`, `json` | no | `text` | Result format: text for people, or json for scripts and agents (results on stdout, errors as one JSON document on stderr) |

## Errors

| Code | Exit | Retryable | Meaning |
| --- | --- | --- | --- |
| `INVALID_ARGUMENT` | 2 | no | Input is missing or malformed; `details` names the argument and what it accepts. |
| `NOT_FOUND` | 3 | no | A named package, tap, command, document, or app or member on a pkg server does not exist, or is not declared. |
| `PRECONDITION_FAILED` | 3 | no | The machine or the config is not ready: mise is missing, the package is declared in a config file pkg does not edit, or removing it would also uninstall packages no config declares. For `pkg server` commands: no server is chosen, the credential store cannot be used, Xcode is missing, the server would refuse the release, or re-signing lacks macOS, a matching signing identity, the server's App Store Connect credentials, or PKG_SERVER_WEBHOOK_SECRET. |
| `UNAVAILABLE` | 5 | yes | The Homebrew or App Store catalog, or the pkg server, could not be reached, or `--listen` could not open its address; retry the same command. |
| `MISE_FAILED` | 6 | no | mise reported a failure; `details.output` holds the end of its output, and anything pkg declared for the failed install was taken back out of the config. |
| `UNAUTHENTICATED` | 4 | no | The pkg server needs a login: pkg has none for it, or the server no longer accepts it. Log in again, or set PKG_SERVER_TOKEN. |
| `PERMISSION_DENIED` | 4 | no | The pkg server refused: the account or automation credential may not do this, such as a member managing the allow list. |
| `CONFLICT` | 3 | no | The pkg server's state contradicts the request: the app's current build changed, a version and build were published with other bytes, or the last administrator would be removed; `details.reason` says which. |
| `BUILD_FAILED` | 6 | no | A tool pkg ran to build, sign, or verify an app (the project's prepare command, xcodebuild, codesign, or security) failed; its output went to stderr and `details.output` holds the end of it. |
| `INTERNAL` | 70 | no | A defect in pkg itself, or a stdout that cannot take the result; `message` says which. |

Every failure writes this document to stderr:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "ErrorDocument",
  "description": "What a failing command writes to stderr with `--output json`, as one JSON document.",
  "type": "object",
  "properties": {
    "error": {
      "$ref": "#/$defs/ErrorBody"
    }
  },
  "required": [
    "error"
  ],
  "$defs": {
    "ErrorBody": {
      "type": "object",
      "properties": {
        "code": {
          "description": "Stable code; branch on this, not on the message.",
          "$ref": "#/$defs/ErrorCode"
        },
        "message": {
          "description": "One sentence for a person.",
          "type": "string"
        },
        "retryable": {
          "description": "Whether running the same command again, unchanged, can succeed.",
          "type": "boolean"
        },
        "details": {
          "description": "Facts about the failure, such as the argument, the package, the config file, or mise's\noutput."
        },
        "suggestions": {
          "description": "Commands or changes that recover from the failure, most useful first.",
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "code",
        "message",
        "retryable",
        "details",
        "suggestions"
      ]
    },
    "ErrorCode": {
      "description": "A stable error code. Codes, exit statuses, and retryability are part of the CLI contract.",
      "oneOf": [
        {
          "description": "Input is missing or malformed.",
          "type": "string",
          "const": "INVALID_ARGUMENT"
        },
        {
          "description": "A named package, tap, command, document, or app, member, or group on a pkg server does not\nexist.",
          "type": "string",
          "const": "NOT_FOUND"
        },
        {
          "description": "The machine or the config is not in a state the command can work with.",
          "type": "string",
          "const": "PRECONDITION_FAILED"
        },
        {
          "description": "A package catalog or a pkg server could not be reached; retrying can succeed.",
          "type": "string",
          "const": "UNAVAILABLE"
        },
        {
          "description": "mise ran and reported a failure.",
          "type": "string",
          "const": "MISE_FAILED"
        },
        {
          "description": "The pkg server needs a login, or no longer accepts the saved one.",
          "type": "string",
          "const": "UNAUTHENTICATED"
        },
        {
          "description": "The pkg server's account or automation credential may not do this.",
          "type": "string",
          "const": "PERMISSION_DENIED"
        },
        {
          "description": "The pkg server's state contradicts the request.",
          "type": "string",
          "const": "CONFLICT"
        },
        {
          "description": "A tool pkg runs to build or verify an app failed.",
          "type": "string",
          "const": "BUILD_FAILED"
        },
        {
          "description": "A defect in `pkg` itself, or a stdout that cannot take the result.",
          "type": "string",
          "const": "INTERNAL"
        }
      ]
    }
  }
}
```

## Commands

### `install`

Install packages and record them in your mise config.

#### `pkg install`

Install packages and record them in your mise config.

Installs each package with mise and declares it in your global mise config, so `mise bootstrap` installs it again on a new machine. Homebrew formulae (`brew:`), casks (`brew-cask:`), App Store apps (`mas:`), and every other mise package manager go in `[bootstrap.packages]` of the file mise's `write_targets.packages` setting names; tools (`npm:prettier`, `github:cli/cli`, or a registry name such as `ripgrep`) go in `[tools]` of the `write_targets.tools` file, at `latest` unless you pass `@<version>`. A package some config already declares is installed where it is declared, and one that is already installed is left alone, so installing twice is safe. Packages install one at a time in the order given; when mise fails, pkg takes that package's new declaration back out and stops, and the error lists what was installed before it. With text output on a terminal, pkg shows its progress as a live display on stderr; otherwise mise's progress lines go to stderr as they arrive.

- **Effect:** modifies installed software and your global mise config
- **Requires:** `mise`
- **Dry run:** yes
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `MISE_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<packages>` | package: `^([a-z0-9][a-z0-9-]*:)?\S+$` | yes | — | One or more packages: `brew:wget`, `brew-cask:firefox`, `mas:497799835`, `npm:prettier`, or a tool from mise's registry such as `ripgrep` |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview installing GNU Hello, changing nothing
pkg install brew:hello --dry-run
# Install a formula and a cask
pkg install brew:hello brew-cask:iina
# Install ripgrep from mise's registry
pkg install ripgrep
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "packages": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/Installed"
      },
      "description": "One entry per package, in the order given."
    },
    "plan": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "For `dry-run`, the lines mise printed for what it would do; empty otherwise."
    }
  },
  "required": [
    "status",
    "packages",
    "plan"
  ],
  "description": "The outcome of `pkg install`.",
  "title": "InstallReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "Installed": {
      "type": "object",
      "properties": {
        "package": {
          "type": "string"
        },
        "kind": {
          "$ref": "#/$defs/Kind",
          "description": "`package` for `[bootstrap.packages]`, `tool` for `[tools]`."
        },
        "action": {
          "$ref": "#/$defs/Action",
          "description": "For `dry-run`, what running without --dry-run would do."
        },
        "config": {
          "type": "string",
          "description": "The config file that declares it, symlinks resolved."
        },
        "version": {
          "type": [
            "string",
            "null"
          ],
          "description": "The installed version, when mise reports one."
        }
      },
      "required": [
        "package",
        "kind",
        "action",
        "config"
      ]
    },
    "Kind": {
      "type": "string",
      "enum": [
        "package",
        "tool"
      ]
    },
    "Action": {
      "oneOf": [
        {
          "type": "string",
          "const": "added",
          "description": "pkg declared it and mise installed it."
        },
        {
          "type": "string",
          "const": "installed",
          "description": "A config already declared it; mise installed it."
        },
        {
          "type": "string",
          "const": "declared",
          "description": "pkg declared it, but its package manager is not available on this machine."
        },
        {
          "type": "string",
          "const": "unchanged",
          "description": "It was declared and installed already; nothing changed."
        }
      ]
    }
  }
}
```

### `remove`

Uninstall packages and take them out of your mise config.

#### `pkg remove`

Uninstall packages and take them out of your mise config.

Takes each package out of the config file mise writes to and uninstalls it. Homebrew formulae and casks are uninstalled by `mise bootstrap packages prune`, which removes every package no config declares, together with dependencies nothing else needs; pkg first checks that the prune would remove nothing besides what you named, and refuses with PRECONDITION_FAILED, changing nothing, when other undeclared packages are installed (`details.undeclared`; see `pkg prune --dry-run`). Tools are removed with `mise unuse`, which also uninstalls versions no other config uses. mise cannot uninstall other managers' packages, such as App Store apps; pkg takes them out of the config and lists them under `leftInstalled`. pkg edits only mise's write target: a package declared in another file, such as a config shared with other machines, fails with PRECONDITION_FAILED. --dry-run makes the same checks and changes nothing. With text output on a terminal, pkg shows its progress as a live display on stderr; otherwise mise's progress lines go to stderr as they arrive.

- **Effect:** modifies installed software and your global mise config
- **Requires:** `mise`
- **Dry run:** yes
- **Idempotent:** no
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `MISE_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<packages>` | package: `^([a-z0-9][a-z0-9-]*:)?\S+$` | yes | — | One or more packages: `brew:wget`, `brew-cask:firefox`, `mas:497799835`, `npm:prettier`, or a tool from mise's registry such as `ripgrep` |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview removing a formula, changing nothing
pkg remove brew:wget --dry-run
# Remove a formula
pkg remove brew:wget
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "removed": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/Removed"
      },
      "description": "The declarations taken out of the config (for `dry-run`: that would be)."
    },
    "uninstalled": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Homebrew packages uninstalled, dependencies included, as `manager:name@version`; for\n`dry-run`, the packages you named, since their dependencies are known only after the\nconfig changes."
    },
    "leftInstalled": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/LeftInstalled"
      },
      "description": "Packages that stay installed, with the reason."
    }
  },
  "required": [
    "status",
    "removed",
    "uninstalled",
    "leftInstalled"
  ],
  "description": "The outcome of `pkg remove`.",
  "title": "RemoveReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "Removed": {
      "type": "object",
      "properties": {
        "package": {
          "type": "string"
        },
        "config": {
          "type": "string",
          "description": "The config file it was declared in, symlinks resolved."
        }
      },
      "required": [
        "package",
        "config"
      ]
    },
    "LeftInstalled": {
      "type": "object",
      "properties": {
        "package": {
          "type": "string"
        },
        "reason": {
          "type": "string"
        }
      },
      "required": [
        "package",
        "reason"
      ]
    }
  }
}
```

### `list`

List the packages and tools your mise config declares.

#### `pkg list`

List the packages and tools your mise config declares.

Lists every `[bootstrap.packages]` entry of the global mise config, grouped by package manager, then every global `[tools]` entry, each with its installed version or `missing`. JSON has one item per entry with its `state` and `config` file. Pass --manager to show one manager (`tool` for tools), and --limit with --cursor to page; without --limit every entry is returned. Never changes anything.

- **Effect:** reads only
- **Requires:** `mise`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `MISE_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--manager <string>` | string, repeatable | no | — | Only this package manager, such as `brew`, `brew-cask`, or `mas`, or `tool` for mise tools; repeat for several |
| `--limit <integer>` | integer, at least 1 | no | — | The most entries to return; all of them when absent |
| `--cursor <string>` | string | no | — | Resume after a previous page: the nextCursor it returned |

Examples:

```sh
# List everything
pkg list
# List the casks
pkg list --manager brew-cask
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "items": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/Listed"
      }
    },
    "hasMore": {
      "type": "boolean",
      "description": "Whether more items follow this page."
    },
    "nextCursor": {
      "type": [
        "string",
        "null"
      ],
      "description": "Pass as `--cursor` to get the next page; null when there is none."
    }
  },
  "required": [
    "items",
    "hasMore"
  ],
  "description": "One page of a collection.",
  "title": "Page",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "Listed": {
      "type": "object",
      "properties": {
        "package": {
          "type": "string"
        },
        "manager": {
          "type": "string",
          "description": "The package manager, such as `brew`, or `tool` for a mise tool."
        },
        "name": {
          "type": [
            "string",
            "null"
          ],
          "description": "A name mise knows besides the package, such as an App Store app's."
        },
        "requested": {
          "type": "string",
          "description": "The version the config asks for, usually `latest`."
        },
        "installed": {
          "type": [
            "string",
            "null"
          ]
        },
        "state": {
          "type": "string",
          "description": "`installed`, `missing`, or another state mise reports, such as `unavailable` for a\nmanager this machine does not have."
        },
        "config": {
          "type": [
            "string",
            "null"
          ],
          "description": "The config file that declares it, symlinks resolved."
        }
      },
      "required": [
        "package",
        "manager",
        "requested",
        "state"
      ],
      "description": "One declared package or tool."
    }
  }
}
```

### `search`

Find packages in Homebrew, mise's registry, and the App Store.

#### `pkg search`

Find packages in Homebrew, mise's registry, and the App Store.

Searches Homebrew's formulae (`brew:`) and casks (`brew-cask:`), the tools in mise's registry, and Mac apps in the App Store (`mas:`) by name and description, and returns the best matches with the exact `package` to pass to `pkg install`, its version, and whether your config already declares it. Without --manager, search leaves out what mise cannot install on this machine: on Linux it skips the App Store and finds only the casks that install fonts, and on Windows it searches mise's registry alone. --manager searches each source it names in full, such as Mac apps to declare for another machine. Homebrew's catalog is downloaded once a day into pkg's cache (about 7 MB); when Homebrew cannot be reached an older copy answers with a warning. The App Store is asked on every search that includes it; if it cannot be reached the other sources still answer, with a warning. Changes nothing but the cache.

- **Effect:** reads only
- **Requires:** `mise`, `network`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `UNAVAILABLE`, `MISE_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<query>` | string, repeatable | yes | — | What to look for, such as `ffmpeg` or `video player`; several words need no quotes |
| `--manager <choice>` | `brew`, `brew-cask`, `tool`, `mas` | no | — | Search only this source, in full, even where this machine cannot install it: `brew`, `brew-cask`, `tool` (mise's registry), or `mas`; repeat for several |
| `--limit <integer>` | integer, 1–50 | no | `10` | The most matches to return |
| `--cursor <string>` | string | no | — | Resume after a previous page: the nextCursor it returned |

Examples:

```sh
# Find ffmpeg everywhere
pkg search ffmpeg
# Find a video player app among the casks
pkg search video player --manager brew-cask
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "items": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/Found"
      }
    },
    "hasMore": {
      "type": "boolean",
      "description": "Whether more items follow this page."
    },
    "nextCursor": {
      "type": [
        "string",
        "null"
      ],
      "description": "Pass as `--cursor` to get the next page; null when there is none."
    }
  },
  "required": [
    "items",
    "hasMore"
  ],
  "description": "One page of a collection.",
  "title": "Page",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "Found": {
      "type": "object",
      "properties": {
        "package": {
          "type": "string",
          "description": "What to pass to `pkg install`."
        },
        "manager": {
          "type": "string",
          "description": "`brew`, `brew-cask`, `tool`, or `mas`."
        },
        "name": {
          "type": "string",
          "description": "The display name: a cask's or app's title, else the package's name."
        },
        "description": {
          "type": "string"
        },
        "version": {
          "type": [
            "string",
            "null"
          ]
        },
        "declared": {
          "type": "boolean",
          "description": "Whether your mise config already declares it."
        },
        "score": {
          "type": "number",
          "format": "double",
          "description": "Relevance; higher is better."
        }
      },
      "required": [
        "package",
        "manager",
        "name",
        "description",
        "declared",
        "score"
      ],
      "description": "One package that matches the query."
    }
  }
}
```

### `info`

Describe one package and whether it is installed.

#### `pkg info`

Describe one package and whether it is installed.

Describes a package from its catalog: Homebrew's API for `brew:` and `brew-cask:` (description, homepage, version, license, dependencies, the apps a cask installs, caveats), the App Store for `mas:`, and mise for tools (backend, description, versions). Then adds what mise knows locally: the config file that declares it and the installed version. Formulae and casks from third-party taps are not in Homebrew's API, so only the local part is shown for them. A package no catalog knows and no config declares fails with NOT_FOUND. Never changes anything.

- **Effect:** reads only
- **Requires:** `mise`, `network`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAVAILABLE`, `MISE_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<package>` | package: `^([a-z0-9][a-z0-9-]*:)?\S+$` | yes | — | The package: `brew:wget`, `brew-cask:firefox`, `mas:497799835`, `npm:prettier`, or a tool from mise's registry such as `ripgrep` |

Examples:

```sh
# Describe a formula
pkg info brew:wget
# Describe a cask
pkg info brew-cask:firefox
# Describe an App Store app
pkg info mas:937984704
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "package": {
      "type": "string"
    },
    "manager": {
      "type": "string",
      "description": "The package manager, such as `brew`, or `tool` for a mise tool."
    },
    "name": {
      "type": [
        "string",
        "null"
      ],
      "description": "A display name, such as a cask's or an app's title."
    },
    "description": {
      "type": [
        "string",
        "null"
      ]
    },
    "homepage": {
      "type": [
        "string",
        "null"
      ]
    },
    "version": {
      "type": [
        "string",
        "null"
      ],
      "description": "The newest version the catalog offers."
    },
    "license": {
      "type": [
        "string",
        "null"
      ]
    },
    "dependencies": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Formulae a Homebrew formula needs."
    },
    "apps": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Apps a cask puts in /Applications."
    },
    "caveats": {
      "type": [
        "string",
        "null"
      ]
    },
    "backend": {
      "type": [
        "string",
        "null"
      ],
      "description": "For a tool, the mise backend that installs it, such as `aqua:jqlang/jq`."
    },
    "deprecated": {
      "type": "boolean",
      "description": "Whether the catalog marks it deprecated."
    },
    "config": {
      "type": [
        "string",
        "null"
      ],
      "description": "The config file that declares it, symlinks resolved; null when none does."
    },
    "installed": {
      "type": [
        "string",
        "null"
      ],
      "description": "The installed version; null when it is not installed."
    }
  },
  "required": [
    "package",
    "manager",
    "dependencies",
    "apps",
    "deprecated"
  ],
  "description": "Everything pkg knows about one package.",
  "title": "PackageInfo",
  "$schema": "https://json-schema.org/draft/2020-12/schema"
}
```

### `outdated`

List installed packages that have a newer version.

#### `pkg outdated`

List installed packages that have a newer version.

Lists every installed package and tool that `pkg update` would update, with the installed and the newest version, mise itself first. Homebrew formulae and casks come from `mise bootstrap packages upgrade --dry-run`, which refreshes Homebrew's metadata; App Store apps are compared with the App Store's current version; apt packages come from `apt-get --simulate` of the upgrade mise would run, which reads apt's package lists as they were last refreshed, since refreshing them needs root, and a warning says so; Flatpak apps and runtimes come from `flatpak remote-ls --updates` for their remote, with the newer version from the remote's AppStream data, or the installed and the new commit when that data names no newer version; tools come from `mise outdated --global`; mise's newest release comes from `mise version`, before mise's minimum release age, so `pkg update` can leave a very new mise release for later. Casks mise will not update, such as apps that update themselves, and a newer mise that a package manager installed are listed under `skipped` with the reason. Installed packages whose manager pkg cannot check, such as dnf, are named in a warning, and so is a manager or remote that could not answer. None of this needs root. The whole list is returned at once. Never changes anything.

- **Effect:** reads only
- **Requires:** `mise`, `network`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `PRECONDITION_FAILED`, `MISE_FAILED`, `INTERNAL`

Examples:

```sh
# See what update would update
pkg outdated
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "items": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/OutdatedPackage"
      }
    },
    "skipped": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/Skipped"
      },
      "description": "Packages mise will not update, with its reason."
    }
  },
  "required": [
    "items",
    "skipped"
  ],
  "description": "Every outdated package, never paged.",
  "title": "OutdatedReport",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "OutdatedPackage": {
      "type": "object",
      "properties": {
        "package": {
          "type": "string"
        },
        "installed": {
          "type": [
            "string",
            "null"
          ]
        },
        "latest": {
          "type": "string"
        }
      },
      "required": [
        "package",
        "latest"
      ]
    },
    "Skipped": {
      "type": "object",
      "properties": {
        "package": {
          "type": "string"
        },
        "reason": {
          "type": "string"
        }
      },
      "required": [
        "package",
        "reason"
      ]
    }
  }
}
```

### `update`

Update installed packages to their newest versions.

#### `pkg update`

Update installed packages to their newest versions.

Updates the named packages, or with none mise itself and then every installed package and global tool: `mise self-update`, then `mise bootstrap packages upgrade` for Homebrew, the App Store, and the other package managers, and `mise upgrade --global` for tools, which include pkg once pkg is handed to mise. A mise that a package manager installed is left to it and listed under `skipped`; when `mise self-update` fails, nothing else changes. Packages that are declared but not installed are left to `pkg sync`. The receipt lists each package whose installed version changed, mise first. --dry-run lists what would be updated, as `pkg outdated` does, and changes nothing. With text output on a terminal, pkg shows its progress as a live display on stderr; otherwise mise's progress lines go to stderr as they arrive.

- **Effect:** modifies installed software
- **Requires:** `mise`, `network`
- **Dry run:** yes
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `MISE_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<packages>` | package: `^([a-z0-9][a-z0-9-]*:)?\S+$` | no | — | Only these packages, such as `brew:wget` or `ripgrep`; everything when absent |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview updating everything
pkg update --dry-run
# Update one formula
pkg update brew:wget
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "updated": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/Updated"
      },
      "description": "Packages whose version changed (for `dry-run`: would change), mise first."
    },
    "skipped": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/Skipped"
      },
      "description": "What is left alone, with the reason: mise when a package manager installed it, and for\n`dry-run` the packages mise will not update."
    }
  },
  "required": [
    "status",
    "updated",
    "skipped"
  ],
  "description": "The outcome of `pkg update`.",
  "title": "UpdateReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "Updated": {
      "type": "object",
      "properties": {
        "package": {
          "type": "string"
        },
        "from": {
          "type": [
            "string",
            "null"
          ]
        },
        "to": {
          "type": [
            "string",
            "null"
          ]
        }
      },
      "required": [
        "package"
      ]
    },
    "Skipped": {
      "type": "object",
      "properties": {
        "package": {
          "type": "string"
        },
        "reason": {
          "type": "string"
        }
      },
      "required": [
        "package",
        "reason"
      ]
    }
  }
}
```

### `sync`

Install everything your mise config declares that is missing.

#### `pkg sync`

Install everything your mise config declares that is missing.

Brings this machine in line with the config's packages and tools: `mise bootstrap packages apply` installs every missing `[bootstrap.packages]` entry (and removes packages declared with `state = "absent"`, where the manager can), and `mise install` installs every missing global tool. Use it after pulling config changes made on another machine; unlike `mise bootstrap` it leaves dotfiles, services, and settings alone. Packages whose manager this machine lacks, such as `apt:` on macOS, are skipped. --dry-run lists what is missing and changes nothing. With text output on a terminal, pkg shows its progress as a live display on stderr; otherwise mise's progress lines go to stderr as they arrive.

- **Effect:** modifies installed software
- **Requires:** `mise`
- **Dry run:** yes
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `MISE_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# See what is missing
pkg sync --dry-run
# Install what is missing
pkg sync
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "installed": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Packages and tools that were missing and are now installed (for `dry-run`: are missing)."
    },
    "missing": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Packages still missing after the run; empty for `dry-run`."
    }
  },
  "required": [
    "status",
    "installed",
    "missing"
  ],
  "description": "The outcome of `pkg sync`.",
  "title": "SyncReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    }
  }
}
```

### `prune`

Uninstall Homebrew packages no config declares.

#### `pkg prune`

Uninstall Homebrew packages no config declares.

Runs `mise bootstrap packages prune` for formulae and casks: it uninstalls every formula that no config declares and no declared package needs, and every cask mise installed that no config declares. Casks that update themselves or run install scripts cannot be proven unchanged and are kept unless you pass --force, which removes the files mise recorded but not what the cask's own scripts created. Packages that `pkg remove` would otherwise take with it show up here first. --dry-run lists what would be uninstalled and changes nothing. With text output on a terminal, pkg shows its progress as a live display on stderr; otherwise mise's progress lines go to stderr as they arrive.

- **Effect:** modifies installed software
- **Requires:** `mise`
- **Dry run:** yes
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `MISE_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--force` | boolean | no | — | Also uninstall casks mise cannot prove are unchanged |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# See what a prune would uninstall
pkg prune --dry-run
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "uninstalled": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "What was uninstalled (for `dry-run`: would be), as `manager:name@version`."
    }
  },
  "required": [
    "status",
    "uninstalled"
  ],
  "description": "The outcome of `pkg prune`.",
  "title": "PruneReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    }
  }
}
```

### `where`

Print where a formula or tool is installed.

#### `pkg where`

Print where a formula or tool is installed.

Prints the directory an installed Homebrew formula (its `opt` path, such as /opt/homebrew/opt/wget, which keg-only formulae need on PATH by hand) or mise tool lives in, as `brew --prefix` and `mise where` do. Casks, App Store apps, and other managers' packages have no such directory and fail with INVALID_ARGUMENT; something not installed fails with MISE_FAILED. Never changes anything.

- **Effect:** reads only
- **Requires:** `mise`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `MISE_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<package>` | package: `^([a-z0-9][a-z0-9-]*:)?\S+$` | yes | — | The package: `brew:wget`, `brew-cask:firefox`, `mas:497799835`, `npm:prettier`, or a tool from mise's registry such as `ripgrep` |

Examples:

```sh
# Find wget's prefix
pkg where brew:wget
# Find jq's install directory
pkg where jq
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "package": {
      "type": "string"
    },
    "path": {
      "type": "string",
      "description": "The absolute directory."
    }
  },
  "required": [
    "package",
    "path"
  ],
  "title": "Location",
  "$schema": "https://json-schema.org/draft/2020-12/schema"
}
```

### `tap`

List, add, and remove Homebrew tap URLs.

#### `pkg tap list`

List the Homebrew tap URLs your mise config declares.

Lists `[bootstrap.brew.taps]` across the global config files: each tap with its Git URL and the file that declares it. mise finds a tap at `https://github.com/<owner>/homebrew-<name>` without an entry, so most taps are not listed. Never changes anything.

- **Effect:** reads only
- **Requires:** `mise`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `PRECONDITION_FAILED`, `MISE_FAILED`, `INTERNAL`

Examples:

```sh
# List tap URLs
pkg tap list
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "items": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/TapEntry"
      }
    }
  },
  "required": [
    "items"
  ],
  "description": "Every declared tap URL.",
  "title": "TapList",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "TapEntry": {
      "type": "object",
      "properties": {
        "tap": {
          "type": "string"
        },
        "url": {
          "type": "string"
        },
        "config": {
          "type": "string",
          "description": "The config file that declares it, symlinks resolved."
        }
      },
      "required": [
        "tap",
        "url",
        "config"
      ]
    }
  }
}
```

#### `pkg tap add`

Record where a Homebrew tap's Git repository lives.

Adds `"<owner>/<name>" = "<url>"` to `[bootstrap.brew.taps]` in the file mise writes packages to, with `mise bootstrap packages brew tap`. Only taps whose repository is not `https://github.com/<owner>/homebrew-<name>` need one, and only GitHub URLs are supported. Then install from it with `pkg install brew:<owner>/<name>/<formula>`. --dry-run shows the change without writing it.

- **Effect:** modifies your global mise config
- **Requires:** `mise`
- **Dry run:** yes
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `MISE_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<tap>` | string | yes | — | The tap, as `owner/name`, which packages name as `brew:owner/name/<formula>` |
| `<url>` | string | yes | — | The tap's GitHub repository URL |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview recording a tap's URL
pkg tap add acme/tools https://github.com/acme/brew-tools.git --dry-run
# Record a tap's URL
pkg tap add acme/tools https://github.com/acme/brew-tools.git
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "action": {
      "type": "string",
      "description": "`added` or `removed`; for `dry-run`, what would happen."
    },
    "tap": {
      "type": "string"
    },
    "url": {
      "type": [
        "string",
        "null"
      ]
    },
    "config": {
      "type": "string",
      "description": "The config file changed, symlinks resolved."
    }
  },
  "required": [
    "status",
    "action",
    "tap",
    "config"
  ],
  "description": "The outcome of `pkg tap add` and `pkg tap remove`.",
  "title": "TapReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    }
  }
}
```

#### `pkg tap remove`

Forget a Homebrew tap's URL.

Removes the tap's entry from `[bootstrap.brew.taps]` with `mise bootstrap packages brew untap`. Packages from the tap stay declared and installed; check `pkg list --manager brew` first. pkg edits only mise's write target, so a tap declared in another file fails with PRECONDITION_FAILED. --dry-run shows the change without writing it.

- **Effect:** modifies your global mise config
- **Requires:** `mise`
- **Dry run:** yes
- **Idempotent:** no
- **Errors:** `NOT_FOUND`, `PRECONDITION_FAILED`, `MISE_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<tap>` | string | yes | — | The tap, as `owner/name`, which packages name as `brew:owner/name/<formula>` |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview forgetting a tap
pkg tap remove acme/tools --dry-run
# Forget a tap
pkg tap remove acme/tools
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "action": {
      "type": "string",
      "description": "`added` or `removed`; for `dry-run`, what would happen."
    },
    "tap": {
      "type": "string"
    },
    "url": {
      "type": [
        "string",
        "null"
      ]
    },
    "config": {
      "type": "string",
      "description": "The config file changed, symlinks resolved."
    }
  },
  "required": [
    "status",
    "action",
    "tap",
    "config"
  ],
  "description": "The outcome of `pkg tap add` and `pkg tap remove`.",
  "title": "TapReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    }
  }
}
```

### `setup`

Install mise and get pkg ready on a machine with nothing to restore.

#### `pkg setup`

Install mise and get pkg ready on a machine with nothing to restore.

Gets a new Mac or Linux machine ready for `pkg install` when there is no configuration to restore (use `pkg bootstrap --from` for that). When pkg finds no mise (`PKG_MISE`, `mise` on PATH, `~/.local/bin/mise`), it runs mise's own installer (https://mise.run, or `PKG_MISE_INSTALLER`) for `~/.local/bin/mise`, and it refuses a mise older than 2026.11.9. When no global mise config exists, so nothing else will put mise's tools on PATH, it adds mise's shims directory to pkg's block in the startup file of your login shell (`~/.zshenv`, `~/.bashrc` and `~/.profile`, or fish's `conf.d/pkg.fish`) and prints the command that loads it now; --no-modify-path prints the line instead. Then it hands pkg to mise: it declares and installs `github:gotpkg/pkg` as `pkg install` would, unless a config declares it, and replaces the installer's `~/.local/bin/pkg` with a link to mise's shim, never with an older release. Its declaration creates a global config on a machine without one, which `pkg bootstrap --from` then refuses to link over. Running it again changes nothing already in place. Fails on Windows.

- **Effect:** modifies mise, shell startup files, and pkg's own installation
- **Requires:** `network`
- **Dry run:** yes
- **Idempotent:** yes
- **Errors:** `PRECONDITION_FAILED`, `UNAVAILABLE`, `MISE_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--no-modify-path` | boolean | no | — | Leave shell startup files alone and print the PATH line to add instead |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# See what setup would do
pkg setup --dry-run
# Install mise and hand pkg to it
pkg setup
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "mise": {
      "$ref": "#/$defs/MiseSetup"
    },
    "path": {
      "anyOf": [
        {
          "$ref": "#/$defs/PathChange"
        },
        {
          "type": "null"
        }
      ],
      "description": "What pkg did to put mise's shims on `PATH`; null when nothing was needed, because a\nconfiguration exists or the shims are on `PATH` already."
    },
    "handoff": {
      "$ref": "#/$defs/Handoff"
    }
  },
  "required": [
    "status",
    "mise",
    "handoff"
  ],
  "description": "The outcome of `pkg setup`.",
  "title": "SetupReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "MiseSetup": {
      "type": "object",
      "properties": {
        "program": {
          "type": "string",
          "description": "The executable."
        },
        "version": {
          "type": [
            "string",
            "null"
          ],
          "description": "Its version; null in a dry run that would install it."
        },
        "action": {
          "$ref": "#/$defs/MiseAction",
          "description": "`found` when pkg used the mise it found, `installed` when it ran mise's installer (for\n`dry-run`: would run)."
        }
      },
      "required": [
        "program",
        "action"
      ],
      "description": "The mise `setup` and `bootstrap` use."
    },
    "MiseAction": {
      "type": "string",
      "enum": [
        "found",
        "installed"
      ]
    },
    "PathChange": {
      "type": "object",
      "properties": {
        "action": {
          "$ref": "#/$defs/PathAction",
          "description": "`added` when pkg wrote its block, `unchanged` when the block already had the shims, and\n`printed` when the line is for you to add (another shell, a linked startup file, or\n`--no-modify-path`)."
        },
        "directory": {
          "type": "string",
          "description": "mise's shims directory."
        },
        "files": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "The startup files pkg's block is in."
        },
        "line": {
          "type": "string",
          "description": "The line that puts `~/.local/bin` and the shims first on `PATH`."
        },
        "load": {
          "type": [
            "string",
            "null"
          ],
          "description": "The command that loads the change in the current terminal, when a file changed."
        }
      },
      "required": [
        "action",
        "directory",
        "files",
        "line"
      ],
      "description": "What `setup` did about mise's shims being on `PATH`."
    },
    "PathAction": {
      "type": "string",
      "enum": [
        "added",
        "unchanged",
        "printed"
      ]
    },
    "Handoff": {
      "type": "object",
      "properties": {
        "declaration": {
          "$ref": "#/$defs/Declaration",
          "description": "`added` when pkg declared `github:gotpkg/pkg`, `existing` when a config already did."
        },
        "config": {
          "type": [
            "string",
            "null"
          ],
          "description": "The config file that declares it, or for `dry-run` the one it would go to; null when mise\nis not installed yet."
        },
        "version": {
          "type": [
            "string",
            "null"
          ],
          "description": "The version of pkg mise runs; null when it is not known."
        },
        "link": {
          "$ref": "#/$defs/Link",
          "description": "What happened to `~/.local/bin/pkg`: `linked` (replaced by a link to mise's shim),\n`already-linked`, `kept` (see `reason`), or `none` (nothing there)."
        },
        "path": {
          "type": "string",
          "description": "`~/.local/bin/pkg`."
        },
        "reason": {
          "type": [
            "string",
            "null"
          ],
          "description": "Why `~/.local/bin/pkg` was kept."
        },
        "others": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Other pkg executables on `PATH`, which a shell may run instead."
        }
      },
      "required": [
        "declaration",
        "link",
        "path",
        "others"
      ],
      "description": "What happened when pkg was handed to mise."
    },
    "Declaration": {
      "type": "string",
      "enum": [
        "added",
        "existing"
      ]
    },
    "Link": {
      "type": "string",
      "enum": [
        "linked",
        "already-linked",
        "kept",
        "none"
      ]
    }
  }
}
```

### `bootstrap`

Restore a machine from your mise configuration.

#### `pkg bootstrap`

Restore a machine from your mise configuration with mise bootstrap.

Runs `mise bootstrap`, which applies everything a configuration declares: packages, tools, dotfiles, settings, services, hooks, and the `bootstrap` task. Name a dotfiles repository with --from <url> --directory <checkout> --config-dir <directory>: mise clones it (or reuses a checkout whose origin is <url>) and links its global config directory, normally `~/.config/mise`, to <config-dir> inside the checkout; pkg refuses before changing anything when that directory already holds another configuration. Name one existing config file with --config, applied with the global configuration. With no source it applies the global configuration, as every run after the first does. --env selects configuration environments, --save-env makes them the default, and --update pulls new commits and refreshes package metadata first; pkg never prunes, forces, or answers for you. When mise is missing it is installed first, as `pkg setup` does. Startup files that hold only the installer's PATH block are moved aside while mise runs and put back where the configuration deployed nothing. With text output in a terminal, mise and the programs it runs may ask you for passwords and answers there; with --output json or without a terminal nothing waits, and a step that needs you fails. A successful run hands pkg to mise. A configuration can run any command, so name only one you have reviewed. --dry-run runs `mise bootstrap --dry-run`, without the `files` part when a templated `[bootstrap.files]` entry could run a command, and changes nothing. Fails on Windows.

- **Effect:** modifies the whole machine as the configuration declares it, and pkg's own installation
- **Requires:** `network`
- **Dry run:** yes
- **Idempotent:** no
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAVAILABLE`, `MISE_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--from <string>` | string | no | — | A dotfiles repository's Git URL; needs --directory and --config-dir |
| `--directory <string>` | string | no | — | Where the repository's checkout is or goes, such as ~/.dotfiles |
| `--config-dir <string>` | string | no | — | The checkout's directory that holds your global mise config, such as `mise` (`.` for the root) |
| `--config <string>` | string | no | — | One existing mise config file to apply with the global configuration |
| `--env <string>` | string, repeatable | no | — | A configuration environment to select, such as `work`; repeatable |
| `--save-env` | boolean | no | — | Make the --env selection the default for later runs |
| `--update` | boolean | no | — | Pull new commits and refresh package metadata first |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview applying your global configuration
pkg bootstrap --dry-run
# Apply your global configuration
pkg bootstrap
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "mise": {
      "$ref": "#/$defs/MiseSetup"
    },
    "source": {
      "$ref": "#/$defs/SourceReport"
    },
    "configDir": {
      "type": "string",
      "description": "mise's global configuration directory, which `--from` links into the checkout."
    },
    "environments": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "The configuration environments selected."
    },
    "startupFiles": {
      "$ref": "#/$defs/StartupFiles"
    },
    "notPreviewed": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "For `dry-run`, what the preview leaves out, and why."
    },
    "followUp": {
      "type": [
        "array",
        "null"
      ],
      "items": {
        "type": "string"
      },
      "description": "The follow-up work mise listed; null when mise wrote to the terminal instead."
    },
    "handoff": {
      "anyOf": [
        {
          "$ref": "#/$defs/Handoff"
        },
        {
          "type": "null"
        }
      ],
      "description": "What happened when pkg was handed to mise; null in a dry run from a repository, whose\nconfiguration does not exist yet."
    }
  },
  "required": [
    "status",
    "mise",
    "source",
    "configDir",
    "environments",
    "startupFiles",
    "notPreviewed"
  ],
  "description": "The outcome of `pkg bootstrap`.",
  "title": "BootstrapReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "MiseSetup": {
      "type": "object",
      "properties": {
        "program": {
          "type": "string",
          "description": "The executable."
        },
        "version": {
          "type": [
            "string",
            "null"
          ],
          "description": "Its version; null in a dry run that would install it."
        },
        "action": {
          "$ref": "#/$defs/MiseAction",
          "description": "`found` when pkg used the mise it found, `installed` when it ran mise's installer (for\n`dry-run`: would run)."
        }
      },
      "required": [
        "program",
        "action"
      ],
      "description": "The mise `setup` and `bootstrap` use."
    },
    "MiseAction": {
      "type": "string",
      "enum": [
        "found",
        "installed"
      ]
    },
    "SourceReport": {
      "type": "object",
      "properties": {
        "kind": {
          "$ref": "#/$defs/SourceKind",
          "description": "`global`, `repository`, or `config`."
        },
        "url": {
          "type": [
            "string",
            "null"
          ],
          "description": "The repository's URL."
        },
        "directory": {
          "type": [
            "string",
            "null"
          ],
          "description": "The checkout."
        },
        "configDir": {
          "type": [
            "string",
            "null"
          ],
          "description": "The checkout's directory that is the global configuration."
        },
        "config": {
          "type": [
            "string",
            "null"
          ],
          "description": "The config file applied with the global configuration."
        }
      },
      "required": [
        "kind"
      ],
      "description": "The configuration bootstrap applied."
    },
    "SourceKind": {
      "type": "string",
      "enum": [
        "global",
        "repository",
        "config"
      ]
    },
    "StartupFiles": {
      "type": "object",
      "properties": {
        "movedAside": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "The files pkg deleted before mise applied the configuration (for `dry-run`: would delete)."
        },
        "restored": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "The ones pkg wrote back because the configuration deployed nothing there."
        }
      },
      "required": [
        "movedAside",
        "restored"
      ],
      "description": "Startup files that held nothing but pkg's `PATH` block."
    },
    "Handoff": {
      "type": "object",
      "properties": {
        "declaration": {
          "$ref": "#/$defs/Declaration",
          "description": "`added` when pkg declared `github:gotpkg/pkg`, `existing` when a config already did."
        },
        "config": {
          "type": [
            "string",
            "null"
          ],
          "description": "The config file that declares it, or for `dry-run` the one it would go to; null when mise\nis not installed yet."
        },
        "version": {
          "type": [
            "string",
            "null"
          ],
          "description": "The version of pkg mise runs; null when it is not known."
        },
        "link": {
          "$ref": "#/$defs/Link",
          "description": "What happened to `~/.local/bin/pkg`: `linked` (replaced by a link to mise's shim),\n`already-linked`, `kept` (see `reason`), or `none` (nothing there)."
        },
        "path": {
          "type": "string",
          "description": "`~/.local/bin/pkg`."
        },
        "reason": {
          "type": [
            "string",
            "null"
          ],
          "description": "Why `~/.local/bin/pkg` was kept."
        },
        "others": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Other pkg executables on `PATH`, which a shell may run instead."
        }
      },
      "required": [
        "declaration",
        "link",
        "path",
        "others"
      ],
      "description": "What happened when pkg was handed to mise."
    },
    "Declaration": {
      "type": "string",
      "enum": [
        "added",
        "existing"
      ]
    },
    "Link": {
      "type": "string",
      "enum": [
        "linked",
        "already-linked",
        "kept",
        "none"
      ]
    }
  }
}
```

### `shims`

Write shims that point other package managers' global installs at pkg.

#### `pkg shims install`

Write shims that point other package managers' global installs at pkg.

Writes one small executable per package manager mise can drive into the shim directory (`$XDG_DATA_HOME/pkg/shims`, `~/.local/share/pkg/shims` by default, `%LOCALAPPDATA%\pkg\shims` on Windows), each marked `pkg-shim`: `npm`, `pip`, `cargo`, `mise` and the other tool managers everywhere, and `brew`, `apt`, `winget` and the rest on the systems mise runs them on. With the directory first on PATH, a global install through one runs nothing and names the `pkg` command that does it; everything else runs the real tool. Replaces only files that carry the marker; when another file has a shim's name it writes nothing and fails with PRECONDITION_FAILED, naming the files. Never edits a startup file: when the directory is not on PATH it reports the line that puts it there. --dry-run shows what would be written.

- **Effect:** modifies the shim directory
- **Requires:** nothing beyond `pkg`
- **Dry run:** yes
- **Idempotent:** yes
- **Errors:** `PRECONDITION_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview the shims
pkg shims install --dry-run
# Write the shims
pkg shims install
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "action": {
      "type": "string",
      "description": "`installed` or `removed`."
    },
    "directory": {
      "type": "string"
    },
    "shims": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/ShimChange"
      }
    },
    "onPath": {
      "type": "boolean",
      "description": "Whether the shim directory is on the current PATH."
    },
    "pathLine": {
      "type": [
        "string",
        "null"
      ],
      "description": "The line that puts the directory first on PATH, when it is not there. Never set by `remove`."
    }
  },
  "required": [
    "status",
    "action",
    "directory",
    "shims",
    "onPath"
  ],
  "description": "What `shims install` and `shims remove` did, or would do with `--dry-run`.",
  "title": "ShimsReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "ShimChange": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string"
        },
        "file": {
          "type": "string"
        },
        "change": {
          "type": "string",
          "description": "`created`, `updated`, `unchanged` or `removed`."
        }
      },
      "required": [
        "name",
        "file",
        "change"
      ]
    }
  }
}
```

#### `pkg shims remove`

Delete the shims.

Deletes every file in the shim directory that carries the `pkg-shim` marker, then the directory when nothing else is in it. Leaves other files alone. Does not touch the line that puts the directory on PATH. --dry-run lists what would be deleted.

- **Effect:** modifies the shim directory
- **Requires:** nothing beyond `pkg`
- **Dry run:** yes
- **Idempotent:** yes
- **Errors:** `PRECONDITION_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview deleting the shims
pkg shims remove --dry-run
# Delete the shims
pkg shims remove
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "action": {
      "type": "string",
      "description": "`installed` or `removed`."
    },
    "directory": {
      "type": "string"
    },
    "shims": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/ShimChange"
      }
    },
    "onPath": {
      "type": "boolean",
      "description": "Whether the shim directory is on the current PATH."
    },
    "pathLine": {
      "type": [
        "string",
        "null"
      ],
      "description": "The line that puts the directory first on PATH, when it is not there. Never set by `remove`."
    }
  },
  "required": [
    "status",
    "action",
    "directory",
    "shims",
    "onPath"
  ],
  "description": "What `shims install` and `shims remove` did, or would do with `--dry-run`.",
  "title": "ShimsReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "ShimChange": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string"
        },
        "file": {
          "type": "string"
        },
        "change": {
          "type": "string",
          "description": "`created`, `updated`, `unchanged` or `removed`."
        }
      },
      "required": [
        "name",
        "file",
        "change"
      ]
    }
  }
}
```

#### `pkg shims list`

Show the shims, whether the directory is on PATH, and what each name runs.

For each shim of this system: whether it is installed and what its name resolves to on the current PATH: the shim, another executable that comes first (its path), or nothing. Reports whether the shim directory is on PATH and, when it is not, the line that puts it first, for the shell named by $SHELL (bash, zsh or fish) or for PowerShell on Windows. Never changes anything.

- **Effect:** reads only
- **Requires:** nothing beyond `pkg`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `PRECONDITION_FAILED`, `INTERNAL`

Examples:

```sh
# List the shims
pkg shims list
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "directory": {
      "type": "string"
    },
    "onPath": {
      "type": "boolean"
    },
    "pathLine": {
      "type": [
        "string",
        "null"
      ],
      "description": "The line that puts the directory first on PATH, when it is not there."
    },
    "shims": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/ListedShim"
      }
    }
  },
  "required": [
    "directory",
    "onPath",
    "shims"
  ],
  "description": "The shims of this system and what each runs.",
  "title": "ShimsList",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ListedShim": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string"
        },
        "file": {
          "type": "string"
        },
        "installed": {
          "type": "boolean"
        },
        "resolvesTo": {
          "$ref": "#/$defs/ResolvesTo"
        }
      },
      "required": [
        "name",
        "file",
        "installed",
        "resolvesTo"
      ]
    },
    "ResolvesTo": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "description": "`shim`, `other` (another executable comes first) or `none`."
        },
        "path": {
          "type": [
            "string",
            "null"
          ],
          "description": "The other executable's path."
        }
      },
      "required": [
        "kind"
      ]
    }
  }
}
```

#### `pkg shims run`

What every shim calls: refuse a global install or run the real tool.

Called by each shim as `pkg shims run <tool> -- <arguments>`. When the arguments are a global install or removal that `pkg` does, fails with INVALID_ARGUMENT (exit status 2), naming the `pkg` command to run instead. Otherwise runs the first executable called <tool> on PATH that is not a shim, with the same arguments, byte for byte, and its exit status, and writes nothing of its own. Everything after `--` is the tool's, `--output` included. When there is none, says so and exits 127. The `mise` shim runs the real mise without the shim directory on PATH, except for `exec`, `x`, `run`, `r`, `watch` and `w`.

- **Effect:** runs the real package manager
- **Requires:** nothing beyond `pkg`
- **Dry run:** no
- **Idempotent:** no
- **Errors:** `INVALID_ARGUMENT`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<tool>` | string | yes | — | The shim's name: `npm`, `brew`, `apt`, ... |
| `<arguments>` | string, repeatable | no | — | The tool's arguments, after `--` |

Examples:

```sh
# What a shim does with a global npm install
pkg shims run npm -- install -g prettier
```

Result schema:

```json
{
  "type": "object",
  "description": "`shims run` writes no result of its own: it refuses, or becomes the real tool.",
  "title": "NoResult",
  "$schema": "https://json-schema.org/draft/2020-12/schema"
}
```

### `server`

Publish iOS apps to your pkg server and manage who can install them.

#### `pkg server login`

Log in to a server through your browser and make it the default.

Reads the server's sign-in details (`GET /api/server`), checks that it speaks server protocol 1, and opens its sign-in page in your browser (`BROWSER`, else the system's opener; the address is also printed on stderr). After you sign in and allow access, pkg keeps the login in your system's credential store (the macOS Keychain, the Windows Credential Manager, or the Secret Service on Linux) and the server's address and your account in `servers.json` in pkg's configuration directory, never a credential. The server becomes the default for `pkg server` commands. Waits up to five minutes. Without a usable credential store it fails with PRECONDITION_FAILED: set PKG_SERVER_TOKEN instead. Plain `http://` works only for this machine. --dry-run checks the address, the server, the credential store, and the browser, and opens and saves nothing.

- **Effect:** modifies your server login and pkg's server connections
- **Requires:** `server`
- **Dry run:** yes
- **Idempotent:** no
- **Errors:** `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<url>` | string | yes | — | The server's address, such as `https://pkg.example.com` |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Check that pkg can log in to a server
pkg server login https://server.example.com --dry-run
# Log in to a server
pkg server login https://server.example.com
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "server": {
      "type": "string",
      "description": "The server's origin."
    },
    "account": {
      "anyOf": [
        {
          "$ref": "#/$defs/ServerAccount"
        },
        {
          "type": "null"
        }
      ],
      "description": "The account that signed in; null in a dry run."
    },
    "default": {
      "type": "boolean",
      "description": "Whether the server is (or would become) the default for commands that name none."
    },
    "config": {
      "type": "string",
      "description": "Where the connection is saved, without credentials."
    },
    "credentialStore": {
      "type": "string",
      "description": "Where the tokens are kept, such as \"the macOS Keychain\"."
    },
    "browser": {
      "type": [
        "string",
        "null"
      ],
      "description": "The program that opens the sign-in page; null when none was found, in which case the\naddress must be opened by hand."
    }
  },
  "required": [
    "status",
    "server",
    "default",
    "config",
    "credentialStore"
  ],
  "description": "What logging in did, or would do.",
  "title": "LoginReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "ServerAccount": {
      "type": "object",
      "properties": {
        "email": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "role": {
          "type": "string",
          "description": "`member` or `administrator`; other values may appear."
        }
      },
      "required": [
        "email",
        "name",
        "role"
      ]
    }
  }
}
```

#### `pkg server logout`

Revoke pkg's login to a server and forget it.

Asks the server to revoke pkg's login, then deletes the login from your credential store and the connection from `servers.json`, even when the server cannot be reached or refuses; the receipt then says the revocation is unconfirmed rather than claiming it. Logging out of the default server leaves no default. NOT_FOUND when pkg has no login for the server. --dry-run reports what it would delete and revokes nothing.

- **Effect:** modifies your server login and pkg's server connections
- **Requires:** `server`
- **Dry run:** yes
- **Idempotent:** no
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview logging out
pkg server logout --dry-run
# Log out of the default server
pkg server logout
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "server": {
      "type": "string"
    },
    "revocation": {
      "type": "string",
      "description": "Whether the server confirmed it revoked the login: `revoked`, `unconfirmed` (it could not\nbe reached or refused; the local login is deleted anyway), `not-attempted` (a dry run, or\nno saved tokens)."
    },
    "revocationProblem": {
      "type": [
        "string",
        "null"
      ],
      "description": "Why the revocation is unconfirmed."
    },
    "secretDeleted": {
      "type": "boolean",
      "description": "Whether tokens were deleted from the credential store."
    },
    "connectionRemoved": {
      "type": "boolean",
      "description": "Whether the connection was removed from `servers.json`."
    },
    "config": {
      "type": "string"
    }
  },
  "required": [
    "status",
    "server",
    "revocation",
    "secretDeleted",
    "connectionRemoved",
    "config"
  ],
  "description": "What logging out did, or would do.",
  "title": "LogoutReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    }
  }
}
```

#### `pkg server list`

List the server's apps.

Lists one page of the server's apps by name: each app's bundle identifier, signing team, and current build. Pass --limit and --cursor to page through the rest. Never changes anything.

- **Effect:** reads only
- **Requires:** `server`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--limit <integer>` | integer, 1–100 | no | `50` | The most entries on the page |
| `--cursor <string>` | string | no | — | Resume after a previous page: the nextCursor it returned |

Examples:

```sh
# List the default server's apps
pkg server list
# List another server's apps
pkg server list --server https://server.example.com
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "server": {
      "type": "string",
      "description": "The server's origin."
    },
    "items": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/ServerApp"
      }
    },
    "hasMore": {
      "type": "boolean",
      "description": "Whether more apps follow this page."
    },
    "nextCursor": {
      "type": [
        "string",
        "null"
      ],
      "description": "Pass as `--cursor` for the next page; null on the last one."
    }
  },
  "required": [
    "server",
    "items",
    "hasMore"
  ],
  "description": "One page of the server's apps.",
  "title": "ServerApps",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ServerApp": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "description": "The server's stable app ID."
        },
        "name": {
          "type": "string"
        },
        "bundleId": {
          "type": "string"
        },
        "teamId": {
          "type": "string",
          "description": "The Apple developer team that signs it."
        },
        "description": {
          "type": [
            "string",
            "null"
          ]
        },
        "current": {
          "anyOf": [
            {
              "$ref": "#/$defs/ServerRelease"
            },
            {
              "type": "null"
            }
          ],
          "description": "The build members are offered; null when none is selected."
        },
        "newestRelease": {
          "anyOf": [
            {
              "$ref": "#/$defs/ReleaseNumbers"
            },
            {
              "type": "null"
            }
          ],
          "description": "The newest version and build ever published, withdrawn ones included."
        }
      },
      "required": [
        "id",
        "name",
        "bundleId",
        "teamId"
      ]
    },
    "ServerRelease": {
      "type": "object",
      "properties": {
        "artifactId": {
          "type": "string"
        },
        "version": {
          "type": "string"
        },
        "build": {
          "type": "string"
        },
        "current": {
          "type": "boolean",
          "description": "Whether this is the app's current build."
        },
        "state": {
          "type": "string",
          "description": "`available`, `withdrawn`, or `expired`; other values may appear."
        },
        "signingMode": {
          "type": "string",
          "description": "`development` or `ad-hoc`; other values may appear."
        },
        "minimumOS": {
          "type": "string"
        },
        "supportedDevices": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Device families: `iphone`, `ipad`."
        },
        "size": {
          "type": "integer",
          "format": "uint64",
          "minimum": 0,
          "description": "The IPA's size in bytes."
        },
        "sha256": {
          "type": "string"
        },
        "publishedAt": {
          "type": "string",
          "description": "RFC 3339."
        },
        "profileExpiresAt": {
          "type": "string",
          "description": "When its provisioning profile expires, RFC 3339."
        },
        "withdrawnAt": {
          "type": [
            "string",
            "null"
          ]
        },
        "notes": {
          "type": "string"
        },
        "compatibility": {
          "$ref": "#/$defs/Compatibility"
        },
        "compatibilityChanges": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/CompatibilityChange"
          },
          "description": "How its compatibility entitlements differ from the build it replaced as current."
        },
        "provisionedDevices": {
          "type": [
            "array",
            "null"
          ],
          "items": {
            "type": "string"
          },
          "description": "The device identifiers its profile covers; only administrators see them, null otherwise."
        }
      },
      "required": [
        "artifactId",
        "version",
        "build",
        "current",
        "state",
        "signingMode",
        "minimumOS",
        "supportedDevices",
        "size",
        "sha256",
        "publishedAt",
        "profileExpiresAt",
        "notes",
        "compatibility",
        "compatibilityChanges"
      ],
      "description": "One immutable build of an app."
    },
    "Compatibility": {
      "type": "object",
      "properties": {
        "icloudContainers": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "icloudEnvironment": {
          "type": [
            "string",
            "null"
          ],
          "description": "`Development` or `Production`; null when the app does not use iCloud."
        },
        "apsEnvironment": {
          "type": [
            "string",
            "null"
          ],
          "description": "The push environment: `development` or `production`."
        },
        "appGroups": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "keychainAccessGroups": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "associatedDomains": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "icloudContainers",
        "appGroups",
        "keychainAccessGroups",
        "associatedDomains"
      ],
      "description": "The entitlements whose change between builds can cut an installed copy off from its data."
    },
    "CompatibilityChange": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "description": "`icloud-containers`, `icloud-environment`, `aps-environment`, `app-groups`,\n`keychain-access-groups`, or `associated-domains`; other values may appear."
        },
        "previous": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "current": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "kind",
        "previous",
        "current"
      ]
    },
    "ReleaseNumbers": {
      "type": "object",
      "properties": {
        "version": {
          "type": "string"
        },
        "build": {
          "type": "string"
        }
      },
      "required": [
        "version",
        "build"
      ]
    }
  }
}
```

#### `pkg server info`

Describe one app and its releases.

Describes an app, named by the server's app ID or its bundle identifier, and one page of its releases, newest first: version and build, whether each is current, available, withdrawn, or expired, signing mode, minimum iOS version, size, digest, provisioning-profile expiry, release notes, and the entitlements that matter for compatibility. Administrators also see the device identifiers each build's profile covers. A bundle identifier that apps of several teams use fails with INVALID_ARGUMENT and lists their IDs. Never changes anything.

- **Effect:** reads only
- **Requires:** `server`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<app>` | string | yes | — | The app: the server's app ID, or its bundle identifier such as `com.example.boxie` |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--limit <integer>` | integer, 1–100 | no | `50` | The most entries on the page |
| `--cursor <string>` | string | no | — | Resume after a previous page: the nextCursor it returned |

Examples:

```sh
# Describe an app by its bundle identifier
pkg server info com.example.boxie
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "server": {
      "type": "string"
    },
    "app": {
      "$ref": "#/$defs/ServerApp"
    },
    "releases": {
      "$ref": "#/$defs/ServerReleases"
    }
  },
  "required": [
    "server",
    "app",
    "releases"
  ],
  "description": "One app and a page of its releases, newest first.",
  "title": "ServerAppDetails",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ServerApp": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "description": "The server's stable app ID."
        },
        "name": {
          "type": "string"
        },
        "bundleId": {
          "type": "string"
        },
        "teamId": {
          "type": "string",
          "description": "The Apple developer team that signs it."
        },
        "description": {
          "type": [
            "string",
            "null"
          ]
        },
        "current": {
          "anyOf": [
            {
              "$ref": "#/$defs/ServerRelease"
            },
            {
              "type": "null"
            }
          ],
          "description": "The build members are offered; null when none is selected."
        },
        "newestRelease": {
          "anyOf": [
            {
              "$ref": "#/$defs/ReleaseNumbers"
            },
            {
              "type": "null"
            }
          ],
          "description": "The newest version and build ever published, withdrawn ones included."
        }
      },
      "required": [
        "id",
        "name",
        "bundleId",
        "teamId"
      ]
    },
    "ServerRelease": {
      "type": "object",
      "properties": {
        "artifactId": {
          "type": "string"
        },
        "version": {
          "type": "string"
        },
        "build": {
          "type": "string"
        },
        "current": {
          "type": "boolean",
          "description": "Whether this is the app's current build."
        },
        "state": {
          "type": "string",
          "description": "`available`, `withdrawn`, or `expired`; other values may appear."
        },
        "signingMode": {
          "type": "string",
          "description": "`development` or `ad-hoc`; other values may appear."
        },
        "minimumOS": {
          "type": "string"
        },
        "supportedDevices": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Device families: `iphone`, `ipad`."
        },
        "size": {
          "type": "integer",
          "format": "uint64",
          "minimum": 0,
          "description": "The IPA's size in bytes."
        },
        "sha256": {
          "type": "string"
        },
        "publishedAt": {
          "type": "string",
          "description": "RFC 3339."
        },
        "profileExpiresAt": {
          "type": "string",
          "description": "When its provisioning profile expires, RFC 3339."
        },
        "withdrawnAt": {
          "type": [
            "string",
            "null"
          ]
        },
        "notes": {
          "type": "string"
        },
        "compatibility": {
          "$ref": "#/$defs/Compatibility"
        },
        "compatibilityChanges": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/CompatibilityChange"
          },
          "description": "How its compatibility entitlements differ from the build it replaced as current."
        },
        "provisionedDevices": {
          "type": [
            "array",
            "null"
          ],
          "items": {
            "type": "string"
          },
          "description": "The device identifiers its profile covers; only administrators see them, null otherwise."
        }
      },
      "required": [
        "artifactId",
        "version",
        "build",
        "current",
        "state",
        "signingMode",
        "minimumOS",
        "supportedDevices",
        "size",
        "sha256",
        "publishedAt",
        "profileExpiresAt",
        "notes",
        "compatibility",
        "compatibilityChanges"
      ],
      "description": "One immutable build of an app."
    },
    "Compatibility": {
      "type": "object",
      "properties": {
        "icloudContainers": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "icloudEnvironment": {
          "type": [
            "string",
            "null"
          ],
          "description": "`Development` or `Production`; null when the app does not use iCloud."
        },
        "apsEnvironment": {
          "type": [
            "string",
            "null"
          ],
          "description": "The push environment: `development` or `production`."
        },
        "appGroups": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "keychainAccessGroups": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "associatedDomains": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "icloudContainers",
        "appGroups",
        "keychainAccessGroups",
        "associatedDomains"
      ],
      "description": "The entitlements whose change between builds can cut an installed copy off from its data."
    },
    "CompatibilityChange": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "description": "`icloud-containers`, `icloud-environment`, `aps-environment`, `app-groups`,\n`keychain-access-groups`, or `associated-domains`; other values may appear."
        },
        "previous": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "current": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "kind",
        "previous",
        "current"
      ]
    },
    "ReleaseNumbers": {
      "type": "object",
      "properties": {
        "version": {
          "type": "string"
        },
        "build": {
          "type": "string"
        }
      },
      "required": [
        "version",
        "build"
      ]
    },
    "ServerReleases": {
      "type": "object",
      "properties": {
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/ServerRelease"
          }
        },
        "hasMore": {
          "type": "boolean"
        },
        "nextCursor": {
          "type": [
            "string",
            "null"
          ],
          "description": "Pass as `--cursor` for the next page; null on the last one."
        }
      },
      "required": [
        "items",
        "hasMore"
      ]
    }
  }
}
```

#### `pkg server members`

List who may join the server.

Lists one page of the server's allow list: each address with its state (`invited`, `active`, or `disabled`), its role (`member` or `administrator`), the account's name once it has joined, when an outstanding invitation expires, and the custom groups it belongs to. Administrators only; others get PERMISSION_DENIED. Never changes anything.

- **Effect:** reads only
- **Requires:** `server`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--limit <integer>` | integer, 1–100 | no | `50` | The most entries on the page |
| `--cursor <string>` | string | no | — | Resume after a previous page: the nextCursor it returned |

Examples:

```sh
# List the allow list
pkg server members
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "server": {
      "type": "string"
    },
    "items": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/ServerMember"
      }
    },
    "hasMore": {
      "type": "boolean"
    },
    "nextCursor": {
      "type": [
        "string",
        "null"
      ],
      "description": "Pass as `--cursor` for the next page; null on the last one."
    }
  },
  "required": [
    "server",
    "items",
    "hasMore"
  ],
  "description": "One page of the allow list.",
  "title": "ServerMembers",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ServerMember": {
      "type": "object",
      "properties": {
        "email": {
          "type": "string"
        },
        "state": {
          "type": "string",
          "description": "`invited`, `active`, or `disabled`; other values may appear."
        },
        "role": {
          "type": "string",
          "description": "`member` or `administrator`; other values may appear."
        },
        "memberId": {
          "type": [
            "string",
            "null"
          ],
          "description": "The account's stable ID once the address has joined."
        },
        "name": {
          "type": [
            "string",
            "null"
          ],
          "description": "The account's display name once the address has joined."
        },
        "invitationExpiresAt": {
          "type": [
            "string",
            "null"
          ],
          "description": "When the newest invitation link stops working; null when none is outstanding."
        },
        "addedAt": {
          "type": "string"
        },
        "groups": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/GroupReference"
          },
          "description": "The custom groups listing the address; every invited or active address also belongs to\nAll members, which is not listed."
        }
      },
      "required": [
        "email",
        "state",
        "role",
        "addedAt",
        "groups"
      ]
    },
    "GroupReference": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "builtIn": {
          "type": "boolean",
          "description": "Whether this is All members, the built-in group of every invited or active address."
        }
      },
      "required": [
        "id",
        "name",
        "builtIn"
      ],
      "description": "A group, named."
    }
  }
}
```

#### `pkg server members add`

Allow an address to join the server and invite it.

Adds the address to the allow list and emails it an invitation that works once, for 7 days, and only for that address; an address that is already listed gets a new invitation, which makes the earlier link stop working. --admin makes it an administrator. --print-link sends no email and prints the invitation link instead, to deliver another way: anyone holding it can join as that address, so pkg prints it only then. --group, repeatable, also adds the address to those custom groups in the same change, so its access is in place before it joins; it keeps the groups it already has. NOT_FOUND for a group the server does not have, and CONFLICT for All members, which every invited or active address belongs to. The receipt says whether the email was sent and lists the address's custom groups. Administrators only. --dry-run reads the allow list, and the groups with --group, reports what would happen, and sends nothing.

- **Effect:** modifies the server's allow list, and sends an invitation
- **Requires:** `server`
- **Dry run:** yes
- **Idempotent:** no
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `CONFLICT`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<email>` | string | yes | — | The email address, matched without regard to case or surrounding spaces |
| `--admin` | boolean | no | — | Make the address an administrator, who publishes and manages members |
| `--print-link` | boolean | no | — | Send no email and print the invitation link, which lets whoever holds it join as this address |
| `--group <string>` | string, repeatable | no | — | Also add the address to this custom group, by ID or name; repeat for several |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview inviting someone
pkg server members add sam@example.com --dry-run
# Invite someone by email
pkg server members add sam@example.com
# Invite an administrator and print the link to send yourself
pkg server members add alex@example.com --admin --print-link
# Invite someone straight into a group
pkg server members add jo@example.com --group Family
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "server": {
      "type": "string"
    },
    "email": {
      "type": "string"
    },
    "role": {
      "type": "string",
      "description": "The address's role afterwards."
    },
    "outcome": {
      "type": "string",
      "description": "`added` (newly invited), `invited-again` (a new invitation replaced the old one), or\n`already-active` (an account exists; no invitation); other values may appear."
    },
    "delivery": {
      "type": "string",
      "description": "`email` or `link`."
    },
    "emailSent": {
      "type": "boolean",
      "description": "Whether the invitation email was accepted for delivery; false in a dry run."
    },
    "emailFailure": {
      "type": [
        "string",
        "null"
      ],
      "description": "Why the requested email could not be sent."
    },
    "invitationUrl": {
      "type": [
        "string",
        "null"
      ],
      "description": "The invitation link, only with `print_link` and not in a dry run. Anyone holding it can\njoin as this address until it is used, expires, or is replaced."
    },
    "groups": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/GroupReference"
      },
      "description": "The custom groups listing the address afterwards."
    }
  },
  "required": [
    "status",
    "server",
    "email",
    "role",
    "outcome",
    "delivery",
    "emailSent",
    "groups"
  ],
  "description": "What adding an address did, or would do.",
  "title": "MemberAddReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "GroupReference": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "builtIn": {
          "type": "boolean",
          "description": "Whether this is All members, the built-in group of every invited or active address."
        }
      },
      "required": [
        "id",
        "name",
        "builtIn"
      ],
      "description": "A group, named."
    }
  }
}
```

#### `pkg server members remove`

Take an address off the server's allow list.

Withdraws the address's pending invitation, or disables its account and revokes its sessions, sign-ins, update credentials, download links, and notification subscriptions; the receipt counts what was revoked. Apps already installed stay installed. The server's last administrator cannot be removed: CONFLICT. NOT_FOUND for an address that is not listed. Administrators only. --dry-run reads the allow list and reports what would happen.

- **Effect:** modifies the server's allow list and the account's access
- **Requires:** `server`
- **Dry run:** yes
- **Idempotent:** no
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `CONFLICT`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<email>` | string | yes | — | The email address, matched without regard to case or surrounding spaces |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview removing someone
pkg server members remove sam@example.com --dry-run
# Remove someone
pkg server members remove sam@example.com
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "server": {
      "type": "string"
    },
    "email": {
      "type": "string"
    },
    "outcome": {
      "type": "string",
      "description": "`invitation-withdrawn`, `account-disabled`, or `already-disabled`; other values may\nappear."
    },
    "revoked": {
      "anyOf": [
        {
          "$ref": "#/$defs/Revoked"
        },
        {
          "type": "null"
        }
      ],
      "description": "What the removal revoked; null in a dry run."
    }
  },
  "required": [
    "status",
    "server",
    "email",
    "outcome"
  ],
  "description": "What removing an address did, or would do.",
  "title": "MemberRemoveReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "Revoked": {
      "type": "object",
      "properties": {
        "sessions": {
          "type": "integer",
          "format": "uint64",
          "minimum": 0
        },
        "oauthTokens": {
          "type": "integer",
          "format": "uint64",
          "minimum": 0
        },
        "updateCredentials": {
          "type": "integer",
          "format": "uint64",
          "minimum": 0
        },
        "grants": {
          "type": "integer",
          "format": "uint64",
          "minimum": 0
        },
        "pushSubscriptions": {
          "type": "integer",
          "format": "uint64",
          "minimum": 0
        },
        "launchReports": {
          "type": "integer",
          "format": "uint64",
          "minimum": 0
        }
      },
      "required": [
        "sessions",
        "oauthTokens",
        "updateCredentials",
        "grants",
        "pushSubscriptions",
        "launchReports"
      ]
    }
  }
}
```

#### `pkg server groups`

List the groups that decide who may download each app.

Lists one page of the server's groups: All members first, the built-in group of every invited or active address, then the custom groups by name, each with its ID, description, how many addresses it holds, and how many apps it may download. Commands that take a group accept its ID or its name, matched without regard to case or surrounding spaces. Administrators only; others get PERMISSION_DENIED. Never changes anything.

- **Effect:** reads only
- **Requires:** `server`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--limit <integer>` | integer, 1–100 | no | `50` | The most entries on the page |
| `--cursor <string>` | string | no | — | Resume after a previous page: the nextCursor it returned |

Examples:

```sh
# List the groups
pkg server groups
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "server": {
      "type": "string"
    },
    "items": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/ServerGroup"
      }
    },
    "hasMore": {
      "type": "boolean"
    },
    "nextCursor": {
      "type": [
        "string",
        "null"
      ],
      "description": "Pass as `--cursor` for the next page; null on the last one."
    }
  },
  "required": [
    "server",
    "items",
    "hasMore"
  ],
  "description": "One page of the server's groups: All members first, then custom groups by name.",
  "title": "ServerGroups",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ServerGroup": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "description": {
          "type": [
            "string",
            "null"
          ]
        },
        "builtIn": {
          "type": "boolean",
          "description": "Whether this is All members, which cannot be renamed, deleted, or changed."
        },
        "memberCount": {
          "type": "integer",
          "format": "uint64",
          "minimum": 0,
          "description": "The invited or active addresses in the group."
        },
        "appCount": {
          "type": "integer",
          "format": "uint64",
          "minimum": 0,
          "description": "The apps the group may download."
        }
      },
      "required": [
        "id",
        "name",
        "builtIn",
        "memberCount",
        "appCount"
      ]
    }
  }
}
```

#### `pkg server groups create`

Create a custom group of addresses.

Creates a custom group with no addresses and no apps. Its name, trimmed, must differ from every other group's, All members included, without regard to case: a taken name is CONFLICT. Add addresses with `pkg server groups members add` and let it download an app with `pkg server apps access`. Administrators only. --dry-run reads the groups, reports what would happen, and creates nothing.

- **Effect:** modifies the server's groups
- **Requires:** `server`
- **Dry run:** yes
- **Idempotent:** no
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `CONFLICT`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<name>` | string | yes | — | The group's name, 1 to 100 characters |
| `--description <string>` | string | no | — | What the group is for, up to 500 characters; empty for none |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview creating a group
pkg server groups create 'Beta Testers' --description 'Early builds' --dry-run
# Create a group
pkg server groups create 'Beta Testers' --description 'Early builds'
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "server": {
      "type": "string"
    },
    "id": {
      "type": [
        "string",
        "null"
      ],
      "description": "The new group's ID; null in a dry run."
    },
    "name": {
      "type": "string"
    },
    "description": {
      "type": [
        "string",
        "null"
      ]
    }
  },
  "required": [
    "status",
    "server",
    "name"
  ],
  "description": "What creating a group did, or would do.",
  "title": "GroupCreateReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    }
  }
}
```

#### `pkg server groups rename`

Rename a custom group or change its description.

Renames a custom group; --description also replaces its description, and an empty one removes it. The new name must differ from every other group's without regard to case: a taken name is CONFLICT. All members cannot be renamed: CONFLICT. NOT_FOUND for a group the server does not have. Administrators only. --dry-run reads the groups, reports what would happen, and changes nothing.

- **Effect:** modifies the server's groups
- **Requires:** `server`
- **Dry run:** yes
- **Idempotent:** no
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `CONFLICT`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<group>` | string | yes | — | The group: its ID, or its name without regard to case or surrounding spaces |
| `<new-name>` | string | yes | — | The group's new name, 1 to 100 characters; its current one to change only the description |
| `--description <string>` | string | no | — | What the group is for, up to 500 characters; empty for none |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview renaming a group
pkg server groups rename Family 'Close family' --dry-run
# Rename a group and describe it
pkg server groups rename Family 'Close family' --description 'Everyone at home'
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "server": {
      "type": "string"
    },
    "id": {
      "type": "string"
    },
    "previousName": {
      "type": "string"
    },
    "name": {
      "type": "string"
    },
    "description": {
      "type": [
        "string",
        "null"
      ],
      "description": "The description afterwards; null for none."
    }
  },
  "required": [
    "status",
    "server",
    "id",
    "previousName",
    "name"
  ],
  "description": "What renaming a group did, or would do.",
  "title": "GroupRenameReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    }
  }
}
```

#### `pkg server groups delete`

Delete a custom group.

Deletes a custom group: its addresses leave it, and every app stops naming it. An app it was the only group of is left to administrators only and never falls back to All members; the receipt lists every app the group could download and marks those. All members cannot be deleted: CONFLICT. NOT_FOUND for a group the server does not have. Administrators only. --dry-run reads the group and names the same apps.

- **Effect:** modifies the server's groups and the apps that name the group
- **Requires:** `server`
- **Dry run:** yes
- **Idempotent:** no
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `CONFLICT`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<group>` | string | yes | — | The group: its ID, or its name without regard to case or surrounding spaces |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# See which apps would be left to administrators only
pkg server groups delete Family --dry-run
# Delete a group
pkg server groups delete Family
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "server": {
      "type": "string"
    },
    "group": {
      "$ref": "#/$defs/GroupReference"
    },
    "apps": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/GroupApp"
      },
      "description": "Every app the group could download, by name."
    }
  },
  "required": [
    "status",
    "server",
    "group",
    "apps"
  ],
  "description": "What deleting a group did, or would do.",
  "title": "GroupDeleteReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "GroupReference": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "builtIn": {
          "type": "boolean",
          "description": "Whether this is All members, the built-in group of every invited or active address."
        }
      },
      "required": [
        "id",
        "name",
        "builtIn"
      ],
      "description": "A group, named."
    },
    "GroupApp": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "administratorOnly": {
          "type": "boolean",
          "description": "Whether the group was the app's only group, so that only administrators can see and\ndownload it now (in a dry run: would be able to)."
        }
      },
      "required": [
        "id",
        "name",
        "administratorOnly"
      ],
      "description": "An app a deleted group could download."
    }
  }
}
```

#### `pkg server groups members`

List a group's addresses.

Lists one page of a group's addresses in address order, each with its state, role, name, and custom groups, as `pkg server members` does; for All members, every invited or active address. NOT_FOUND for a group the server does not have. Administrators only. Never changes anything.

- **Effect:** reads only
- **Requires:** `server`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<group>` | string | yes | — | The group: its ID, or its name without regard to case or surrounding spaces |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--limit <integer>` | integer, 1–100 | no | `50` | The most entries on the page |
| `--cursor <string>` | string | no | — | Resume after a previous page: the nextCursor it returned |

Examples:

```sh
# List a group's addresses
pkg server groups members Family
# List everyone All members holds
pkg server groups members 'All members'
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "server": {
      "type": "string"
    },
    "group": {
      "$ref": "#/$defs/GroupReference"
    },
    "items": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/ServerMember"
      }
    },
    "hasMore": {
      "type": "boolean"
    },
    "nextCursor": {
      "type": [
        "string",
        "null"
      ],
      "description": "Pass as `--cursor` for the next page; null on the last one."
    }
  },
  "required": [
    "server",
    "group",
    "items",
    "hasMore"
  ],
  "description": "One page of a group's addresses.",
  "title": "GroupMembers",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "GroupReference": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "builtIn": {
          "type": "boolean",
          "description": "Whether this is All members, the built-in group of every invited or active address."
        }
      },
      "required": [
        "id",
        "name",
        "builtIn"
      ],
      "description": "A group, named."
    },
    "ServerMember": {
      "type": "object",
      "properties": {
        "email": {
          "type": "string"
        },
        "state": {
          "type": "string",
          "description": "`invited`, `active`, or `disabled`; other values may appear."
        },
        "role": {
          "type": "string",
          "description": "`member` or `administrator`; other values may appear."
        },
        "memberId": {
          "type": [
            "string",
            "null"
          ],
          "description": "The account's stable ID once the address has joined."
        },
        "name": {
          "type": [
            "string",
            "null"
          ],
          "description": "The account's display name once the address has joined."
        },
        "invitationExpiresAt": {
          "type": [
            "string",
            "null"
          ],
          "description": "When the newest invitation link stops working; null when none is outstanding."
        },
        "addedAt": {
          "type": "string"
        },
        "groups": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/GroupReference"
          },
          "description": "The custom groups listing the address; every invited or active address also belongs to\nAll members, which is not listed."
        }
      },
      "required": [
        "email",
        "state",
        "role",
        "addedAt",
        "groups"
      ]
    }
  }
}
```

#### `pkg server groups members add`

Add addresses to a custom group.

Adds invited or active addresses on the allow list to a custom group, before or after they join. pkg reads the allow list first and changes nothing when any address is not on it (NOT_FOUND) or is disabled (CONFLICT). All members cannot be changed: CONFLICT. The receipt says, address by address, whether it was `added` or `already-in-group`. Administrators only. --dry-run reads the groups and the allow list and changes nothing.

- **Effect:** modifies the group's addresses, and so which apps they may download
- **Requires:** `server`
- **Dry run:** yes
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `CONFLICT`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<group>` | string | yes | — | The group: its ID, or its name without regard to case or surrounding spaces |
| `<email>` | string, repeatable | yes | — | The addresses, matched without regard to case or surrounding spaces |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview adding someone to a group
pkg server groups members add Family sam@example.com --dry-run
# Add someone to a group
pkg server groups members add Family sam@example.com
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "server": {
      "type": "string"
    },
    "group": {
      "$ref": "#/$defs/GroupReference"
    },
    "addresses": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/MembershipChange"
      },
      "description": "One entry per address, in the order given."
    }
  },
  "required": [
    "status",
    "server",
    "group",
    "addresses"
  ],
  "description": "What adding addresses to a group, or taking them out, did or would do.",
  "title": "GroupMembershipReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "GroupReference": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "builtIn": {
          "type": "boolean",
          "description": "Whether this is All members, the built-in group of every invited or active address."
        }
      },
      "required": [
        "id",
        "name",
        "builtIn"
      ],
      "description": "A group, named."
    },
    "MembershipChange": {
      "type": "object",
      "properties": {
        "email": {
          "type": "string"
        },
        "outcome": {
          "type": "string",
          "description": "`added` or `already-in-group` when adding; `removed` or `not-in-group` when taking out."
        }
      },
      "required": [
        "email",
        "outcome"
      ]
    }
  }
}
```

#### `pkg server groups members remove`

Take addresses out of a custom group.

Takes addresses out of a custom group. They lose access at once to every app they could download only through it, download links they hold included; apps already installed stay installed. pkg reads the allow list first and changes nothing when any address is not on it (NOT_FOUND). All members cannot be changed: CONFLICT. The receipt says, address by address, whether it was `removed` or `not-in-group`. Administrators only. --dry-run reads the groups and the allow list and changes nothing.

- **Effect:** modifies the group's addresses, and so which apps they may download
- **Requires:** `server`
- **Dry run:** yes
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `CONFLICT`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<group>` | string | yes | — | The group: its ID, or its name without regard to case or surrounding spaces |
| `<email>` | string, repeatable | yes | — | The addresses, matched without regard to case or surrounding spaces |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview taking someone out of a group
pkg server groups members remove Family noah@example.com --dry-run
# Take someone out of a group
pkg server groups members remove Family noah@example.com
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "server": {
      "type": "string"
    },
    "group": {
      "$ref": "#/$defs/GroupReference"
    },
    "addresses": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/MembershipChange"
      },
      "description": "One entry per address, in the order given."
    }
  },
  "required": [
    "status",
    "server",
    "group",
    "addresses"
  ],
  "description": "What adding addresses to a group, or taking them out, did or would do.",
  "title": "GroupMembershipReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "GroupReference": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "builtIn": {
          "type": "boolean",
          "description": "Whether this is All members, the built-in group of every invited or active address."
        }
      },
      "required": [
        "id",
        "name",
        "builtIn"
      ],
      "description": "A group, named."
    },
    "MembershipChange": {
      "type": "object",
      "properties": {
        "email": {
          "type": "string"
        },
        "outcome": {
          "type": "string",
          "description": "`added` or `already-in-group` when adding; `removed` or `not-in-group` when taking out."
        }
      },
      "required": [
        "email",
        "outcome"
      ]
    }
  }
}
```

#### `pkg server apps access`

Show or choose the groups that may download an app.

Without --group or --clear, shows which groups may download the app, named by the server's app ID or its bundle identifier as `pkg server info` names it, and whether only administrators can; administrators always can. --group, repeatable, replaces the app's groups with the ones named, by ID or name, and --group "All members" gives the app back to everyone. An app has All members alone, one or more custom groups, or no group: All members already includes everyone a custom group can, so naming it together with a custom group is INVALID_ARGUMENT, in a dry run too. --clear leaves the app to administrators only. --group and --clear together are INVALID_ARGUMENT. Members outside every chosen group stop seeing the app and lose its download links, notifications, and updates at once; copies already installed keep working. The server's own pkg app must keep All members: CONFLICT. Groups the app already has exactly are left alone, and the receipt says `unchanged`. NOT_FOUND for an app or group the server does not have. Administrators only. --dry-run reads the app and the groups and changes nothing; it cannot tell which app is the server's pkg app.

- **Effect:** modifies which groups may download the app
- **Requires:** `server`
- **Dry run:** yes
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `CONFLICT`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<app>` | string | yes | — | The app: the server's app ID, or its bundle identifier such as `com.example.boxie` |
| `--group <string>` | string, repeatable | no | — | Let this group download the app, by ID or name; repeat for several custom groups. Replaces the app's groups; All members stands alone |
| `--clear` | boolean | no | — | Leave the app to administrators only: no group may download it |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Show who can download an app
pkg server apps access com.example.boxie
# Preview giving an app to one group only
pkg server apps access com.example.boxie --group Family --dry-run
# Give an app to one group
pkg server apps access com.example.boxie --group Family
# Give an app back to every member
pkg server apps access com.example.notes --group 'All members'
# Leave an app to administrators only
pkg server apps access com.example.boxie --clear
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "server": {
      "type": "string"
    },
    "app": {
      "$ref": "#/$defs/AccessApp"
    },
    "outcome": {
      "type": "string",
      "description": "`shown` (nothing was asked to change), `changed`, or `unchanged` (the app already had\nexactly those groups)."
    },
    "groups": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/GroupReference"
      },
      "description": "The groups that may download the app afterwards, All members first; administrators always\ncan."
    },
    "administratorOnly": {
      "type": "boolean",
      "description": "Whether only administrators can see and download the app: it has no group."
    },
    "previousGroups": {
      "type": [
        "array",
        "null"
      ],
      "items": {
        "$ref": "#/$defs/GroupReference"
      },
      "description": "The groups before the change; null when nothing was asked to change."
    }
  },
  "required": [
    "status",
    "server",
    "app",
    "outcome",
    "groups",
    "administratorOnly"
  ],
  "description": "Which groups may download an app, and what changing them did or would do.",
  "title": "AppAccess",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "AccessApp": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "description": "The server's app ID."
        },
        "name": {
          "type": "string"
        },
        "bundleId": {
          "type": "string"
        }
      },
      "required": [
        "id",
        "name",
        "bundleId"
      ]
    },
    "GroupReference": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "builtIn": {
          "type": "boolean",
          "description": "Whether this is All members, the built-in group of every invited or active address."
        }
      },
      "required": [
        "id",
        "name",
        "builtIn"
      ],
      "description": "A group, named."
    }
  }
}
```

#### `pkg server devices`

List members' enrolled devices and the builds that miss them.

Lists one page of every member's enrolled devices, newest first: the label, the UDID, the member, the device's registration with Apple (`manual`, `pending`, `processing`, `enabled`, or `failed`, with Apple's explanation of a failure), whether pkg's current build covers it (`pkgStatus`), and the apps whose current build does not cover it yet. --pending lists only enabled devices that some current build misses, which is what `pkg server resign` fixes. Administrators only; others get PERMISSION_DENIED. Never changes anything.

- **Effect:** reads only
- **Requires:** `server`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--pending` | boolean | no | — | Only enabled devices that some current build does not cover yet |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--limit <integer>` | integer, 1–100 | no | `50` | The most entries on the page |
| `--cursor <string>` | string | no | — | Resume after a previous page: the nextCursor it returned |

Examples:

```sh
# List enrolled devices
pkg server devices
# List the devices a current build still misses
pkg server devices --pending
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "server": {
      "type": "string"
    },
    "pending": {
      "type": "boolean",
      "description": "Whether the page holds only devices that some current build misses."
    },
    "items": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/ServerDevice"
      }
    },
    "hasMore": {
      "type": "boolean"
    },
    "nextCursor": {
      "type": [
        "string",
        "null"
      ],
      "description": "Pass as `--cursor` for the next page; null on the last one."
    }
  },
  "required": [
    "server",
    "pending",
    "items",
    "hasMore"
  ],
  "description": "One page of every member's enrolled devices, newest first.",
  "title": "ServerDevices",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ServerDevice": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "description": "The server's stable device ID."
        },
        "udid": {
          "type": "string",
          "description": "The device's unique identifier, as provisioning profiles list it."
        },
        "label": {
          "type": "string",
          "description": "The member's name for the device."
        },
        "model": {
          "type": [
            "string",
            "null"
          ],
          "description": "The hardware model the device reported, such as `iPhone17,1`; null when unknown."
        },
        "member": {
          "$ref": "#/$defs/DeviceMember"
        },
        "registration": {
          "$ref": "#/$defs/DeviceRegistration"
        },
        "pkgStatus": {
          "type": "string",
          "description": "The device compared with pkg's current build: `ready`, `waiting-for-build`, `registering`,\n`processing`, or `action-needed`; other values may appear."
        },
        "missingApps": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/MissingApp"
          },
          "description": "The apps its member may download whose current build does not cover it yet; empty for a\ndevice that is not enabled."
        },
        "enrolledAt": {
          "type": "string",
          "description": "RFC 3339."
        }
      },
      "required": [
        "id",
        "udid",
        "label",
        "member",
        "registration",
        "pkgStatus",
        "missingApps",
        "enrolledAt"
      ]
    },
    "DeviceMember": {
      "type": "object",
      "properties": {
        "email": {
          "type": "string"
        },
        "name": {
          "type": "string"
        }
      },
      "required": [
        "email",
        "name"
      ],
      "description": "The member a device belongs to."
    },
    "DeviceRegistration": {
      "type": "object",
      "properties": {
        "state": {
          "type": "string",
          "description": "`manual`, `pending`, `processing`, `enabled`, or `failed`; other values may appear."
        },
        "detail": {
          "type": [
            "string",
            "null"
          ],
          "description": "Apple's explanation of a failure, or of the last transient error while pending."
        }
      },
      "required": [
        "state"
      ],
      "description": "A device's registration with the operator's Apple developer team."
    },
    "MissingApp": {
      "type": "object",
      "properties": {
        "appId": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "bundleId": {
          "type": "string"
        },
        "version": {
          "type": "string"
        },
        "build": {
          "type": "string"
        }
      },
      "required": [
        "appId",
        "name",
        "bundleId",
        "version",
        "build"
      ],
      "description": "An app whose current build does not cover a device."
    }
  }
}
```

#### `pkg server publish`

Build an app with Xcode, or take an IPA, and publish it to the server.

Without --ipa, reads `pkg-server.toml` in the current directory (workspace or project, scheme, configuration, team, export method, iCloud environment, catalog description, preparation command), which the options override, runs the preparation command, archives the scheme with `xcodebuild` at an automatic build number (the current Unix time, or one more than the newest published build when that is larger) or --build-number, stops if the archived Info.plist did not take it, and exports a development or ad hoc IPA. With --ipa, publishes that IPA as it is, on any operating system. Either way pkg checks the IPA's structure, profile, and entitlements, runs `codesign` and `security` where they exist, and asks the server whether it would accept the release before uploading: a version and build already published with other bytes is CONFLICT; a release that is not newer, a change of iCloud, push, app group, keychain, or associated-domain entitlements without --allow-compatibility-changes, or an iCloud app without an iCloud environment is PRECONDITION_FAILED. It uploads in parts, resumes an interrupted upload of the same IPA, sends the app icon as artwork, halved until it fits the server's limit, and publishes the build as current only if the current build is still the one it saw or --expect-current names; otherwise CONFLICT, and nothing is published. A new app gets All members unless --group, repeatable, names the groups that may download it instead; --group "All members" stands alone, and naming it together with a custom group is INVALID_ARGUMENT. Before anything is built or uploaded, --group is PRECONDITION_FAILED for an app the server already has, whose groups only `pkg server apps access` changes, and PERMISSION_DENIED with an automation credential. When `pkg-server.toml` sets `presence-schemes-from-server = true`, for building pkg itself, pkg reads the server's presence schemes before the preparation command and passes it, as PKG_PRESENCE_SCHEMES, pkg's own scheme first, then the server's without repeats, at most 25; xcodebuild never receives them. The receipt names the app, release, digest, artwork, outcome, current build, the groups a new app was given, the presence schemes included and left out over the limit, and notification state, never a download link. Only --allow-provisioning-updates lets Xcode change provisioning profiles; pkg never registers devices or edits project files. --dry-run reads the configuration, the build settings or the IPA, the groups, the presence schemes, and the server's preflight, reports the build number, artwork, and presence schemes it would use and what it cannot know before building, and prepares, builds, uploads, and publishes nothing.

- **Effect:** modifies the server's catalog: a new build, made current, and notifications
- **Requires:** `server`, `xcode`
- **Dry run:** yes
- **Idempotent:** no
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `CONFLICT`, `BUILD_FAILED`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--ipa <string>` | string | no | — | Publish this built and signed IPA instead of building with Xcode |
| `--workspace <string>` | string | no | — | The Xcode workspace to archive, instead of pkg-server.toml's |
| `--project <string>` | string | no | — | The Xcode project to archive, instead of pkg-server.toml's |
| `--scheme <string>` | string | no | — | The scheme to archive |
| `--configuration <string>` | string | no | — | The build configuration; Release unless pkg-server.toml says |
| `--team <string>` | string | no | — | The Apple developer team ID that signs the app, such as ABCDE12345 |
| `--export-method <choice>` | `development`, `ad-hoc` | no | — | Development or ad hoc signing; development unless pkg-server.toml says |
| `--icloud-environment <choice>` | `Development`, `Production` | no | — | The iCloud environment of an app that uses iCloud; pkg never picks one |
| `--build-number <integer>` | integer, at least 1 | no | — | Build with this build number instead of an automatic one; refused unless the release is newer than the newest published |
| `--notes <string>` | string | no | — | Release notes for members; they must explain a compatibility change |
| `--expect-current <string>` | string | no | — | Publish only if this artifact ID, or `none`, is the app's current build; by default the one the server reported when publishing began |
| `--allow-compatibility-changes` | boolean | no | — | Publish even though iCloud, push, app group, keychain, or associated-domain entitlements changed since the current build; --notes must explain it |
| `--allow-provisioning-updates` | boolean | no | — | Let Xcode create or update provisioning profiles while it archives and exports |
| `--group <string>` | string, repeatable | no | — | Let this group, by ID or name, download the app instead of All members; repeat for several custom groups. Only for an app the server does not have yet |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview publishing the project here
pkg server publish --dry-run
# Build, sign, and publish the project here
pkg server publish --notes 'Boxes can be shared from Photos.'
# Publish an IPA built elsewhere, such as in CI
pkg server publish --ipa Boxie.ipa --notes 'Nightly build'
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "server": {
      "type": "string",
      "description": "The server's origin."
    },
    "source": {
      "$ref": "#/$defs/PublishSourceKind",
      "description": "`xcode` or `ipa`."
    },
    "ipa": {
      "type": [
        "string",
        "null"
      ],
      "description": "The IPA published: the one given, or the one Xcode exported. Null in a dry run that would\nbuild."
    },
    "app": {
      "$ref": "#/$defs/PublishedApp"
    },
    "release": {
      "$ref": "#/$defs/PublishedRelease"
    },
    "buildNumber": {
      "$ref": "#/$defs/BuildNumberSource",
      "description": "How the build number was chosen: `automatic`, `explicit`, or `ipa` (the IPA's own)."
    },
    "newestPublished": {
      "anyOf": [
        {
          "$ref": "#/$defs/ReleaseNumbers"
        },
        {
          "type": "null"
        }
      ],
      "description": "The newest release the server had published for the app beforehand; null for a new app."
    },
    "artifact": {
      "anyOf": [
        {
          "$ref": "#/$defs/PublishedArtifact"
        },
        {
          "type": "null"
        }
      ],
      "description": "The IPA; null in a dry run that would build, since its digest and size are not known yet."
    },
    "artwork": {
      "anyOf": [
        {
          "$ref": "#/$defs/PublishedArtwork"
        },
        {
          "type": "null"
        }
      ],
      "description": "The app icon sent as the catalog artwork (in a dry run: that would be sent), sized to fit\nthe server's limit. Null when the app has no icon pkg can read, no size of it fits, the\nserver refused it or already has the IPA, or in a dry run that would build."
    },
    "outcome": {
      "type": [
        "string",
        "null"
      ],
      "description": "`published` (a new artifact) or `existing` (the server already had these bytes); null in\na dry run."
    },
    "current": {
      "$ref": "#/$defs/CurrentBuild"
    },
    "notifications": {
      "anyOf": [
        {
          "$ref": "#/$defs/Notifications"
        },
        {
          "type": "null"
        }
      ],
      "description": "Null in a dry run."
    },
    "appleVerification": {
      "$ref": "#/$defs/AppleVerification",
      "description": "Whether Apple's tools verified the signature and profile on this machine."
    },
    "provisioningUpdates": {
      "type": "boolean",
      "description": "Whether Xcode was allowed to create or update provisioning profiles."
    },
    "compatibilityChanges": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/CompatibilityChange"
      },
      "description": "How the compatibility entitlements differ from the current build's; publishing them needs\npermission."
    },
    "groups": {
      "type": [
        "array",
        "null"
      ],
      "items": {
        "$ref": "#/$defs/GroupReference"
      },
      "description": "The groups the new app was given (in a dry run: would be), when the request named any;\nnull otherwise, when a new app gets All members and an existing one keeps its groups."
    },
    "presenceSchemes": {
      "anyOf": [
        {
          "$ref": "#/$defs/PresenceSchemes"
        },
        {
          "type": "null"
        }
      ],
      "description": "The server's presence schemes pkg chose for `prepare` (in a dry run: would choose), when\n`pkg-server.toml` sets `presence-schemes-from-server = true`; null otherwise and for an IPA."
    },
    "unknown": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "What a dry run cannot know before building: `sha256`, `size`, `artwork`, `app`,\n`version`, `build`. Empty otherwise."
    }
  },
  "required": [
    "status",
    "server",
    "source",
    "app",
    "release",
    "buildNumber",
    "current",
    "appleVerification",
    "provisioningUpdates",
    "compatibilityChanges",
    "unknown"
  ],
  "description": "What publishing did, or in a dry run would do.",
  "title": "PublishReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "PublishSourceKind": {
      "type": "string",
      "enum": [
        "xcode",
        "ipa"
      ]
    },
    "PublishedApp": {
      "type": "object",
      "properties": {
        "id": {
          "type": [
            "string",
            "null"
          ],
          "description": "The server's app ID; null for an app the server does not have yet in a dry run."
        },
        "name": {
          "type": [
            "string",
            "null"
          ],
          "description": "The app's display name."
        },
        "teamId": {
          "type": [
            "string",
            "null"
          ]
        },
        "bundleId": {
          "type": [
            "string",
            "null"
          ]
        }
      }
    },
    "PublishedRelease": {
      "type": "object",
      "properties": {
        "version": {
          "type": [
            "string",
            "null"
          ],
          "description": "The marketing version (`CFBundleShortVersionString`)."
        },
        "build": {
          "type": [
            "string",
            "null"
          ],
          "description": "The build number (`CFBundleVersion`)."
        },
        "notes": {
          "type": "string"
        }
      },
      "required": [
        "notes"
      ]
    },
    "BuildNumberSource": {
      "oneOf": [
        {
          "type": "string",
          "const": "automatic",
          "description": "`max(now, newest published build + 1)`."
        },
        {
          "type": "string",
          "const": "explicit",
          "description": "The request's build number."
        },
        {
          "type": "string",
          "const": "ipa",
          "description": "The IPA's own `CFBundleVersion`."
        }
      ]
    },
    "ReleaseNumbers": {
      "type": "object",
      "properties": {
        "version": {
          "type": "string"
        },
        "build": {
          "type": "string"
        }
      },
      "required": [
        "version",
        "build"
      ]
    },
    "PublishedArtifact": {
      "type": "object",
      "properties": {
        "id": {
          "type": [
            "string",
            "null"
          ],
          "description": "The server's artifact ID; null in a dry run of a new release."
        },
        "sha256": {
          "type": "string",
          "description": "SHA-256 of the IPA, as 64 lowercase hexadecimal digits."
        },
        "size": {
          "type": "integer",
          "format": "uint64",
          "minimum": 0,
          "description": "The IPA's size in bytes."
        }
      },
      "required": [
        "sha256",
        "size"
      ]
    },
    "PublishedArtwork": {
      "type": "object",
      "properties": {
        "width": {
          "type": "integer",
          "format": "uint32",
          "minimum": 0,
          "description": "Its width in pixels."
        },
        "height": {
          "type": "integer",
          "format": "uint32",
          "minimum": 0,
          "description": "Its height in pixels."
        },
        "size": {
          "type": "integer",
          "format": "uint64",
          "minimum": 0,
          "description": "The PNG's size in bytes."
        }
      },
      "required": [
        "width",
        "height",
        "size"
      ]
    },
    "CurrentBuild": {
      "type": "object",
      "properties": {
        "expected": {
          "type": [
            "string",
            "null"
          ],
          "description": "The current artifact publication was conditional on; null for none."
        },
        "selected": {
          "type": [
            "boolean",
            "null"
          ],
          "description": "Whether publication made this artifact the app's current build; null in a dry run."
        },
        "artifactId": {
          "type": [
            "string",
            "null"
          ],
          "description": "The app's current artifact afterwards; null in a dry run."
        }
      }
    },
    "Notifications": {
      "type": "object",
      "properties": {
        "state": {
          "type": "string",
          "description": "`queued` (recorded for delivery, not yet delivered) or `none`; other values may appear."
        },
        "recipients": {
          "type": "integer",
          "format": "uint64",
          "minimum": 0
        }
      },
      "required": [
        "state",
        "recipients"
      ]
    },
    "AppleVerification": {
      "type": "object",
      "properties": {
        "ran": {
          "type": "boolean",
          "description": "Whether `codesign --verify` and `security cms -D` ran and accepted the app."
        },
        "reason": {
          "type": [
            "string",
            "null"
          ],
          "description": "Why they did not run; null when they did."
        }
      },
      "required": [
        "ran"
      ]
    },
    "CompatibilityChange": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "description": "`icloud-containers`, `icloud-environment`, `aps-environment`, `app-groups`,\n`keychain-access-groups`, or `associated-domains`; other values may appear."
        },
        "previous": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "current": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "kind",
        "previous",
        "current"
      ]
    },
    "GroupReference": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "builtIn": {
          "type": "boolean",
          "description": "Whether this is All members, the built-in group of every invited or active address."
        }
      },
      "required": [
        "id",
        "name",
        "builtIn"
      ],
      "description": "A group, named."
    },
    "PresenceSchemes": {
      "type": "object",
      "properties": {
        "included": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "The schemes handed to `prepare` as `PKG_PRESENCE_SCHEMES`: the server's pkg app's own\nfirst, then the server's in the order given, without repeats, at most 25."
        },
        "omitted": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "The schemes left out over the limit of 25, in the server's order."
        }
      },
      "required": [
        "included",
        "omitted"
      ],
      "description": "The presence schemes a build of pkg declares as `LSApplicationQueriesSchemes`."
    }
  }
}
```

#### `pkg server resign`

Re-sign current builds for the enabled devices they miss.

On a Mac, for each app the server lists as missing an enabled device, or only --app (re-signed even when no device is missing), downloads the current build's IPA and checks its SHA-256, unpacks it under pkg's cache directory, picks the signing identity (--identity, else the Keychain identity whose certificate signed the build; without one, PRECONDITION_FAILED), asks the server for fresh `pkg-managed` provisioning profiles for the app and its extensions (PRECONDITION_FAILED, before anything is signed, when one does not allow the identity's certificate), signs each extension and then the app with `codesign`, keeping the entitlements each was signed with, verifies the result, uploads it, and has the server replace the build in place: same version and build, no new-build notification. One app at a time, under a lock in the cache directory; the first app that fails stops the run, and the error lists the apps finished before it. A build that changed on the server meanwhile is CONFLICT. Off macOS, or on a server without App Store Connect credentials, PRECONDITION_FAILED. --dry-run downloads and unpacks each build and reads its identity, and generates no profile, signs nothing, and uploads nothing. --listen accepts the server's signed webhooks (with the secret in PKG_SERVER_WEBHOOK_SECRET) and --poll checks the server every interval; with either, pkg runs once at startup, then after each delivery or interval, printing each run's receipt (one JSON line with --output json) and each failed run's error on stderr, until it is stopped. Neither can be combined with --app or --dry-run.

- **Effect:** modifies the server's current builds, whose IPAs are replaced by copies signed for more devices
- **Requires:** `server`, `signing`
- **Dry run:** yes
- **Idempotent:** no
- **Errors:** `INVALID_ARGUMENT`, `NOT_FOUND`, `PRECONDITION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `CONFLICT`, `BUILD_FAILED`, `UNAVAILABLE`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `--app <string>` | string | no | — | Re-sign only this app: its app ID, or a bundle identifier such as `com.example.boxie` |
| `--identity <string>` | string | no | — | Sign with this identity in the Keychain, named by its SHA-1 hash, its name, or part of its name, instead of the one whose certificate signed each build |
| `--listen <string>` | string | no | — | Keep running and accept the server's webhook deliveries on this address, such as `127.0.0.1:8787`, checked with PKG_SERVER_WEBHOOK_SECRET |
| `--poll <string>` | string | no | — | Keep running and check the server every interval: a whole number and s, m, or h, such as `15m`; at least 1m |
| `--server <string>` | string | no | — | The server to use for this command only, such as `https://pkg.example.com`; otherwise `PKG_SERVER_URL`, then the server `pkg server login` saved |
| `--dry-run` | boolean | no | — | Show what would change without installing, removing, or writing anything |

Examples:

```sh
# Preview re-signing the builds that miss a device
pkg server resign --dry-run
# Re-sign every build that misses an enabled device
pkg server resign
# Re-sign one app's current build
pkg server resign --app com.example.boxie
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "status": {
      "$ref": "#/$defs/ReceiptStatus"
    },
    "server": {
      "type": "string"
    },
    "trigger": {
      "$ref": "#/$defs/ResignTrigger"
    },
    "identity": {
      "type": [
        "string",
        "null"
      ],
      "description": "The identity the request named; null when each build is signed with the Keychain identity\nwhose certificate signed it."
    },
    "apps": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/ResignedApp"
      },
      "description": "Each app, in the order it was handled; empty when every current build covers every enabled\ndevice."
    }
  },
  "required": [
    "status",
    "server",
    "trigger",
    "apps"
  ],
  "description": "What one run re-signed, or would.",
  "title": "ResignReceipt",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "ReceiptStatus": {
      "oneOf": [
        {
          "type": "string",
          "const": "completed",
          "description": "The change is made."
        },
        {
          "type": "string",
          "const": "dry-run",
          "description": "Nothing changed; the receipt shows what running without --dry-run would do."
        }
      ],
      "description": "Whether a modifying command made its change."
    },
    "ResignTrigger": {
      "oneOf": [
        {
          "type": "string",
          "const": "command",
          "description": "The command itself, run once."
        },
        {
          "type": "string",
          "const": "startup",
          "description": "A watch starting."
        },
        {
          "type": "string",
          "const": "webhook",
          "description": "A verified webhook delivery."
        },
        {
          "type": "string",
          "const": "poll",
          "description": "A watch's poll interval."
        }
      ],
      "description": "What started a run."
    },
    "ResignedApp": {
      "type": "object",
      "properties": {
        "app": {
          "$ref": "#/$defs/ResignApp"
        },
        "artifact": {
          "$ref": "#/$defs/ResignArtifact",
          "description": "The current build, whose version and build stay the same."
        },
        "outcome": {
          "type": "string",
          "description": "`reprovisioned` (the server replaced the build's IPA), `existing` (it already had this\nIPA), or `would-reprovision` in a dry run; other values may appear."
        },
        "identity": {
          "$ref": "#/$defs/SigningIdentity"
        },
        "extensions": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "The bundle identifiers of the app extensions re-signed with the app."
        },
        "missingDevices": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/MissingDevice"
          },
          "description": "The enabled devices the current build did not cover."
        },
        "devicesAdded": {
          "type": [
            "array",
            "null"
          ],
          "items": {
            "type": "string"
          },
          "description": "The UDIDs the new profiles list that the replaced ones did not; null in a dry run."
        },
        "sha256": {
          "type": [
            "string",
            "null"
          ],
          "description": "The re-signed IPA's SHA-256; null in a dry run."
        },
        "membersEmailed": {
          "type": [
            "integer",
            "null"
          ],
          "format": "uint64",
          "minimum": 0,
          "description": "Members told by email that pkg now installs on one of their devices; null in a dry run."
        }
      },
      "required": [
        "app",
        "artifact",
        "outcome",
        "identity",
        "extensions",
        "missingDevices"
      ]
    },
    "ResignApp": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "name": {
          "type": "string"
        },
        "bundleId": {
          "type": "string"
        }
      },
      "required": [
        "id",
        "name",
        "bundleId"
      ]
    },
    "ResignArtifact": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string"
        },
        "version": {
          "type": "string"
        },
        "build": {
          "type": "string"
        }
      },
      "required": [
        "id",
        "version",
        "build"
      ]
    },
    "SigningIdentity": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "description": "What `codesign --sign` is given: the SHA-1 hash of the identity's certificate."
        },
        "name": {
          "type": "string",
          "description": "The Keychain's name for it, such as `Apple Development: Alex Doe (ABCDE12345)`."
        }
      },
      "required": [
        "id",
        "name"
      ],
      "description": "The identity a build is signed with."
    },
    "MissingDevice": {
      "type": "object",
      "properties": {
        "udid": {
          "type": "string"
        },
        "label": {
          "type": "string"
        },
        "member": {
          "$ref": "#/$defs/DeviceMember"
        }
      },
      "required": [
        "udid",
        "label",
        "member"
      ],
      "description": "An enabled device a current build does not cover."
    },
    "DeviceMember": {
      "type": "object",
      "properties": {
        "email": {
          "type": "string"
        },
        "name": {
          "type": "string"
        }
      },
      "required": [
        "email",
        "name"
      ],
      "description": "The member a device belongs to."
    }
  }
}
```

### `cli`

Find the command for a task.

#### `pkg cli search`

Find the pkg command for a task described in plain words.

Ranks every command against the query by its name, summary, description, arguments, and declared synonyms, and returns the best matches with the exact command to run and whether it reads or modifies state. Runs locally and never changes anything. Inspect a match with `pkg schema <command>` before running it.

- **Effect:** reads only
- **Requires:** nothing beyond `pkg`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<query>` | string, repeatable | yes | — | What you want to do, in plain words; several words need no quotes |
| `--limit <integer>` | integer, 1–20 | no | `5` | The most matches to return |
| `--cursor <string>` | string | no | — | Resume after a previous page: the nextCursor it returned |

Examples:

```sh
# Find how to install a package
pkg cli search 'install a cask'
# Find how to uninstall something, three matches at most
pkg cli search 'uninstall a formula' --limit 3
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "items": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/CommandMatch"
      }
    },
    "hasMore": {
      "type": "boolean",
      "description": "Whether more items follow this page."
    },
    "nextCursor": {
      "type": [
        "string",
        "null"
      ],
      "description": "Pass as `--cursor` to get the next page; null when there is none."
    }
  },
  "required": [
    "items",
    "hasMore"
  ],
  "description": "One page of a collection.",
  "title": "Page",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "CommandMatch": {
      "type": "object",
      "properties": {
        "command": {
          "type": "string",
          "description": "The exact command to run, without its arguments."
        },
        "id": {
          "type": "string",
          "description": "The registry identifier, such as `tap.add`."
        },
        "summary": {
          "type": "string"
        },
        "effect": {
          "type": "string",
          "description": "`reads`, or `modifies <what>`."
        },
        "score": {
          "type": "number",
          "format": "double",
          "description": "Relevance from 0 to 1."
        }
      },
      "required": [
        "command",
        "id",
        "summary",
        "effect",
        "score"
      ],
      "description": "One command that fits the query."
    }
  }
}
```

### `schema`

Inspect a command's full specification.

#### `pkg schema`

Show a command's arguments, defaults, effects, errors, examples, and output schema.

With no command, lists every command with its summary and effect. With a command path such as `tap add` (or its identifier, `tap.add`, or an alias such as `rm`), returns that command's full registry entry: each argument with its type, whether it is required, its default, and its accepted values or bounds; whether it reads or modifies state and what it requires; whether it supports --dry-run and is idempotent; the error codes it can return with their exit statuses; examples; and the JSON Schema of its result. Never changes anything.

- **Effect:** reads only
- **Requires:** nothing beyond `pkg`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `NOT_FOUND`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<command>` | string, repeatable | no | — | The command path, such as `install` or `tap add`; omit to list every command |

Examples:

```sh
# List every command
pkg schema
# Inspect install
pkg schema install
```

Result schema:

```json
{
  "anyOf": [
    {
      "$ref": "#/$defs/CommandList",
      "description": "With no command: every command."
    },
    {
      "$ref": "#/$defs/CommandDescription",
      "description": "With a command: its full specification."
    }
  ],
  "title": "SchemaResult",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "CommandList": {
      "type": "object",
      "properties": {
        "items": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/CommandSummary"
          }
        }
      },
      "required": [
        "items"
      ]
    },
    "CommandSummary": {
      "type": "object",
      "properties": {
        "command": {
          "type": "string"
        },
        "id": {
          "type": "string"
        },
        "summary": {
          "type": "string"
        },
        "effect": {
          "type": "string",
          "description": "`reads`, or `modifies <what>`."
        }
      },
      "required": [
        "command",
        "id",
        "summary",
        "effect"
      ]
    },
    "CommandDescription": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "description": "Stable identifier: the command path joined with dots."
        },
        "command": {
          "type": "string",
          "description": "The command to run, without arguments."
        },
        "aliases": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Other names the command's last word answers to, such as `rm` for `remove`."
        },
        "summary": {
          "type": "string"
        },
        "description": {
          "type": "string"
        },
        "arguments": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/ArgumentDescription"
          },
          "description": "The command's own arguments, then the options every command accepts."
        },
        "effect": {
          "$ref": "#/$defs/EffectDescription"
        },
        "requires": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "What the command needs besides pkg: `mise` (the executable, run in your home directory),\n`network` (the Homebrew or App Store catalog), `server` (a pkg server with a login or an\nautomation credential), `xcode` (Xcode on a Mac), or `signing` (macOS's `codesign` and\n`security`, with the signing identity in the Keychain)."
        },
        "dryRun": {
          "type": "boolean",
          "description": "Whether the command accepts `--dry-run`."
        },
        "idempotent": {
          "type": "boolean",
          "description": "Whether running it twice with the same input leaves the same state as running it once."
        },
        "errors": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/ErrorDescription"
          },
          "description": "Every error the command can report on stderr."
        },
        "examples": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/ExampleDescription"
          }
        },
        "output": {
          "description": "JSON Schema of the result `--output json` writes to stdout."
        }
      },
      "required": [
        "id",
        "command",
        "aliases",
        "summary",
        "description",
        "arguments",
        "effect",
        "requires",
        "dryRun",
        "idempotent",
        "errors",
        "examples",
        "output"
      ],
      "description": "A command's full specification, as `pkg schema <command>` returns it."
    },
    "ArgumentDescription": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string"
        },
        "kind": {
          "type": "string",
          "description": "`positional`, `option`, or `flag`."
        },
        "usage": {
          "type": "string",
          "description": "How to write it: `<package>`, `--limit <integer>`, `--dry-run`."
        },
        "type": {
          "type": "string",
          "description": "`string`, `integer`, `package` (matches `pattern`), `choice`, or `boolean`."
        },
        "required": {
          "type": "boolean"
        },
        "default": {
          "type": [
            "string",
            "null"
          ]
        },
        "multiple": {
          "type": "boolean",
          "description": "Whether it accepts several values."
        },
        "acceptedValues": {
          "type": [
            "array",
            "null"
          ],
          "items": {
            "type": "string"
          },
          "description": "The only values a `choice` accepts."
        },
        "minimum": {
          "type": [
            "integer",
            "null"
          ],
          "format": "uint64",
          "minimum": 0,
          "description": "The smallest `integer` accepted."
        },
        "maximum": {
          "type": [
            "integer",
            "null"
          ],
          "format": "uint64",
          "minimum": 0,
          "description": "The largest `integer` accepted."
        },
        "pattern": {
          "type": [
            "string",
            "null"
          ],
          "description": "The regular expression a `package` matches."
        },
        "summary": {
          "type": "string"
        }
      },
      "required": [
        "name",
        "kind",
        "usage",
        "type",
        "required",
        "multiple",
        "summary"
      ]
    },
    "EffectDescription": {
      "type": "object",
      "properties": {
        "kind": {
          "type": "string",
          "description": "`reads` or `modifies`."
        },
        "what": {
          "type": [
            "string",
            "null"
          ],
          "description": "What a modifying command changes."
        }
      },
      "required": [
        "kind"
      ]
    },
    "ErrorDescription": {
      "type": "object",
      "properties": {
        "code": {
          "type": "string"
        },
        "exit": {
          "type": "integer",
          "format": "uint8",
          "minimum": 0,
          "maximum": 255,
          "description": "The exit status the error sets."
        },
        "retryable": {
          "type": "boolean",
          "description": "Whether retrying the same command can succeed."
        },
        "meaning": {
          "type": "string"
        }
      },
      "required": [
        "code",
        "exit",
        "retryable",
        "meaning"
      ]
    },
    "ExampleDescription": {
      "type": "object",
      "properties": {
        "summary": {
          "type": "string"
        },
        "command": {
          "type": "string"
        }
      },
      "required": [
        "summary",
        "command"
      ]
    }
  }
}
```

### `docs`

Search and read pkg's documentation.

#### `pkg docs search`

Search pkg's documentation: naming packages, removing them, catalogs, and the CLI reference.

Ranks every section of the Markdown compiled into this binary against the query and returns the best matches: the document `path`, its `title`, the `section` heading, an `excerpt` of the best-matching paragraph, and a `score`. Read a whole document with `pkg docs show <path>`. Runs offline and never changes anything.

- **Effect:** reads only
- **Requires:** nothing beyond `pkg`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<query>` | string, repeatable | yes | — | The topic, in plain words; several words need no quotes |
| `--limit <integer>` | integer, 1–20 | no | `5` | The most matches to return |
| `--cursor <string>` | string | no | — | Resume after a previous page: the nextCursor it returned |

Examples:

```sh
# Learn why remove can refuse
pkg docs search 'undeclared packages prune'
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "items": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/SectionMatch"
      }
    },
    "hasMore": {
      "type": "boolean",
      "description": "Whether more items follow this page."
    },
    "nextCursor": {
      "type": [
        "string",
        "null"
      ],
      "description": "Pass as `--cursor` to get the next page; null when there is none."
    }
  },
  "required": [
    "items",
    "hasMore"
  ],
  "description": "One page of a collection.",
  "title": "Page",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "SectionMatch": {
      "type": "object",
      "properties": {
        "path": {
          "type": "string",
          "description": "The document, for `pkg docs show <path>`."
        },
        "title": {
          "type": "string",
          "description": "The document's title."
        },
        "section": {
          "type": "string",
          "description": "The heading of the matching section."
        },
        "excerpt": {
          "type": "string",
          "description": "The paragraph of the section that best matches the query, shortened to 400 characters."
        },
        "score": {
          "type": "number",
          "format": "double",
          "description": "Relevance from 0 to 1."
        }
      },
      "required": [
        "path",
        "title",
        "section",
        "excerpt",
        "score"
      ],
      "description": "One section that matches the query."
    }
  }
}
```

#### `pkg docs show`

Print one documentation file in full.

Returns the Markdown of one document compiled into this binary, by the `path` that `pkg docs search` reports, such as `docs/packages.md`. `--output text` prints the Markdown alone. Never changes anything.

- **Effect:** reads only
- **Requires:** nothing beyond `pkg`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `NOT_FOUND`, `INTERNAL`

| Argument | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `<path>` | string | yes | — | The document, as `docs search` names it: `docs/packages.md` |

Examples:

```sh
# Read how pkg names and records packages
pkg docs show docs/packages.md
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "path": {
      "type": "string"
    },
    "title": {
      "type": "string"
    },
    "markdown": {
      "type": "string",
      "description": "The document's Markdown."
    }
  },
  "required": [
    "path",
    "title",
    "markdown"
  ],
  "description": "A whole document.",
  "title": "DocumentContent",
  "$schema": "https://json-schema.org/draft/2020-12/schema"
}
```

### `context`

Show the mise config and catalogs pkg uses.

#### `pkg context show`

Show the mise config files, mise, and catalogs pkg uses.

Reports where pkg takes effect: the mise executable (`PKG_MISE`, else `mise` on PATH, else `~/.local/bin/mise`), its version, and whether `pkg update` updates it (not when a package manager installed it), the home directory pkg runs mise in, the file new `[bootstrap.packages]` entries go to (mise's `write_targets.packages` setting, else its global config) and the file new `[tools]` entries go to (`write_targets.tools`), each with symlinks resolved to the checkout it lands in, every global config file mise loads, the Homebrew and App Store catalog URLs, and the cached Homebrew search index. Without mise it says so and reports the global config. Never changes anything.

- **Effect:** reads only
- **Requires:** nothing beyond `pkg`
- **Dry run:** no
- **Idempotent:** yes
- **Errors:** `INVALID_ARGUMENT`, `PRECONDITION_FAILED`, `MISE_FAILED`, `INTERNAL`

Examples:

```sh
# Show where installs are recorded
pkg context show
```

Result schema:

```json
{
  "type": "object",
  "properties": {
    "version": {
      "type": "string",
      "description": "The pkg version answering."
    },
    "pkg": {
      "$ref": "#/$defs/PkgContext"
    },
    "mise": {
      "$ref": "#/$defs/MiseContext"
    },
    "home": {
      "type": "string",
      "description": "The home directory pkg runs mise in."
    },
    "packagesConfig": {
      "$ref": "#/$defs/ConfigContext",
      "description": "Where `pkg install` declares bootstrap packages."
    },
    "toolsConfig": {
      "$ref": "#/$defs/ConfigContext",
      "description": "Where `pkg install` declares tools."
    },
    "configFiles": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Every global config file mise loads, symlinks resolved."
    },
    "catalogs": {
      "$ref": "#/$defs/Catalogs"
    },
    "server": {
      "$ref": "#/$defs/ServerContext",
      "description": "The server connection, read from `servers.json` and the environment; never a credential."
    }
  },
  "required": [
    "version",
    "pkg",
    "mise",
    "home",
    "packagesConfig",
    "toolsConfig",
    "configFiles",
    "catalogs",
    "server"
  ],
  "description": "Where pkg takes effect.",
  "title": "Context",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$defs": {
    "PkgContext": {
      "type": "object",
      "properties": {
        "executable": {
          "type": "string",
          "description": "The executable answering."
        },
        "owner": {
          "$ref": "#/$defs/PkgOwner",
          "description": "Who put it there: `installer` (rerun the installer to update it), `mise` (`pkg update`\nupdates it), or `other`."
        },
        "tool": {
          "anyOf": [
            {
              "$ref": "#/$defs/PkgTool"
            },
            {
              "type": "null"
            }
          ],
          "description": "pkg as a mise tool, when a config declares `github:gotpkg/pkg`."
        }
      },
      "required": [
        "executable",
        "owner"
      ]
    },
    "PkgOwner": {
      "oneOf": [
        {
          "type": "string",
          "const": "installer",
          "description": "The installer's copy in `~/.local/bin`, which rerunning the installer updates."
        },
        {
          "type": "string",
          "const": "mise",
          "description": "mise, which `pkg update` has update it."
        },
        {
          "type": "string",
          "const": "other",
          "description": "Something else, such as Homebrew or a build from a checkout."
        }
      ],
      "description": "Who put a pkg executable where it is."
    },
    "PkgTool": {
      "type": "object",
      "properties": {
        "requested": {
          "type": "string",
          "description": "The version the config asks for, such as `latest`."
        },
        "installed": {
          "type": [
            "string",
            "null"
          ],
          "description": "The version mise has installed; null when none is."
        },
        "config": {
          "type": [
            "string",
            "null"
          ],
          "description": "The config file that declares it."
        }
      },
      "required": [
        "requested"
      ]
    },
    "MiseContext": {
      "type": "object",
      "properties": {
        "program": {
          "type": "string",
          "description": "The executable pkg runs."
        },
        "environmentVariable": {
          "type": "string",
          "description": "The environment variable that overrides it."
        },
        "found": {
          "type": "boolean",
          "description": "Whether that executable exists and runs."
        },
        "version": {
          "type": [
            "string",
            "null"
          ],
          "description": "What `mise version` prints; null when mise is not found."
        },
        "selfUpdates": {
          "type": "boolean",
          "description": "Whether `pkg update` updates mise with `mise self-update`; false for a mise a package\nmanager installed."
        }
      },
      "required": [
        "program",
        "environmentVariable",
        "found",
        "selfUpdates"
      ]
    },
    "ConfigContext": {
      "type": "object",
      "properties": {
        "setting": {
          "type": [
            "string",
            "null"
          ],
          "description": "mise's `write_targets` setting as written; null when unset, which means the global config."
        },
        "path": {
          "type": "string",
          "description": "The file as mise loads it."
        },
        "realPath": {
          "type": "string",
          "description": "The file with symlinks resolved: the checkout new declarations land in."
        }
      },
      "required": [
        "path",
        "realPath"
      ]
    },
    "Catalogs": {
      "type": "object",
      "properties": {
        "homebrewApi": {
          "type": "string"
        },
        "homebrewApiVariable": {
          "type": "string"
        },
        "appStoreApi": {
          "type": "string"
        },
        "appStoreApiVariable": {
          "type": "string"
        },
        "homebrewIndex": {
          "type": "string",
          "description": "The cached Homebrew search index."
        },
        "homebrewIndexFetchedAt": {
          "type": [
            "integer",
            "null"
          ],
          "format": "uint64",
          "minimum": 0,
          "description": "When the cached index was downloaded, in seconds since the Unix epoch; null when there is\nnone yet."
        }
      },
      "required": [
        "homebrewApi",
        "homebrewApiVariable",
        "appStoreApi",
        "appStoreApiVariable",
        "homebrewIndex"
      ]
    },
    "ServerContext": {
      "type": "object",
      "properties": {
        "selected": {
          "type": [
            "string",
            "null"
          ],
          "description": "The server commands use when none is named; null when none is chosen."
        },
        "selectedBy": {
          "type": [
            "string",
            "null"
          ],
          "description": "Where that choice comes from: `environment` (the server URL setting) or `login` (the default\n`server login` saved); null when none is chosen."
        },
        "connections": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/ServerConnection"
          },
          "description": "The servers this machine has logged in to."
        },
        "config": {
          "type": "string",
          "description": "The file that keeps them, without credentials."
        },
        "tokenSet": {
          "type": "boolean",
          "description": "Whether an automation credential is set; its value is never reported."
        },
        "credentialStore": {
          "type": "string",
          "description": "Where logins keep their tokens."
        }
      },
      "required": [
        "connections",
        "config",
        "tokenSet",
        "credentialStore"
      ],
      "description": "Which server commands use and how pkg would authenticate to it, read from local state only."
    },
    "ServerConnection": {
      "type": "object",
      "properties": {
        "origin": {
          "type": "string",
          "description": "The server's origin, such as `https://pkg.example.com`."
        },
        "email": {
          "type": "string",
          "description": "The account's email address."
        },
        "role": {
          "type": "string",
          "description": "The account's role when it logged in: `member` or `administrator`."
        }
      },
      "required": [
        "origin",
        "email",
        "role"
      ],
      "description": "One server this machine has logged in to."
    }
  }
}
```
