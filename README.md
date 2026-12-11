# Overhead

Name any place on Earth. Overhead lists every satellite that had it in view in the last 7 days and the ones due in the next 24 hours, says which of them photographed it, and shows the pictures.

![Overhead showing a week of satellite passes over a place, with the globe, a picture from Sentinel-2 and the week strip](docs/screenshot.png)

Everything runs in the browser. There is no server, no build step and nothing to install.

## Run it

It has to be served over HTTP, because ES modules and web workers do not load from `file://`:

    python3 -m http.server 8000
    # then open http://localhost:8000

## What it does

- **Passes.** Replays a week of orbits for about 450 Earth-observation satellites and sorts each pass into one of four kinds: photographed (a public picture exists), probably photographed, in range, or flew over.
- **Pictures.** Finds the real pictures in public archives: Sentinel-2, Landsat, Sentinel-1 radar, daily weather mosaics, and frames from the Meteosat, GOES and Himawari weather satellites. A gallery and a full-screen viewer show them.
- **Globe.** A WebGL globe with day and night sides, recent real cloud cover, about 15,000 satellites drawn where they are now, pass tracks and a replay.
- **Right now.** Which satellites have the place in reach at this moment, with countdowns.
- **Naked eye.** When the ISS, Tiangong and Hubble can be seen over the next 5 days, and where to look.
- **Compare.** Two places side by side.
- **Saved places and alerts.** Notifications before upcoming passes while the page is open, and a calendar file for the rest.
- **Year by year.** One clear picture a year since 2016, which can be saved as a video.
- **Links.** A place, a single pass or a comparison can be shared as a link.

`docs/ACCURACY.md` explains what is computed, how far to trust it, and what each kind of pass does and does not claim.

## Tests

    node --test

Node 20 or later. The tests use only Node's built-in runner.

## Refresh the bundled data

    node scripts/fetch-catalog.mjs   # orbital elements, from CelesTrak
    node scripts/build-places.mjs    # city list, from GeoNames

The page also refreshes the orbital elements itself when the bundled copy is more than 36 hours old.

## What is in here

- `src/passes.js` finds the passes; `src/worker.js` runs it off the main thread
- `src/catalog.js` says what each satellite is and how wide it sees
- `src/imagery.js` talks to the image archives and the place search; `src/places.js` searches the bundled city list
- `src/map.js` draws the globe, `src/clouds.js` its clouds, `src/swarm.js` the satellites around it, `src/strip.js` the week strip
- `src/features/` holds the live view, naked-eye predictions, comparison, and saved places and alerts
- `src/lapse-video.js` records the year-by-year video
- `src/app.js` is the page itself
- `tools/shot.mjs` drives a headless Chrome for screenshots and checks

## Outside services the browser calls

CelesTrak (orbits), Photon (place search), Microsoft Planetary Computer (Sentinel-2, Landsat, Sentinel-1), NASA GIBS (weather mosaics, clouds, base map) and EUMETSAT (Meteosat frames). City names are matched against the bundled list first; other text goes to Photon, and the coordinates of the place go to the image archives. Saved places and alert settings stay in the browser.

## Credits

See `NOTICE.md` for the licences of the bundled library, typeface and data.

## Licence

MIT. See `LICENSE`.
