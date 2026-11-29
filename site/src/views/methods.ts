import type { Store } from "../data";
import { el, fmtFull } from "../format";

/** Plain-language methodology. Everything numeric comes from meta.json so it matches the build. */
export function renderMethods(root: HTMLElement, store: Store): void {
  const m = store.meta;
  const sc = m.scoring;
  const [y0, y1] = m.years;
  const [w0, w1] = m.window;
  const p = (...c: (string | Node)[]) => el("p", {}, ...c);
  const code = (t: string) => el("code", {}, t);
  const h3 = (t: string) => el("h3", {}, t);
  const dl = (pairs: [string, string][]) => {
    const d = el("dl");
    for (const [k, v] of pairs) d.append(el("dt", {}, k), el("dd", {}, v));
    return d;
  };

  root.classList.add("prose");
  root.replaceChildren(
    el("h2", {}, "How Blindspot works"),
    p(
      "Blindspot maps how research areas connect, using the open scholarly database ",
      el("a", { href: "https://openalex.org", target: "_blank", rel: "noopener" }, "OpenAlex"),
      ". It then flags places where the literature looks thinner than you'd expect. ",
      "Every flag is a lead to investigate, not a verdict: a missing link can be a real opportunity, or there may be a good reason two areas don't meet.",
    ),

    h3("My research: profile search"),
    p(
      "On the My research page you describe your work as themes (what you study) and methods (how you study it), each with optional synonyms. ",
      "Blindspot then searches OpenAlex live, from your browser. It uses OpenAlex's title-and-abstract search (",
      code("title_and_abstract.search"),
      "), so a paper counts only if its title or abstract mentions the phrase. A plain full-text search would also count passing mentions.",
      " Synonyms are combined with OR, and themes with AND.",
    ),
    dl([
      ["Most relevant papers", "Papers mentioning all your themes, ranked by OpenAlex's relevance score, by citations, by recency, or reviews only. You can narrow them to your methods."],
      ["Theme × method grid", "For each theme (and all themes together), how many of its papers also mention each method, as a count and as a share of the row."],
      [
        "Least explored combinations",
        "A cell is flagged when a theme uses a method at most half as often as your other themes do. For “All themes together”, the comparison is with each theme alone. Comparing within your own profile avoids a trap: every facet comes from one research neighbourhood, so a chance baseline would call every pair over-connected.",
      ],
      ["Where your research sits", "The OpenAlex topics of papers combining your themes, rolled up to subfields and fields. Shown as halos on the map."],
    ]),
    p(
      "Searches cost OpenAlex about $0.001 each. Without a key, each network gets a small free daily allowance (about 100 searches). OpenAlex also limits searches with many OR/AND terms to one per second, so a profile with synonyms takes a few seconds. ",
      "You can add your own free OpenAlex key. It is kept only in your browser and sent only to api.openalex.org. Your search phrases go to OpenAlex. This site has no server, and results are cached only in your browser for a week.",
    ),

    h3("The map"),
    p(
      "OpenAlex sorts every work into a four-level hierarchy: 4 domains, 26 fields, about 250 subfields and about 4,500 topics. ",
      "Each work gets up to three topics. On the map, fields are the large shaded nuclei and subfields are the dots inside them. ",
      "Dot size is the number of works in the subfield from ",
      `${w0} to ${w1}. A work counts toward every subfield its topics touch.`,
    ),
    p(
      "Solid lines connect each subfield to its strongest partners. Strength is measured with normalized pointwise mutual information (npmi): ",
      "how much more often two subfields share works than they would by chance, scaled from −1 (never together) to +1 (always together).",
    ),

    h3("Gaps between subfields"),
    p("For every pair of subfields A and B in the scoring window:"),
    dl([
      ["Shared works (O)", "Works that touch both A and B."],
      ["Expected (E)", "N_A × N_B ÷ N: how many shared works you'd see if A and B were unrelated. N is all works in the window that have at least one topic."],
      ["Link strength", "npmi of O against E."],
      [
        "Neighbourhood similarity",
        "Whether A and B publish with the same other subfields. This is the cosine similarity of their positive-PMI profiles, leaving out A and B themselves so a direct link can't inflate it.",
      ],
      [
        "Typical link strength",
        "Among pairs with about the same neighbourhood similarity, the median link strength (a binned curve).",
      ],
      [
        "Gap",
        "Typical link strength minus this pair's link strength. A large gap means the two areas share neighbours but meet far less often than comparable pairs do.",
      ],
    ]),
    p(
      `To be scored, both subfields need at least ${fmtFull(sc.min_subfield_works)} works in the window, and the pair needs at least ${fmtFull(sc.min_expected)} shared works expected by chance. `,
      "That keeps tiny areas, where a zero means nothing, off the list. The blindspot score is the pair's percentile among all scored pairs (0–100).",
    ),
    p(
      "The trend compares link strength year by year across the window: closing means the two areas have been meeting more often, widening less often.",
    ),

    h3("Under-studied topics"),
    p(
      `A topic's growth is its compound annual growth over the last ${m.growth.span} years, with each endpoint averaged over ${m.growth.smooth} years to smooth out noise. `,
      "Its neighbourhood growth averages two things: the growth of the other topics in its subfield, and the growth of the subfields most strongly linked to it. ",
      `Topics need at least ${fmtFull(sc.min_topic_works)} works over that span. A topic is flagged when its neighbourhood is growing and it is growing more slowly. `,
      "The score is its percentile of that shortfall among flagged topics.",
    ),
    p(
      "Gap scores and topic scores are each percentiles within their own kind, so the leaderboard interleaves the strongest of each.",
    ),

    h3("Data and caveats"),
    el(
      "ul",
      {},
      el("li", {}, `Time series cover ${y0}–${y1}. The current year is left out, and ${m.provisional.join(", ") || "the latest year"} is drawn dashed because OpenAlex indexing lags behind publication.`),
      el("li", {}, "Counts include these work types: ", code(m.work_types.join(", ")), "."),
      el(
        "li",
        {},
        "OpenAlex assigns topics with a machine-learning classifier, so some works are mislabelled. Small or new areas are the most affected.",
      ),
      el(
        "li",
        {},
        "Subfield labels follow OpenAlex's scheme, which is derived from Scopus's subject classification (ASJC). They may not match the boundaries you have in mind. For example, Neuroscience is its own field, and Psychology sits under Social Sciences.",
      ),
      el(
        "li",
        {},
        "Low co-publication can reflect different publishing cultures, such as conference papers versus journals, rather than a real gap.",
      ),
      m.partial
        ? el(
            "li",
            {},
            el("strong", {}, "This is a partial build. "),
            m.limited_to_fields ? `Co-occurrence was measured only for fields ${m.limited_to_fields.join(", ")}. ` : "",
            m.truncated_queries ? `${m.truncated_queries} grouped queries were cut off at 200 groups because no API key was used.` : "",
          )
        : null,
    ),

    h3("This build"),
    dl([
      ["Built", m.built.replace("T", " ").replace("Z", " UTC")],
      ["Scoring window", `${w0}–${w1}`],
      ["Works in window", fmtFull(m.works_in_window)],
      ["Scored blindspots", fmtFull(store.items.length)],
      ["API calls", `${fmtFull(m.api.calls)} new, ${fmtFull(m.api.cache_hits)} cached ($${m.api.cost_usd.toFixed(2)})`],
    ]),
    p(
      "Data: OpenAlex, released under CC0. The pipeline that builds this data is open source in this site's GitHub repository, under ",
      code("pipeline/"),
      ".",
    ),
  );
}
