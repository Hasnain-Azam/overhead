// What each satellite is and how it looks at the ground.
//
// kind   swath   camera that is always on, looking straight down; `half` = half swath width, km
//        side    always-on sensor looking to one side; ground range `min`..`max` km, to the right
//        steer   camera the operator points; `off` = furthest it tilts from straight down, degrees
//        crewed  people on board, no survey camera
//        geo     parked over the equator, staring at one hemisphere
// night  true when the sensor still works in the dark (radar, infrared)
// archive  where its pictures are published, if anywhere public

const R = 6371;

const RULES = [
  // Non-imagers that share the same CelesTrak groups: altimeters, sounders, tech demos.
  [/^(JASON|SARAL|SMOS|SMAP|SWOT|ICESAT|GPM|AURA|GOSAT|MICROCARB|SCD |IONOSFERA|CYGFM|TIANMU|SENTINEL-6|SENTINEL-5P|BIOMASS|SCATSAT|HAIYANG-2|.*TUBSAT|TECHSAT|SRMSAT|EXACTVIEW|ARKTIKA|WSF-M|PATHFINDER|KENT RIDGE|LAPAN|HODOYOSHI|SHIYAN|TANAGER)/, null],

  [/^SENTINEL-1B/, null], // failed in 2021

  // Always on, public archive.
  [/^SENTINEL-2/, { kind: 'swath', half: 150, sensor: 'optical', archive: 's2', who: 'European Space Agency', what: 'Colour camera, 10 m a pixel. Always on over land in daylight.' }],
  [/^LANDSAT [89]/, { kind: 'swath', half: 95, sensor: 'optical', archive: 'landsat', who: 'NASA and the US Geological Survey', what: 'Colour and thermal camera, 30 m a pixel. Always on over land in daylight.' }],
  [/^SENTINEL-1/, { kind: 'side', min: 220, max: 680, sensor: 'radar', night: true, archive: 's1', who: 'European Space Agency', what: 'Imaging radar looking off to its right. Sees through cloud and darkness.' }],
  [/^SUOMI NPP/, { kind: 'swath', half: 1500, sensor: 'weather', night: true, archive: 'gibs:VIIRS_SNPP_CorrectedReflectance_TrueColor', who: 'NASA and NOAA', what: 'Weather imager with a 3,000 km wide view, 375 m a pixel.' }],
  [/^NOAA 20/, { kind: 'swath', half: 1500, sensor: 'weather', night: true, archive: 'gibs:VIIRS_NOAA20_CorrectedReflectance_TrueColor', who: 'NOAA', what: 'Weather imager with a 3,000 km wide view, 375 m a pixel.' }],
  [/^NOAA 21/, { kind: 'swath', half: 1500, sensor: 'weather', night: true, archive: 'gibs:VIIRS_NOAA21_CorrectedReflectance_TrueColor', who: 'NOAA', what: 'Weather imager with a 3,000 km wide view, 375 m a pixel.' }],
  [/^AQUA$/, { kind: 'swath', half: 1165, sensor: 'weather', night: true, archive: 'gibs:MODIS_Aqua_CorrectedReflectance_TrueColor', who: 'NASA', what: 'Climate imager with a 2,330 km wide view, 250 m a pixel.' }],
  [/^TERRA$/, { kind: 'swath', half: 1165, sensor: 'weather', night: true, archive: 'gibs:MODIS_Terra_CorrectedReflectance_TrueColor', who: 'NASA', what: 'Climate imager with a 2,330 km wide view, 250 m a pixel.' }],

  // Always on, archive not matched here.
  [/^SENTINEL-3/, { kind: 'swath', half: 635, sensor: 'weather', night: true, who: 'European Space Agency', what: 'Ocean and land colour imager, 300 m a pixel, plus a thermal scanner.' }],
  [/^METOP/, { kind: 'swath', half: 1450, sensor: 'weather', night: true, who: 'EUMETSAT', what: 'Polar weather imager with a 2,900 km wide view.' }],
  [/^NOAA 1[5-9]/, { kind: 'swath', half: 1450, sensor: 'weather', night: true, who: 'NOAA', what: 'Polar weather imager with a 2,900 km wide view.' }],
  [/^FENGYUN 3/, { kind: 'swath', half: 1400, sensor: 'weather', night: true, who: 'China Meteorological Administration', what: 'Polar weather imager with a 2,800 km wide view.' }],
  [/^METEOR-M/, { kind: 'swath', half: 1400, sensor: 'weather', night: true, who: 'Roscosmos', what: 'Polar weather imager with a 2,800 km wide view.' }],
  [/^DMSP/, { kind: 'swath', half: 1500, sensor: 'weather', night: true, who: 'US Space Force', what: 'Military weather imager. Known for photographing city lights at night.' }],
  [/^(FLOCK|DOVE|SUPERDOVE)/, { kind: 'swath', half: 13, sensor: 'optical', who: 'Planet Labs', what: 'One of a fleet that photographs all land every day at 3 m a pixel. The archive is sold, not public.' }],
  [/^(GAOFEN-1( |$)|GAOFEN-6)/, { kind: 'swath', half: 400, sensor: 'optical', who: 'China National Space Administration', what: 'Wide-field colour camera, 16 m a pixel.' }],
  [/^RESOURCESAT/, { kind: 'swath', half: 370, sensor: 'optical', who: 'Indian Space Research Organisation', what: 'Wide-field colour camera, 56 m a pixel.' }],
  [/^CBERS/, { kind: 'swath', half: 430, sensor: 'optical', who: 'China and Brazil', what: 'Wide-field colour camera, 64 m a pixel.' }],

  // Radar the operator points.
  [/^(COSMO-SKYMED|CSG-)/, { kind: 'steer', off: 50, sensor: 'radar', night: true, who: 'Italian Space Agency and Ministry of Defence', what: 'Imaging radar, down to 1 m a pixel.' }],
  [/^(TERRASAR|TANDEM)/, { kind: 'steer', off: 45, sensor: 'radar', night: true, who: 'German Aerospace Center', what: 'Imaging radar, down to 25 cm a pixel.' }],
  [/^RADARSAT/, { kind: 'steer', off: 49, sensor: 'radar', night: true, who: 'Canadian Space Agency', what: 'Imaging radar, down to 1 m a pixel.' }],
  [/^ALOS/, { kind: 'steer', off: 50, sensor: 'radar', night: true, who: 'Japan Aerospace Exploration Agency', what: 'Imaging radar, down to 3 m a pixel.' }],
  [/^ICEYE/, { kind: 'steer', off: 45, sensor: 'radar', night: true, who: 'ICEYE', what: 'Commercial imaging radar, down to 25 cm a pixel.' }],
  [/^CAPELLA/, { kind: 'steer', off: 45, sensor: 'radar', night: true, who: 'Capella Space', what: 'Commercial imaging radar, down to 25 cm a pixel.' }],
  [/^UMBRA/, { kind: 'steer', off: 50, sensor: 'radar', night: true, who: 'Umbra', what: 'Commercial imaging radar, down to 16 cm a pixel.' }],
  [/^(ARIRANG-5|KOMPSAT-5)/, { kind: 'steer', off: 45, sensor: 'radar', night: true, who: 'Korea Aerospace Research Institute', what: 'Imaging radar, down to 1 m a pixel.' }],
  [/^(GAOFEN-3|GAOFEN-12)/, { kind: 'steer', off: 45, sensor: 'radar', night: true, who: 'China National Space Administration', what: 'Imaging radar, down to 1 m a pixel.' }],

  // Cameras the operator points.
  [/^(WORLDVIEW|GEOEYE|LEGION)/, { kind: 'steer', off: 45, sensor: 'optical', who: 'Maxar', what: 'Commercial camera that sees down to about 30 cm a pixel.' }],
  [/^PLEIADES NEO/, { kind: 'steer', off: 45, sensor: 'optical', who: 'Airbus', what: 'Commercial camera that sees down to 30 cm a pixel.' }],
  [/^PLEIADES/, { kind: 'steer', off: 45, sensor: 'optical', who: 'Airbus and the French space agency', what: 'Camera that sees down to 50 cm a pixel.' }],
  [/^SPOT/, { kind: 'steer', off: 30, sensor: 'optical', who: 'Airbus', what: 'Commercial camera, 1.5 m a pixel.' }],
  [/^(SKYSAT|PELICAN)/, { kind: 'steer', off: 30, sensor: 'optical', who: 'Planet Labs', what: 'Commercial camera that sees down to 50 cm a pixel, and shoots video.' }],
  [/^JILIN/, { kind: 'steer', off: 30, sensor: 'optical', who: 'Chang Guang Satellite Technology', what: 'Commercial camera, under 1 m a pixel, some shooting video.' }],
  [/^YAOGAN/, { kind: 'steer', off: 40, sensor: 'optical', who: "China's military", what: 'Reconnaissance satellite. What it carries is not published.' }],
  [/^GAOFEN/, { kind: 'steer', off: 35, sensor: 'optical', who: 'China National Space Administration', what: 'High-resolution camera, down to under 1 m a pixel.' }],
  [/^CARTOSAT|^IRS-P5/, { kind: 'steer', off: 26, sensor: 'optical', who: 'Indian Space Research Organisation', what: 'Mapping camera, down to 25 cm a pixel.' }],
  [/^(ARIRANG|KOMPSAT|CAS500)/, { kind: 'steer', off: 30, sensor: 'optical', who: 'Korea Aerospace Research Institute', what: 'Camera that sees down to 50 cm a pixel.' }],
  [/^GOKTURK/, { kind: 'steer', off: 30, sensor: 'optical', who: "Turkey's Ministry of Defence", what: 'Reconnaissance camera, down to 80 cm a pixel.' }],

  // People.
  [/^ISS \(ZARYA\)/, { kind: 'crewed', sensor: 'crew', name: 'International Space Station', who: 'NASA, Roscosmos, ESA, JAXA and CSA', what: 'A crewed laboratory. The crew take photos by hand, but nothing on board surveys the ground.' }],
  [/^CSS \(TIANHE\)/, { kind: 'crewed', sensor: 'crew', name: 'Tiangong space station', who: 'China Manned Space Agency', what: 'A crewed laboratory. Nothing on board is known to survey the ground.' }],
];

const GEO_WHO = [
  [/^GOES|^EWS-G/, 'NOAA'], [/^HIMAWARI/, 'Japan Meteorological Agency'], [/^METEOSAT|^MTG/, 'EUMETSAT'],
  [/^FENGYUN/, 'China Meteorological Administration'], [/^INSAT/, 'Indian Space Research Organisation'],
  [/^GEO-KOMPSAT/, 'Korea Meteorological Administration'], [/^ELEKTRO/, 'Roscosmos'], [/^GAOFEN-4/, 'China National Space Administration'],
];

export function meanMotion(l2) { return parseFloat(l2.slice(52, 63)); } // revolutions a day

// Mean altitude from mean motion, km.
export function meanAltitude(l2) {
  const n = (meanMotion(l2) * 2 * Math.PI) / 86400;
  return Math.cbrt(398600.4418 / (n * n)) - R;
}

export function classify(name, l2) {
  const up = name.toUpperCase();
  const n = meanMotion(l2);
  if (n > 0.95 && n < 1.05) {
    const who = GEO_WHO.find(([re]) => re.test(up));
    if (!who) return null;
    return { kind: 'geo', sensor: 'weather', night: true, who: who[1], what: 'Parked 35,786 km above the equator, photographing its whole side of the planet every few minutes.' };
  }
  if (n < 11) return null; // not low Earth orbit
  for (const [re, profile] of RULES) if (re.test(up)) return profile && { night: false, ...profile };
  // Anything else in the Earth-resources group: assume a pointable camera.
  return { kind: 'steer', off: 30, sensor: 'optical', night: false, who: null, what: 'Earth-imaging satellite. Its operator does not publish where it points.' };
}

// How far from the ground track (km) this satellite can see, at altitude `alt` km.
export function reachKm(profile, alt) {
  if (profile.kind === 'swath') return profile.half;
  if (profile.kind === 'side') return profile.max;
  const ratio = R / (R + alt);
  if (profile.kind === 'steer') {
    const t = (profile.off * Math.PI) / 180;
    const s = Math.min(1, Math.sin(t) / ratio);
    return R * (Math.asin(s) - t);
  }
  // crewed: counted when at least 10 degrees above your horizon
  const el = (10 * Math.PI) / 180;
  return R * (Math.acos(ratio * Math.cos(el)) - el);
}

const CASED = { ICEYE: 'ICEYE', COSMO: 'COSMO', SKYMED: 'SkyMed', WORLDVIEW: 'WorldView', GEOEYE: 'GeoEye', SKYSAT: 'SkySat', TERRASAR: 'TerraSAR', TANDEM: 'TanDEM', RADARSAT: 'RADARSAT', METOP: 'MetOp', PLEIADES: 'Pléiades' };

// "WORLDVIEW-3 (WV-3)" -> "WorldView-3". Short all-caps tokens (NOAA, CSG, 2A) are left alone.
export function displayName(name, profile) {
  if (profile?.name) return profile.name;
  return name.replace(/\s*\(.*?\)\s*/g, ' ').trim().split(/([ -])/)
    .map((w) => CASED[w] ?? (/^[A-Z]{5,}$/.test(w) ? w[0] + w.slice(1).toLowerCase() : w)).join('');
}
