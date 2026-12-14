# Livvy's Library Console

A private-ish editor for Livvy's Library: https://livtheron.github.io/livvys-library-console/

Write, edit and delete posts, add cover images and photos, edit the section introductions and the
favourites shelf, then press **Publish to website**. Publishing makes one commit to
`livtheron/livvys-library` (updating `content/site.json` and any new images), and GitHub Pages
rebuilds the site within about a minute.

## Getting started on a new device

The console needs a GitHub fine-grained personal access token:

1. Open https://github.com/settings/personal-access-tokens/new
2. Name: `Livvy's Library Console`. Expiration: the longest offered.
3. Repository access: **Only select repositories** → `livvys-library`.
4. Permissions → Repository permissions → **Contents: Read and write**.
5. Generate, copy, and paste it into the console.

The key is stored only in that browser. Anyone without a key sees just the sign-in card.
Unpublished edits (and photos) are kept in the browser until you publish.

The console loads the website's own styles from `../livvys-library/`, so it must stay on the same
GitHub Pages domain as the website.
