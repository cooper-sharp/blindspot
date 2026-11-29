import { describe, expect, it } from "vitest";
import { addCompare, DEFAULT_STATE, MAX_COMPARE, parseFieldList, parseHash, removeCompare, toHash } from "./state";
import { parseRef, refId } from "./ids";

describe("URL state", () => {
  it("round-trips every field", () => {
    const s = {
      ...DEFAULT_STATE,
      tab: "blindspots" as const,
      fields: [28, 32],
      sel: "p2805-3205",
      cmp: ["sf2805", null, "T10077"],
      bs: false,
      share: true,
      type: "gap" as const,
      field: 28,
      q: "memory & sleep",
    };
    expect(parseHash(toHash(s))).toEqual(s);
  });

  it("keeps compare slots stable and readable", () => {
    expect(toHash({ ...DEFAULT_STATE, tab: "map", cmp: ["sf1", null, "f2"] })).toBe("#/map?cmp=sf1,,f2");
  });

  it("falls back to defaults for junk", () => {
    const s = parseHash("#/nope?sel=<script>&cmp=x,sf1&type=zzz&field=-3");
    expect(s.tab).toBe("profile"); // unknown paths land on the starting page
    expect(s.sel).toBeNull();
    expect(s.cmp).toEqual([null, "sf1"]);
    expect(s.type).toBe("all");
    expect(s.field).toBeNull();
  });

  it("drops leaderboard filters from map URLs", () => {
    expect(toHash({ ...DEFAULT_STATE, tab: "map", type: "gap", q: "x" })).toBe("#/map");
  });
});

describe("chosen fields in the URL", () => {
  it("are sorted, de-duplicated and kept on every tab", () => {
    expect(parseHash("#/map?fields=32,28,32").fields).toEqual([28, 32]);
    expect(toHash({ ...DEFAULT_STATE, tab: "methods", fields: [32, 28] })).toBe("#/methods?fields=28,32");
  });

  it("treat junk or an empty list as 'all fields'", () => {
    expect(parseHash("#/map?fields=").fields).toBeNull();
    expect(parseHash("#/map?fields=abc,-1,0").fields).toBeNull();
    expect(parseFieldList("28,x,32")).toEqual([28, 32]);
  });
});

describe("compare slots", () => {
  it("fills the first free slot and never shifts survivors", () => {
    let cmp: (string | null)[] = [];
    cmp = addCompare(cmp, "a");
    cmp = addCompare(cmp, "b");
    cmp = addCompare(cmp, "c");
    cmp = removeCompare(cmp, "b");
    expect(cmp).toEqual(["a", null, "c"]);
    cmp = addCompare(cmp, "d");
    expect(cmp).toEqual(["a", "d", "c"]);
  });

  it("ignores duplicates and respects the maximum", () => {
    let cmp: (string | null)[] = [];
    for (let i = 0; i < MAX_COMPARE + 2; i++) cmp = addCompare(cmp, `x${i}`);
    expect(cmp).toHaveLength(MAX_COMPARE);
    expect(addCompare(cmp, "x0")).toBe(cmp);
  });

  it("trims trailing empty slots on removal", () => {
    expect(removeCompare(["a", "b"], "b")).toEqual(["a"]);
  });
});

describe("ids", () => {
  it("normalizes pair order", () => {
    expect(parseRef("p3205-2805")).toEqual({ kind: "pair", a: 2805, b: 3205 });
    expect(refId({ kind: "pair", a: 3205, b: 2805 })).toBe("p2805-3205");
  });

  it("parses each kind", () => {
    expect(parseRef("sf2805")).toEqual({ kind: "subfield", id: 2805 });
    expect(parseRef("f28")).toEqual({ kind: "field", id: 28 });
    expect(parseRef("T10077")).toEqual({ kind: "topic", id: "T10077" });
    expect(parseRef("bogus")).toBeNull();
  });
});
