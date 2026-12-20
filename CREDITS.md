# Credits and third-party licences

SnowCare's own code is MIT-licensed (see `LICENSE`). It depends on the following open-source projects and data. No third-party code was copied into this repository; the projects below are used as packaged dependencies.

## Frontend

| Project | Use | Licence |
|---|---|---|
| [React](https://react.dev) / React DOM | UI | MIT |
| [MapLibre GL JS](https://maplibre.org) | Map rendering | BSD-3-Clause |
| [Recharts](https://recharts.org) | Comparison chart | MIT |
| [Tailwind CSS](https://tailwindcss.com) | Styling | MIT |
| [Vite](https://vitejs.dev) and @vitejs/plugin-react | Build tooling | MIT |
| [TypeScript](https://www.typescriptlang.org) | Language | Apache-2.0 |
| [Vitest](https://vitest.dev) | Tests | MIT |
| [Archivo](https://github.com/Omnibus-Type/Archivo), [Noto Sans Devanagari](https://github.com/notofonts/devanagari), [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) via [Fontsource](https://fontsource.org) (variable) | Typefaces for English, Hindi and figures, bundled with the app | SIL Open Font License 1.1 (fonts), MIT (Fontsource packages) |
| [Playwright](https://playwright.dev), @types/node (development only) | Browser tests, Node typings for the build config | Apache-2.0 / MIT |
| [axe-core](https://github.com/dequelabs/axe-core) (development only) | Automated accessibility scan in the browser tests | MPL-2.0 |

## Backend

| Project | Use | Licence |
|---|---|---|
| [FastAPI](https://fastapi.tiangolo.com) (and Starlette) | HTTP API | MIT (BSD-3-Clause for Starlette) |
| [Pydantic](https://docs.pydantic.dev) | Data models and validation | MIT |
| [NetworkX](https://networkx.org) | Road graph and shortest paths | BSD-3-Clause |
| [Mangum](https://mangum.fastapiexpert.com) | Lambda adapter | MIT |
| [boto3](https://github.com/boto/boto3) (Lambda runtime) | AWS SDK | Apache-2.0 |
| pytest, httpx, moto, ruff (development only) | Tests and linting | MIT / BSD-3-Clause / Apache-2.0 / MIT |

## Data

| Source | Use | Licence / terms |
|---|---|---|
| [OpenStreetMap](https://www.openstreetmap.org/copyright) raster tiles | Optional basemap in the browser | © OpenStreetMap contributors, ODbL; tiles used under the OSM tile usage policy |
| Greater Kashmir, 8 January 2022 (Tarique Raheem) | Motivating news report; place names only | Cited, not reproduced |
| Kupwara Times, 20 November 2020 | Context: reported road length (~21 km), single-track PMGSY road | Cited, not reproduced |
| [Overture Maps](https://overturemaps.org) release 2026-12-16.0 via the [AWS Open Data registry](https://registry.opendata.aws/overture/): transportation (from OpenStreetMap and TomTom) and divisions | Road lines, junctions and locality names of the `kupwara-mapped` scenario (snapshot in `data/sources/`) | ODbL-1.0: © OpenStreetMap contributors, TomTom, Overture Maps Foundation |
| Overture Maps places | Positions of the two facilities in `kupwara-mapped` | CDLA-Permissive-2.0 |
| Bundled scenarios | Reconstructed/synthetic road network and synthetic medical requirements authored for this project; snow, machines and requirements in `kupwara-mapped` | CC0 |

## AI tools

Built with **Claude Code** (Anthropic) as an AI coding assistant. The running product uses no AI model.
