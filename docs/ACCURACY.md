# How accurate is this?

Short version: the pass *times* are as good as the orbital elements they come from, which means seconds for a fresh element set and worse as it ages. What a satellite *did* during a pass is mostly inference. The search that finds the passes adds essentially no error of its own; that part is measured below.

## What is computed

For each satellite in `data/catalog.json` that `src/catalog.js` gives a profile, `src/passes.js` runs SGP4 (`vendor/satellite.es.js`) across the window, 7 days back and 24 hours ahead, and looks at one number: the angle at Earth's centre between the satellite and the place. The satellite is "in reach" while that angle is no more than `reachKm(profile, altitude) / 6371`. A **pass** is a closest approach (a local minimum of the angle) that is in reach. Each pass carries:

| field | meaning |
|---|---|
| `t` | time of closest approach, ms |
| `km` | ground distance from the point under the satellite to the place at `t` |
| `t0`, `t1` | when the place came into reach and left it (real threshold crossings, found by root finding to 0.1 s) |
| `side` | place to the left (+1) or right (−1) of the flight path |
| `el` | height of the satellite in the place's sky at `t`, degrees |
| `hdg` | heading of the ground track at `t` |
| `alt` | height above a 6,371 km sphere at `t` |
| `sun` | sun's height above the horizon at the place at `t` |
| `inSwath` | side-looking radar only: place on the right, between the profile's near and far range |

A pass belongs to the window if its closest approach is inside it. `t0` or `t1` can then fall just outside the window.

## What the tiers mean, and do not

The tiers are assigned in `src/app.js` from the pass and the profile.

- **Photographed.** A public archive holds an item from that satellite within 12 minutes of the pass (Sentinel-2, Landsat, Sentinel-1), or, for the weather imagers, the daily mosaic for that satellite and date has data over the place. The first is a real match between a pass and a picture. The second is weaker: one daytime pass per satellite per day, the nearest to overhead, is credited with that day's mosaic. It does not prove that pass, rather than another the same day, supplied those pixels.
- **Probably photographed.** A sensor that the profile says never switches off had the place inside its swath. It does not mean a picture exists. Always-on instruments are still switched off over some areas, in some seasons and during manoeuvres, and a picture full of cloud counts as much as a clear one. For Planet's fleet the pictures exist but are sold, not published.
- **In range.** A sensor that its operator aims was close enough to tilt towards the place. This says nothing about whether it did. For most satellites in this tier on most passes, it did not.
- **Flew over.** A crewed station at least 10° up in the sky, or a daylight camera passing when the sun was below the horizon at the place.

Nothing here says the place was *visible*: cloud, haze and (for cameras) low sun are not modelled beyond the sun-below-horizon test.

## Where the error comes from, largest first

**1. Sensor reach is an assumption per profile.** This decides whether a pass exists at all, and it is the weakest input.
- Fixed swaths (`half`) are nominal figures, constant along the orbit and with altitude.
- Pointable sensors (`off`) get one maximum tilt per family, and several families are guesses. Thirty-six of the 363 searched entries match no rule and are *assumed* to be a daylight camera that tilts 30°. Reach is worked out from the mean altitude in the element set, not the actual height at the pass.
- Imaging radars cannot look straight down, but the profiles give pointable radars no inner limit, so a pass directly overhead still counts as in range.
- The side-looking radar is taken to look right at all times, between two fixed ground ranges.
- The crewed threshold (10° elevation) is a convention about being visible in the sky, not about the ground.

**2. Age of the orbital elements.** SGP4 is run from one element set per satellite, across a window that can start more than a week before its epoch and end days after it. The error is mostly along the track, so it shifts the *time* of a pass much more than its distance; it grows with age and is worst for the lowest satellites, which drag affects most and which manoeuvre. The bundled snapshot is refreshed in the browser when it is over 36 hours old. Seven days back is propagated *backwards* from today's elements; a satellite that manoeuvred during the week is shown as if it had always been on its current orbit. This code base has no way of measuring this error (it would take older element sets to compare against) and none is claimed.

**3. Archive latency and matching.** Archives publish hours to days after a pass, so a recent pass sits in "probably" until its picture appears, and may never be upgraded if the page is not reloaded later. An archive item is matched to a pass by satellite name and a 12-minute window.

**4. SGP4 itself.** It is an analytic model with simplified drag and gravity. Its error is small beside the age of the elements, and it is the same model the elements were fitted with. It can fail outright for a decayed or corrupt element set (see below).

**5. Geometry simplifications.** Small beside the above, listed for completeness:
- Ground distance is on a sphere of radius 6,371 km; the place's direction uses its geocentric latitude. The reach test is against the point radially below the satellite, not the ellipsoid's nadir, a difference of up to about 2 km.
- Sidereal time is a linear formula; it stays within 0.0001° (11 m at the equator) of the IAU-82 series from 2000 to 2040. Polar motion and UT1−UTC are ignored.
- The sun's position is a low-precision formula: declination within 0.01° and longitude within 0.15° at the dates tested. No refraction, no twilight: "dark" is the sun's centre below the geometric horizon at closest approach.
- `alt` is above the mean sphere, so it reads up to 7 km high at the equator and 15 km low at the poles.

## Why the search cannot skip a pass

The central angle is the angle between two unit vectors, so it changes no faster than the two turn:

    |d angle / dt|  ≤  (satellite's angular rate about Earth's centre) + (Earth's rotation rate) × cos(latitude)

The satellite's angular rate is at most speed/radius, which is greatest at perigee. `rateBound` computes it there from the element set's own mean motion and eccentricity, with the perigee lowered 25 km and 2% added, to cover the difference between mean and instantaneous elements and a few days of decay. Across all 363 searched satellites, sampled every 30 s for 8 days, speed/radius never exceeded 97.6% of this bound.

The scan takes a sample, sees how far the angle is from the reach limit, and steps exactly as long as the bound says it would take to get there. Such a step can never land on the other side of a crossing, so nothing is skipped. Close to the limit the steps would shrink for ever, so they stop shrinking at 8 s. A step of 8 s is only ever taken within about 10 mrad (some 65 km) of the limit, and there two more checks apply: a change of sign between samples is a crossing, located to 0.1 s; and a dip between two out-of-reach samples (a grazing pass shorter than 8 s) shows as a sample no higher than its neighbours, which is then refined and tested.

That last check is the only step that leans on more than the rate bound: it assumes one satellite does not make two separate closest approaches to the same point within 16 s. A satellite covers about one degree of nearly straight ground track in that time, and successive approaches are an orbit apart.

Two safeguards sit behind the bound. Every sample checks speed/radius against it; if one ever exceeds it, that satellite is searched again with sqrt(2·GM/r³) at 80 km altitude, which holds for any closed orbit above that height. And the previous fixed figure of 0.0013 rad/s is gone: it does bound everything in the bundled catalogue (largest seen 0.001245 with Earth's rotation), but not an eccentric orbit with a low perigee, where the tests measure 0.001357.

**Bad element sets.** Where SGP4 returns nothing, or places the satellite below 80 km (it has re-entered), the time is treated as having no data. The scan walks on a minute at a time until the model recovers, instead of abandoning the rest of the window. A stay in reach that runs into such a gap is reported only if its closest approach had valid data on both sides. A satellite with no valid data yields no passes; nothing in the interface says so.

## Measured agreement

Reference: step each satellite one second at a time, take every local minimum of the angle, compare with the reach limit, and walk outward to the threshold crossings. It shares no logic with the search. Run by `node --test` (`test/passes.test.mjs`).

| test | result |
|---|---|
| 13 real satellites × 6 places (Lisbon, Longyearbyen 78°N, Alert 82.5°N, the equator, the South Pole, Sydney) × 2 days | 386 passes: none missed, none invented |
| closest-approach time, search vs reference | within 82 ms; the reference is the coarser of the two (against a millisecond-level minimum the search is within 2 ms, the reference within 50 ms) |
| `t0`/`t1` vs true threshold crossings | within 46 ms |
| distance at closest approach | within 1.2 m (passes not directly overhead) |
| 2 synthetic eccentric orbits, perigee near 200 km, 3 reach widths × 6 places | 120 passes: none missed, none invented |
| reach so wide the place never leaves it (3,500 km from the pole) | every orbit's approach reported |
| element set that fails 2 days after epoch | all 36 earlier passes found, no crash |
| orbits that drop into no-data every revolution | all 26 passes with clean data found |
| window cut at arbitrary instants, including 50 ms either side of a closest approach | same passes as the uncut window, none lost or doubled |

A pass whose closest approach is within 6 m of the reach limit, or within a second of the window's edge, may fall either way; the tests allow that.

Against the search this one replaced, over the full catalogue and the 8-day window at seven places (Lisbon, Longyearbyen, Alert, Tromsø, the equator, both poles): the same passes everywhere except at the window's edges. The old search invented up to three passes per place in the first 20 s (a satellite already receding was stamped with a "closest approach" 19.8 s before the window opened, at the wrong distance) and missed one whose closest approach was 8.8 s before the window closed. Its `t0`/`t1` were estimates and differed from the real crossings by 0.9 s on average and up to 13 s. In the interior of the window it missed nothing in these runs.

Speed, full catalogue (363 satellites), 8 days, best of five in Node 24 on the development machine: Lisbon 160 ms before, 139 ms after; Longyearbyen 327 ms before, 288 ms after. In headless Chrome, as a module worker: 150 ms before, 136 ms after for Lisbon.

## Not verified

- Absolute accuracy against where satellites really were. Everything above compares the search with SGP4 itself, not with the sky.
- The reach figures in `src/catalog.js`. The tests check they are positive, finite and short of the horizon, not that they are right.
- Catalogues other than the bundled snapshot.
