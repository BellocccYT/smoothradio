# PreMiD

Staging area for the Funkkunst PreMiD Activity.

```
premid/websites/F/Funkkunst/
  metadata.json
  presence.ts
```

Copy `premid/websites/F/Funkkunst` into a clone of
[`PreMiD/Activities`](https://github.com/PreMiD/Activities) at
`websites/F/Funkkunst`, then run
`npx pmd dev Funkkunst`.

The Activity depends on the `data-funkkunst-player` attributes added to
`src/renderer/src/components/PlayerBar.tsx`. Rebuild and redeploy `dist-web` before
testing against funkkunst.de.

See `premid/activity-setup.md` for the full setup, the DOM contract and the
limitations (web only; no live song title).
