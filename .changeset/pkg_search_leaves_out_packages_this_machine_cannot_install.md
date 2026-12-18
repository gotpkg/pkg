---
default: patch
---

# pkg search leaves out packages this machine cannot install

On Linux, `pkg search` no longer offers App Store apps or casks other than fonts, which mise cannot install there, and no longer asks the App Store on every search. On Windows it searches mise's registry alone, since mise has no Homebrew managers there. macOS results are unchanged. Name a source with `--manager` to search all of it anyway, for example `pkg search <words> --manager mas` to find a Mac app to declare from a Linux machine. The first search after upgrading downloads Homebrew's catalog again.
