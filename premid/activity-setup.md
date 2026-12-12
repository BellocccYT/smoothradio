# Funkkunst — PreMiD Activity

`premid/websites/F/Funkkunst/` is a drop-in activity for [PreMiD](https://premid.app/). It shows the
station you are listening to on **funkkunst.de** in Discord.

> PreMiD only sees browser tabs. It does **not** work with the Electron desktop app —
> that app already has its own Discord Rich Presence.

## What it shows

| Discord field  | Source                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------- |
| Details        | `Hört <Sender>`                                                                                |
| State          | current song (`Artist - Title`) when available, otherwise tags / `Live Radio` / `Pausiert`      |
| Large image    | station favicon (https only), otherwise the Funkkunst logo                                     |
| Large image text | station tags while a song is shown, otherwise the station name                               |
| Small image    | Play / Pause                                                                                   |
| Elapsed time   | `data-started-at` while playing                                                                |
| Browsing state | `Entdeckt Sender`, `Sucht nach Sendern`, `In den Favoriten`, `Im Verlauf`, `Stöbert in Genres` |

Song titles come from the station's public web API when one exists (e.g. DASDING,
SomaFM, WDR, JAM FM); stations without one still show station + tags. The browser
build cannot read ICY headers, so the activity never invents a title.

## Setup

1. Create a Discord application at
   <https://discord.com/developers/applications> → **New Application**. Copy the
   **Application ID**. The existing Funkkunst desktop app can reuse the same app.
2. Replace both placeholders:
   - `presence.ts` → `clientId: '…'` with the **Application ID**
   - `metadata.json` → `author.id` with your **Discord user ID** (not the app ID)
3. Clone the Activity repository and copy the staging files into it:

   ```bash
   git clone https://github.com/PreMiD/Activities.git
   cd Activities
   cp -r /path/to/smoothradio/premid/websites/F/Funkkunst/. websites/F/Funkkunst/
   npm install
   ```

4. Install the [PreMiD extension](https://premid.app/downloads), enable
   **Activity Developer Mode** in its settings, then run:

   ```bash
   npx pmd dev Funkkunst
   ```

5. Open <https://funkkunst.de>, start a station, and check your Discord profile.
   The page must be the newly deployed build with the `data-funkkunst-player`
   attributes (see below).

6. When it works, open a PR against `PreMiD/Activities`.

## DOM contract

The website exposes a stable node; the Activity must not scrape Tailwind classes:

```html
<footer
  data-funkkunst-player
  data-station="SomaFM Groove Salad"
  data-playing="true"
  data-track="Bonobo - Kerala"
  data-tags="Chill · Downtempo · Ambient"
  data-favicon="https://…"
  data-started-at="1730000000000"
  data-view="home"
></footer>
```

- `data-station` — empty when nothing is selected
- `data-playing` — `"true"` / `"false"`
- `data-track` — current song from the station's public API, empty when unknown
- `data-tags` — up to three station tags, already joined with `·`
- `data-favicon` — station favicon, may be empty or `http://` (ignored)
- `data-started-at` — epoch ms of the current listening session
- `data-view` — `home`, `search`, `favorites`, `history`, `genre`

The node lives in `src/renderer/src/components/PlayerBar.tsx` and stays mounted in the
fullscreen player, so the presence keeps working while the now-playing view is open.

## Notes

- The desktop app and PreMiD can both set a Discord activity; Discord shows the most
  recent one. Use one at a time.
- The logo and thumbnail in `metadata.json` are hosted on i.imgur.com (both 512x512);
  the normal merge procedure transfers them to the PreMiD CDN. The same files are served
  from `funkkunst.de/premid/` for local preview.
- The Activity is non-commercial and has no tracking; it only reads the current DOM.
