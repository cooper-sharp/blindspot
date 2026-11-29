// Node ids used in URLs and across views:
//   field     "f28"
//   subfield  "sf2805"
//   topic     "T10346"
//   pair      "p2805-3205" (smaller subfield id first)

export type NodeRef =
  | { kind: "field"; id: number }
  | { kind: "subfield"; id: number }
  | { kind: "topic"; id: string }
  | { kind: "pair"; a: number; b: number };

export function parseRef(s: string | null | undefined): NodeRef | null {
  if (!s) return null;
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^sf(\d+)$/))) return { kind: "subfield", id: Number(m[1]) };
  if ((m = s.match(/^f(\d+)$/))) return { kind: "field", id: Number(m[1]) };
  if ((m = s.match(/^(T\d+)$/))) return { kind: "topic", id: m[1] };
  if ((m = s.match(/^p(\d+)-(\d+)$/))) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a < b ? { kind: "pair", a, b } : { kind: "pair", a: b, b: a };
  }
  return null;
}

export function refId(r: NodeRef): string {
  switch (r.kind) {
    case "field":
      return `f${r.id}`;
    case "subfield":
      return `sf${r.id}`;
    case "topic":
      return r.id;
    case "pair":
      return r.a < r.b ? `p${r.a}-${r.b}` : `p${r.b}-${r.a}`;
  }
}

export const sfRef = (id: number) => `sf${id}`;
export const pairRef = (a: number, b: number) => (a < b ? `p${a}-${b}` : `p${b}-${a}`);
export const pairKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
