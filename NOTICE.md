# Third-party material

Bundled in this repository:

- **satellite.js 5.0.0** (`vendor/satellite.es.js`). MIT licence, (c) 2013 Shashwat Kandadai and UCSC. Licence text in `vendor/LICENSE-satellite.js.md`.
- **Archivo typeface** (`vendor/fonts/`). SIL Open Font Licence 1.1.
- **Orbital elements** (`data/catalog.json`, `data/swarm.tle`). From CelesTrak.
- **City list** (`data/places.json`). Derived from GeoNames cities15000, licence CC BY 4.0, https://www.geonames.org/.
- **Earth textures** (`data/earth-4k.jpg`, `data/night-4k.jpg`). NASA Blue Marble and Black Marble, via NASA Global Imagery Browse Services.

Fetched by the browser at run time, not stored here:

- Sentinel-2 and Sentinel-1: contains modified Copernicus Sentinel data, via Microsoft Planetary Computer.
- Landsat: NASA/USGS, via Microsoft Planetary Computer.
- Weather mosaics, cloud cover, GOES and Himawari frames: NASA Global Imagery Browse Services (NOAA and JMA data).
- Meteosat frames: EUMETSAT.
- Place search: Photon by komoot, built on OpenStreetMap data (ODbL).
