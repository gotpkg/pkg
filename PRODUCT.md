# Product

<!-- impeccable:product-schema 1 -->

## Platform

web, ios

## Users

People who want one place to install and manage their apps, system packages, and developer tools. The public website at gotpkg.dev introduces the CLI; its documentation supports daily use.

The personal app store has two other audiences. Its operator, a developer with a paid Apple developer account, publishes their own iOS apps from the terminal. The people they invite, often family and friends whose iPhones the operator has registered, get the pkg iOS app from the store's private website and install and update those apps in it.

## Product Purpose

pkg installs software through mise's bootstrap packages and tools, records installations in the global mise configuration, and restores that configuration on another machine with `pkg bootstrap`.

pkg also runs one private app store per operator: `pkg store publish` builds, signs and publishes an iOS app to a store the operator hosts at their own domain on Cloudflare Workers or Docker, and invited members install it on registered iPhones.

## Positioning

The unified system package manager: one command vocabulary for apps, system packages, and developer tools. Position the product without centering any one operating system. The long-term goal is availability on every platform; do not present that goal as current support. pkg remains a human-first command-line front end for mise; JSON output and built-in discovery also serve agents and scripts.

The user also wants the copy to emphasize that pkg just works out of the box and its commands do what people expect. Support this with its shared command vocabulary and defaults; explain the installer, starting fresh with `pkg setup`, and restoring with `pkg bootstrap` accurately.

Present the personal app store as private sharing with the people whose devices the operator has registered, never as an alternative marketplace or a way to install apps on any iPhone. Installation needs the operator's paid Apple developer account, a build signed on their Mac, and the recipient's iPhone in that build's provisioning profile; an account on the store does not make an app installable.

## Capabilities and Constraints

Current behavior is owned by README.md and crates/pkg/docs/{cli,setup,packages}.md. Unimplemented proposals are not product capabilities. Installation on macOS and Linux uses the release-owned script at gotpkg.dev; `pkg setup` and `pkg bootstrap` install mise when needed. Windows uses a release archive and supports the package commands, not the installer, setup, or bootstrap. Do not claim a release is available without checking it; installer routes return an uncached 502 when GitHub cannot provide the script.

The website uses the local content-website template's Astro, React/Redact, Tailwind and Cloudflare stack. Starlight provides documentation under /docs. Its production domain is gotpkg.dev. The site's Worker replaces the temporary installer Worker only after an explicitly approved deployment and verification.

The store's own website (`apps/web/`) is a separate, authenticated Astro site at each operator's domain, built with the same Astro, Redact and Tailwind stack and visual language as gotpkg.dev; Mark's is pkg.malstrom.me. It shows nothing to visitors who are not signed in beyond its sign-in pages. Signed in, it offers pkg and the member's account settings, plus the store's administration for administrators; it lists no apps for members. The pkg iOS app (`apps/apple/`) supports iOS 27.0 through the newest 27.x release. Their behavior is owned by `apps/web/README.md`, `apps/apple/README.md`, `services/api/README.md` and the guides in `guides/`.

## Brand Commitments

Use the supplied pkg vector logos in assets. The supplied identity reference establishes bold rounded italic lettering, charcoal, yellow, and an off-white supporting surface. The user grants creative freedom for the site and permits use of the middle-school “Got pkg?” poster.

## Evidence on Hand

The CLI README and generated command reference describe supported commands. assets/pkg-logo-light-mode.svg and assets/pkg-logo-dark-mode.svg are supplied identity assets. The source campaign image is got-pkg.png in the user's supplied logo folder. There are no supplied testimonials, adoption figures, performance benchmarks, or customer claims.

The supplied moving-box artwork appears as a decorative image beside the final installation action, optimized at `site/app/assets/moving-box.webp`.
