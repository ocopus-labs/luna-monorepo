# India's boundary on our maps

Status: in force from VIZ-6 (charts v2, 2026-10-30). Owner: whoever changes
`packages/ui/src/charts/geo/data/`.

## The rule

Every map of India we publish, on its own or inside the world map, shows
India's external boundary **as the Survey of India depicts it**: all of
Jammu and Kashmir and Ladakh, including the areas under Pakistan's
occupation (PoK, Gilgit-Baltistan), the Shaksgam valley and Aksai Chin, and
all of Arunachal Pradesh.

Why it is a legal matter for us, not a style choice:

- **Criminal Law Amendment Act, 1961, s. 2(2)** (inserted by Act 9 of 1990):
  "Whoever publishes a map of India, which is not in conformity with the
  maps of India as published by the Survey of India, shall be punishable
  with imprisonment which may extend to six months, or with fine, or with
  both." Cognizance only on a complaint by the Government (s. 2(3)).
  [MHA text](https://www.mha.gov.in/sites/default/files/CriminalLawAmendmentAct1961.pdf),
  [Indian Kanoon](https://indiankanoon.org/doc/496978/).
- **Guidelines for acquiring and producing geospatial data (DST, 15 Feb 2021), para xiii:**
  "For political Maps of India of any scale including national, state and
  other boundaries, SoI published maps or SoI digital boundary data are the
  standard to be used, which shall be made easily downloadable for free and
  their digital display and printing shall be permissible. Others may
  publish such maps that adhere to these standards."
  [DST PDF](https://dst.gov.in/sites/default/files/Final%20Approved%20Guidelines%20on%20Geospatial%20Data_0.pdf).
  The National Geospatial Policy 2022 keeps the Survey of India as the
  custodian of the national boundary.

## The source we use

| Layer                 | Source                                                                                                                                                                                                                                                                                                                  | Licence                                                                                                                                                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| India: states and UTs | Survey of India administrative boundaries (Online Maps Portal, onlinemaps.surveyofindia.gov.in › Digital Products, free shapefiles), republished as `SOI_States` by the DataMeet community in [ramSeraph/indian_admin_boundaries](https://github.com/ramSeraph/indian_admin_boundaries/releases/tag/states), 2023-12-11 | CC0 1.0 ([DATA_LICENSE](https://github.com/ramSeraph/indianopenmaps/blob/main/DATA_LICENSE.md)); credit to DataMeet and the Survey of India requested. Display and printing of SoI boundary data permitted by the 2021 Guidelines, para xiii |
| India: districts      | the same, `SOI_Districts` ([release](https://github.com/ramSeraph/indian_admin_boundaries/releases/tag/districts)), with LGD district codes                                                                                                                                                                             | as above                                                                                                                                                                                                                                     |
| Other countries       | [Natural Earth](https://www.naturalearthdata.com/blog/admin-0-countries-point-of-views/) 1:10m Admin 0 Countries, **India's point of view** (`ne_10m_admin_0_countries_ind`, v5.1.1, from [nvkelso/natural-earth-vector](https://github.com/nvkelso/natural-earth-vector))                                              | public domain ([terms](https://www.naturalearthdata.com/about/terms-of-use/))                                                                                                                                                                |

Attribution on every map: "Boundaries: Survey of India." (world map: "…
(India), Natural Earth (other countries)."). Also in `THIRD_PARTY_NOTICES.md`
and `packages/ui/src/charts/NOTICE.md`. The in-app `/credits` page gets the
entry with the first page that ships a map (VIZ-6 makes no app page changes).

### Candidates considered

- **Survey of India directly** (Online Maps Portal; data.gov.in): the
  authoritative source, free, display permitted by the 2021 Guidelines. The
  portal needs a registered download; the DataMeet republication above is
  the same SoI layers, unmodified apart from the format (GeoJSONL), and
  states the SoI portal as its source. Chosen (through that republication).
- **DataMeet `datameet/maps`** (`States/Admin2`, CC BY 4.0): scraped from the
  Election Commission's polling-station site, updated "as per latest SOI
  map" for J&K/Ladakh in 2021, but the project page itself warns of shifted
  data and wrong names, and `Districts/` is Census 2011 (pre-2019 J&K, no
  DNH&DD merger). Not chosen; its `Survey-of-India-Index-Maps/IndiaBoundary`
  (the SoI app download of 2018) is used below as an independent check.
- **Natural Earth India POV**: India's de jure claim lines, public domain, but
  1:10m generalised and not the SoI's own data. Used for the other
  countries only, and as a second check.

## How it is built

`packages/ui/scripts/build-geo.mjs` (run by hand; mapshaper 0.6.121 at build
time only):

1. reads `SOI_States` / `SOI_Districts`, gives each state its ISO 3166-2:IN
   code (2023 set) from its LGD code, and each district its LGD code
   (Mirpur and Muzaffarabad, which LGD has no code for, get
   `IN-JK-MIRPUR` / `IN-JK-MUZAFFARABAD`);
2. keeps the Survey of India's four inter-state tracts whose boundary is
   undetermined (MP–Gujarat, MP–Rajasthan, Rajasthan–Gujarat, WB–Bihar–
   Jharkhand) as their own, quiet, non-data features, so India's area has no
   holes;
3. drops islands under 0.5 km², then simplifies (Visvalingam, weighted,
   every feature kept; the small UTs at a finer level so Lakshadweep keeps
   ten islands and Puducherry its four parts), ~110 m precision;
4. dissolves the states into India's outline; the world map is Natural
   Earth's India POV without its India and Antarctica, every neighbour
   **cut back to the SoI outline** (`-erase`), and the SoI outline added as
   India (`IN`).

Result (raw / gzip): states 265 KB / 68 KB, districts 839 KB / 224 KB, world
109 KB / 32 KB.

## How the boundary was verified

1. **Point checks**, in `packages/ui/test/geo-boundary.test.ts` (run with the
   ui tests, so a replaced or re-simplified asset that loses territory
   fails): Gilgit, Skardu, Hunza, the Shaksgam valley, Aksai Chin and
   Siachen fall inside India and in Ladakh; Muzaffarabad and Mirpur in Jammu
   and Kashmir; Tawang and Kibithu in Arunachal Pradesh; Port Blair,
   Chandigarh, Silvassa and Puducherry in their UTs; each of them inside
   India on the world map and in **no other country** there, and inside a
   district on the districts map. Islamabad, Lahore, Lhasa, Hotan,
   Kathmandu and Dhaka are outside India. The test also asserts all 36
   states and UTs (the 2019 J&K/Ladakh split and the 2020 DNH&DD merger;
   no `IN-DN` / `IN-DD`) and an LGD code on every district but the two above.
2. **Area**: the dissolved outline is 3,284,970 km² before simplification and
   3,283,430 km² as shipped, against India's official 3,287,263 km² (which
   counts the same PoK, Gilgit-Baltistan, Shaksgam and Aksai Chin areas); an
   outline of only the area India administers would be about 3.09 million km².
3. **Overlap with an independent SoI download**: area intersection over
   union against the SoI app's `IndiaBoundary` (2018, mirrored in
   `datameet/maps/Survey-of-India-Index-Maps`): 0.9962 before simplification,
   0.9934 as shipped; against Natural Earth's India POV India: 0.9889.
4. **By eye** in the Storybook stories (`Charts/Geo`), light and dark: the
   northern boundary runs round Gilgit-Baltistan and Aksai Chin, and
   Arunachal Pradesh is whole.

## The world map

India's point of view throughout: Natural Earth's `_ind` worldview (the
POV files follow each country's de jure claims), India replaced by the SoI
outline and its neighbours cut back to it, so Pakistan shows no PoK and
China no Aksai Chin or Shaksgam. Other disputed areas follow Natural
Earth's India POV. Specks the simplification empties (Vatican City and a few
reefs) are not drawn; a figure for them is named in the map's note.

## Changing the data

Re-run `build-geo.mjs` with the new release (paths in its header), then the
ui tests: `geo-boundary.test.ts` must pass unchanged. Record the release date
and the new figures above. Never hand-edit the assets, and never take a
boundary from OpenStreetMap, Mapbox base styles or a default Natural Earth
layer for India.
