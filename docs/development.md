# Building and development

[← Back to the README](../README.md)

You need [Node.js](https://nodejs.org) 20 or later.

## Run from source

```bash
npm install
npm run app
```

## Build the installer

```bash
npm install
npm run dist
```

This builds `release/Scriptwright-Setup-<version>.exe`. The installer is
per-user (no admin needed). It adds Start menu and desktop shortcuts and
opens `.fountain` files in Scriptwright. Uninstall it from Windows Settings ›
Apps. The installer isn't code-signed, so SmartScreen asks first: choose
**More info › Run anyway**.

Opening a script from Explorer while Scriptwright is running opens it in the
existing window.

**Updates.** Installers from `npm run dist` don't update themselves; install a
newer version over the old one. For your own machine, `npm run dist:local`
builds an installer that remembers its `release/` folder and records each build
in `release/latest.json`. The installed app watches that folder: when a newer
build appears, an **Update to x.y.z** button shows in the toolbar, and
clicking it installs silently and restarts. The installer only runs if its
SHA-512 matches the one the build recorded. Help › Check for Updates checks at
once. `dist:local` installers are for your own machine only; use `npm run dist`
for ones you share.

## Check your changes

```bash
npm run typecheck
npm run build
```

## Command line

```bash
node dist/cli.js info script.fountain
node dist/cli.js pages script.fountain 1 3
node dist/cli.js convert script.fdx script.fountain
node dist/cli.js bench <folder-of-pdfs>
```

`bench` imports each PDF, re-paginates it and compares page counts with the
original: a regression check for the paginator against real scripts.
