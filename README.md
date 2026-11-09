Código para download de musicas do music.youtube

## Firefox extension

### Zip the extension to the Downloads folder

Run from the project root. The files must be at the root of the zip (not inside a folder), so the command enters `firefoxExtension` first:

```bash
cd firefoxExtension
zip -r ~/Downloads/firefoxExtension.zip .
```

If a zip with that name already exists, `zip` updates it in place. Remove the old one first (`rm ~/Downloads/firefoxExtension.zip`) for a clean archive.

### Load it as a temporary add-on

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on...**.
3. Select `~/Downloads/firefoxExtension.zip` (selecting `firefoxExtension/manifest.json` directly also works, without zipping).

Temporary add-ons are removed when Firefox closes, so repeat these steps after restarting the browser.
