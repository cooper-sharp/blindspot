# Blindspot

An interactive map of science that looks for **blindspots in the literature**: research areas that should be connected, or should be growing, but aren't.

- **Start from your own research.** The starting page, *My research*, asks for your themes (e.g. reward processing) and methods (e.g. fMRI, surveys), each with synonyms. It searches OpenAlex titles and abstracts live, from the visitor's browser, and shows three things:
  - the most relevant papers;
  - a **theme × method grid** of how often each combination appears, with the least explored combinations called out;
  - where the work sits among OpenAlex topics, shown as halos on the map.
- **Choose your fields.** On a first visit, people pick the fields they care about. The map packs those fields together and the leaderboard narrows to blindspots that touch them. Anything opened from outside the choice appears as a "visiting" field, with a one-click "Add to my fields". The choice is saved in the browser and carried in shareable links (`fields=28,32`), and the header's Fields button changes it.
- **Network map.** Fields are drawn as "nuclei", with their subfields clustered inside them. Lines join subfields that publish together. Dashed red lines mark possible blindspots. An "Other fields" toggle fades in the fields outside your choice.
- **Search** across fields, subfields and about 4,500 topics. Searching for a topic jumps to its subfield.
- **Detail panel** for any field, subfield, topic or pair of subfields. It shows strongest links, likely missing links, growth, and the most-cited papers that already bridge a gap.
- **Growth over time.** Compare up to 5 areas, either as raw yearly counts or as a share of all works.
- **Leaderboard** of both kinds of blindspot, with filters.
- **Methods page** that explains every score.
- **Shareable URLs.** The whole view is stored in the URL hash.

Data comes from [OpenAlex](https://openalex.org) (CC0). The data is built ahead of time by a Python pipeline in GitHub Actions and served as static JSON, so the site is plain GitHub Pages with no backend.

## How it fits together

```
pipeline/   Python: fetch OpenAlex → score blindspots → lay out the map → JSON bundle
site/       Vite + TypeScript: D3 map, Observable Plot charts, MiniSearch search
.github/workflows/
  ci.yml          lint and tests for both halves on every push and PR
  build-data.yml  weekly (and on demand): runs the pipeline, publishes the bundle as release "data-latest"
  deploy.yml      builds the site with data-latest and deploys to GitHub Pages
```

The JSON bundle lives in GitHub Releases rather than in git history. Every weekly build is also kept as a dated release (`data-YYYY-MM-DD`).

## One-time setup

1. **Push this repo to GitHub.**
2. **Get a free OpenAlex API key** at <https://openalex.org/settings/api>. Keys have been required since February 2026, and a free key includes $1/day of usage.
3. Add the key as a repository secret named `OPENALEX_API_KEY` (*Settings → Secrets and variables → Actions*).
4. Turn on Pages: *Settings → Pages → Build and deployment → Source: **GitHub Actions***.
5. Run **Actions → Build data → Run workflow**. A full build makes about 3,000 API calls (around $0.30). When it succeeds, **Deploy site** runs automatically.

Until the first data build exists, the deployed site shows the committed sample data with a banner saying so.

If a run stops at the daily budget, re-run it (or use **Run workflow** again) the next day. Responses are cached per ISO week, so within the same Monday-to-Sunday week nothing is fetched or paid for twice. A new week starts with a fresh cache.

## Local development

```bash
cd site
npm install
npm run data:fixture   # copy the committed sample data into public/data
npm run dev            # http://localhost:5173
```

To work with the real data instead of the sample, replace `data:fixture` with:

```bash
gh release download data-latest -D public/data --clobber
```

Checks: `npm test`, `npm run lint`, `npm run typecheck`, `npm run build`.

### Pipeline

```bash
cd pipeline
python -m venv .venv && .venv/bin/pip install -e ".[dev]"
.venv/bin/pytest

# Cheap partial run on two fields (Neuroscience, Psychology). This also works without a key,
# but results are cut off at 200 groups per query and marked as partial.
.venv/bin/python -m blindspot build --fields 28,32 --out out/dry

# Full run (needs OPENALEX_API_KEY)
OPENALEX_API_KEY=... .venv/bin/python -m blindspot build --out ../site/public/data
```

Settings such as years, the scoring window, minimum sizes and the budget are in [`pipeline/config.yaml`](pipeline/config.yaml).

The sample data in `site/fixtures/` is a keyless `--fields 28,32` build. Regenerate it with the partial run above and copy `out/dry/*.json` over.

## Live profile searches: cost and privacy

The *My research* page is the only part of the site that talks to OpenAlex at runtime. The site holds no API key.
- **Cost and allowance.** Each search costs OpenAlex about $0.001. Without a key, a network gets about 100 searches a day, and a typical profile uses about 15.
- **Pacing.** Searches with more than five OR/AND terms are limited to one per second without a key (two per second with one). The client paces them, so a profile with synonyms takes about 15 seconds.
- **Optional own key.** Visitors can add their own free key. It is stored in their browser only, sent only to `api.openalex.org`, and never put in shareable links.
- **Caching.** Responses are cached in the browser for a week, so re-opening a profile is free.
- **Offline sample.** `?mock=1` serves the recorded sample in `site/fixtures/openalex-mock.json`, with no network calls. It's useful for development. To re-record it, run a profile in `npm run dev`, then in the browser console:

```js
fetch("/__record-fixture", { method: "POST", body: JSON.stringify({ profile: /* the profile */, responses: __blindspotExport() }) })
```

## How blindspots are scored

Two kinds of candidate are scored, each as a 0–100 percentile within its own kind:

**Gaps between subfields.** For each pair of subfields A and B, the pipeline compares how often they share works with how often they would by chance. That comparison is normalized PMI. It also measures how similar their *neighbourhoods* are, meaning whether they publish with the same other subfields. A pair is a gap when its direct link is weaker than is typical for pairs with equally similar neighbourhoods. Both subfields must be reasonably large, and the pair must have at least 25 shared works expected by chance. A trend shows whether the gap has been closing or widening since 2016.

**Under-studied topics.** A topic is flagged when it grows more slowly over 10 years than its neighbourhood. The neighbourhood is its sibling topics plus its most strongly linked subfields.

These are leads, not verdicts. OpenAlex topics are assigned by a classifier, and low co-publication can reflect different publishing cultures. The site's Methods page has the full details.

## Roadmap

- Author search: an author's footprint on the map and the blindspots next to it. This needs live OpenAlex lookups from the browser, since authors can't be prebuilt.
- Topic-level drill-down inside a subfield
- Time slider that animates the network across 5-year windows
- "New this week" view, from comparing release snapshots
- Text-embedding similarity as a third "should be connected" signal
- CSV and PNG export; filters for work type and open access

## License

MIT for the code. OpenAlex data is CC0.
