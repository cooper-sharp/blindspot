import { describe, expect, it } from "vitest";
import {
  andExpr,
  cleanFacet,
  computeCells,
  countQuery,
  estimateSearches,
  EXAMPLE_PROFILE,
  facetExpr,
  facetsFromParams,
  facetsToParams,
  fingerprint,
  mainFields,
  MAX_TERMS,
  MAX_THEMES,
  papersQuery,
  planGrid,
  leastExplored,
  broadTheme,
  sanitizeTerm,
  type QueryContext,
} from "./profile";
import { DEFAULT_STATE, parseHash, toHash } from "./state";

const ctx: QueryContext = { workTypes: ["article", "review"], window: [2016, 2025], lastYear: 2025 };

describe("terms", () => {
  it("strips characters that would break or change an OpenAlex filter", () => {
    expect(sanitizeTerm('  fMRI, "BOLD" (task) | x:y ')).toBe("fMRI BOLD task x y");
    expect(sanitizeTerm("reward AND punishment OR NOT loss")).toBe("reward and punishment or not loss");
    expect(sanitizeTerm("a".repeat(100))).toHaveLength(60);
  });

  it("dedupes synonyms case-insensitively and caps them", () => {
    expect(cleanFacet(["fMRI", "FMRI", " ", "functional MRI"])).toEqual(["fMRI", "functional MRI"]);
    expect(cleanFacet(Array.from({ length: 10 }, (_, i) => `t${i}`))).toHaveLength(MAX_TERMS);
  });

  it("builds quoted OR groups joined by AND", () => {
    expect(facetExpr(["fMRI"])).toBe('"fMRI"');
    expect(facetExpr(["fMRI", "functional MRI"])).toBe('("fMRI" OR "functional MRI")');
    expect(andExpr([["a"], ["b", "c"]])).toBe('"a" AND ("b" OR "c")');
  });
});

describe("queries", () => {
  it("search title and abstract only, with the work-type filter", () => {
    const q = countQuery(EXAMPLE_PROFILE, ctx, '"survey"');
    expect(q.filter).toBe('title_and_abstract.search:"survey",type:article|review');
    expect(q.per_page).toBe("1");
  });

  it("adds the scoring window when asked", () => {
    const q = countQuery({ ...EXAMPLE_PROFILE, windowOnly: true }, ctx, '"x"');
    expect(q.filter.endsWith(",publication_year:2016-2025")).toBe(true);
  });

  it("sorts and filters each paper tab", () => {
    expect(papersQuery(EXAMPLE_PROFILE, ctx, '"x"', "best", 1).sort).toBe("relevance_score:desc");
    expect(papersQuery(EXAMPLE_PROFILE, ctx, '"x"', "cited", 2)).toMatchObject({ sort: "cited_by_count:desc", page: "2" });
    expect(papersQuery(EXAMPLE_PROFILE, ctx, '"x"', "recent", 1).filter).toContain("publication_year:2024-2026");
    expect(papersQuery(EXAMPLE_PROFILE, ctx, '"x"', "reviews", 1).filter).toContain("type:review");
    expect(papersQuery(EXAMPLE_PROFILE, ctx, '"x"', "reviews", 1).filter).not.toContain("article");
  });
});

describe("grid", () => {
  it("plans themes (plus all together) by methods", () => {
    const g = planGrid(EXAMPLE_PROFILE);
    expect(g.mode).toBe("theme-method");
    expect(g.rows.map((r) => r.id)).toEqual(["t0", "t1", "all"]);
    expect(g.cols.map((c) => c.id)).toEqual(["m0", "m1", "m2"]);
    expect(g.cells).toHaveLength(9);
    expect(estimateSearches(EXAMPLE_PROFILE)).toBe(16);
  });

  it("falls back to theme by theme without methods", () => {
    const g = planGrid({ themes: [["a"], ["b"], ["c"]], methods: [], windowOnly: false });
    expect(g.mode).toBe("theme-theme");
    expect(g.cells.map((c) => `${c.row}|${c.col}`)).toEqual(["t0|t1", "t0|t2", "t1|t2"]);
  });

  // The real counts from a live run of the earlier example (whose first theme included the
  // over-broad synonym "decision making").
  const g = planGrid(EXAMPLE_PROFILE);
  const realCounts = new Map([
    ["t0", 1_400_000],
    ["t1", 9264],
    ["all", 1197],
    ["m0", 10_900],
    ["m1", 118_900],
    ["m2", 6_800_000],
  ]);
  const realCells = new Map([
    ["t0|m0", 2773],
    ["t0|m1", 3558],
    ["t0|m2", 155_028],
    ["t1|m0", 1092],
    ["t1|m1", 1979],
    ["t1|m2", 1008],
    ["all|m0", 146],
    ["all|m1", 267],
    ["all|m2", 118],
  ]);

  it("computes row shares and overlap", () => {
    const cells = computeCells(g, realCounts, realCells);
    const c = cells.find((x) => x.row === "t1" && x.col === "m2")!;
    expect(c.share).toBeCloseTo(1008 / 9264);
    expect(c.overlap).toBeCloseTo(1008 / 9264);
  });

  it("flags only methods a theme uses far less than the user's other themes do", () => {
    const leads = leastExplored(g, computeCells(g, realCounts, realCells));
    const keys = leads.map((l) => `${l.cell.row}|${l.cell.col}`);
    // Surveys appear in ~11% of every row: not a gap, however big the survey literature is.
    expect(keys).not.toContain("t0|m2");
    expect(keys).not.toContain("t1|m2");
    expect(keys).not.toContain("all|m2");
    // The broad theme barely mentions fMRI or monetary tasks next to reward processing.
    expect(keys).toEqual(expect.arrayContaining(["t0|m0", "t0|m1"]));
    expect(leads.every((l) => l.ratio <= 0.5)).toBe(true);
    expect(broadTheme(g, realCounts)).toBe("decision neuroscience");
  });

  it("compares the all-themes row with each theme alone", () => {
    const cells = computeCells(g, realCounts, new Map([...realCells, ["all|m2", 20]]));
    const lead = leastExplored(g, cells).find((l) => l.cell.row === "all")!;
    expect(lead.cell.col).toBe("m2");
    expect(lead.peers).toEqual(["t0", "t1"]);
    expect(lead.peerShare).toBeCloseTo(((155_028 / 1_400_000) + (1008 / 9264)) / 2);
  });

  it("has no peers to compare with a single theme", () => {
    const one = planGrid({ themes: [["a"]], methods: [["b"], ["c"]], windowOnly: false });
    const cells = computeCells(one, new Map([["t0", 1000], ["m0", 1000], ["m1", 1000]]), new Map([["t0|m0", 1], ["t0|m1", 500]]));
    expect(leastExplored(one, cells)).toEqual([]);
  });

  it("leaves unanswered cells empty instead of zero", () => {
    const g = planGrid(EXAMPLE_PROFILE);
    const cells = computeCells(g, new Map([["t0", 10]]), new Map());
    expect(cells[0]).toMatchObject({ n: null, share: null, overlap: null });
    expect(leastExplored(g, cells)).toEqual([]);
  });
});

describe("fingerprint", () => {
  const store = {
    topicById: new Map([
      ["T1", { id: "T1", name: "Reward", sf: 2805, kw: [] }],
      ["T2", { id: "T2", name: "Decisions", sf: 1800, kw: [] }],
    ]),
    subById: new Map([
      [2805, { field: 28 }],
      [1800, { field: 18 }],
    ]),
  } as never;

  it("rolls topics up to subfields and fields", () => {
    const fp = fingerprint(
      [
        { key: "https://openalex.org/T1", count: 75 },
        { key: "https://openalex.org/T2", count: 25 },
        { key: "unknown", count: 50 },
      ],
      store,
    );
    expect(fp.topics.map((t) => t.id)).toEqual(["T1", "T2"]);
    expect(fp.subfields.get(2805)).toBeCloseTo(0.75);
    expect(fp.fields).toEqual([
      { id: 28, share: 0.75 },
      { id: 18, share: 0.25 },
    ]);
    expect(mainFields(fp, 0.7)).toEqual([28]);
    expect(mainFields(fp, 0.9)).toEqual([18, 28]);
  });
});

describe("profile in the URL", () => {
  it("round-trips on the profile tab and is cleaned on the way in", () => {
    const s = { ...DEFAULT_STATE, tab: "profile" as const, profile: EXAMPLE_PROFILE };
    expect(parseHash(toHash(s)).profile).toEqual(EXAMPLE_PROFILE);
    const p = new URLSearchParams();
    facetsToParams({ themes: [['x"y', "x y"]], methods: [], windowOnly: true }, p);
    expect(facetsFromParams(p)).toEqual({ themes: [["x y"]], methods: [], windowOnly: true });
  });

  it("enforces facet limits and defaults to the profile tab", () => {
    const many = Array.from({ length: 9 }, (_, i) => `theme=t${i}`).join("&");
    expect(parseHash(`#/profile?${many}`).profile.themes).toHaveLength(MAX_THEMES);
    expect(parseHash("").tab).toBe("profile");
    expect(parseHash("#/map?theme=x").profile.themes).toEqual([]);
  });
});
