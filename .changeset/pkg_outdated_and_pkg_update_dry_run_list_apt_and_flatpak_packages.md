---
default: patch
---

# `pkg outdated` and `pkg update --dry-run` list apt and Flatpak packages

On Linux, `pkg outdated` and `pkg update --dry-run` left out declared `apt:`, `flatpak:` and `flatpak-user:` packages, although `pkg update` upgrades them, so they looked current. They now list each one that has a newer version, with the installed and the newest version, and neither needs root. apt packages come from a simulation of the upgrade mise would run, which reads apt's package lists as they were last refreshed, and a warning says so: refreshing them needs root, and `pkg update` does it first. Flatpak apps and runtimes come from their remote; when its AppStream data names no newer version, as for a rebuild of the same version, the installed and the new commit are shown instead. Installed packages of a manager pkg cannot check yet, such as dnf, pacman or snap, are named in a warning, and so is a manager or Flatpak remote that could not answer.
