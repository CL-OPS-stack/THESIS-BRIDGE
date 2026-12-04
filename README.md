# Thesis Bridge

An Android app that connects a thesis workflow on a tablet:

**Zotero → Rectoly → Logseq → Novelist**

- **Sources:** pulls your highlights and comments (made in Rectoly or the Zotero app) from your Zotero thesis collection and writes one Logseq page per source, grouped by what each highlight colour means to you. Every quote gets a stable block id, so your block references keep working after each sync.
- **Draft:** turns a Logseq outline page into scenes for Novelist. Each top-level bullet is one scene, and block references become the quoted text. Citations can stay as Zotero Scannable Cite markers or be formatted as footnotes or in-text citations.
- **Bibliography:** a formatted bibliography from Zotero (Chicago, MLA, APA, Harvard), ready to paste into WPS Office.

## Install

1. Open the **Releases** page of this repository on your tablet and download `ThesisBridge.apk` from **latest**.
2. Open the file and allow “install unknown apps” for your browser or Files app. On Huawei, turn off Pure Mode if it blocks the install.
3. New versions install over the old one; your settings are kept.

Needs an Android-based tablet (HarmonyOS 4.x or Android 7+). HarmonyOS NEXT / 5 / 6 cannot run Android apps.

## Setup in the app

1. Make a Zotero API key at zotero.org/settings/keys/new with library and notes access, then paste it.
2. Choose your thesis collection.
3. Choose your Logseq graph folder (the one holding `pages` and `journals`). Use a file-based (Markdown) graph, not the Logseq DB beta.
4. Name your highlight colours.

## Notes

- Pages written by the app are named `source-<ZoteroKey>.md` and are rewritten on each sync. Keep your own thinking on other pages.
- The app only reads from Zotero; it never changes your library.
- Personal library only (no group libraries yet).

## Building

Every push to `main` builds the APK with GitHub Actions (`.github/workflows/build.yml`) and publishes it under Releases → latest. `app/thesisbridge.keystore` is a signing key used only for this personal app so updates install over each other.
