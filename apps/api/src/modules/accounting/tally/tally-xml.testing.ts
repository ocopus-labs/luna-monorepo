/**
 * RX-32 test helper: a strict little XML reader for the Tally file (no
 * dependency). Refuses mismatched or unclosed tags, unknown entities and
 * stray `<`/`&`; allows Tally's `&#4;` system-value marker.
 */
export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decode(raw: string): string {
  return raw.replace(/&(#\d+|[a-z]+);|&/g, (m, name: string | undefined) => {
    if (!name) throw new Error('Bare & in XML text');
    if (name.startsWith('#')) return String.fromCharCode(Number(name.slice(1)));
    const v = ENTITIES[name];
    if (v === undefined) throw new Error(`Unknown entity &${name};`);
    return v;
  });
}

export function parseXml(xml: string): XmlNode {
  let s = xml.replace(/^<\?xml[^?]*\?>\s*/, '').replace(/<!--[\s\S]*?-->/g, '');
  const root: XmlNode = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack: XmlNode[] = [root];
  const TAG = /^<(\/)?([A-Za-z_][\w.:-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/)?>/;
  while (s.length) {
    const lt = s.indexOf('<');
    if (lt < 0) {
      if (s.trim()) throw new Error('Text after the root element');
      break;
    }
    const text = s.slice(0, lt);
    if (text.trim()) stack[stack.length - 1].text += decode(text.trim());
    s = s.slice(lt);
    const m = TAG.exec(s);
    if (!m) throw new Error(`Bad tag near: ${s.slice(0, 40)}`);
    const [all, closing, tag, attrText, selfClosing] = m;
    s = s.slice(all.length);
    if (closing) {
      const open = stack.pop();
      if (!open || open.tag !== tag)
        throw new Error(`</${tag}> closes <${open?.tag}>`);
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of attrText.matchAll(/([\w:.-]+)="([^"]*)"/g))
      attrs[a[1]] = decode(a[2]);
    const node: XmlNode = { tag, attrs, children: [], text: '' };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }
  if (stack.length !== 1)
    throw new Error(`Unclosed <${stack[stack.length - 1].tag}>`);
  if (root.children.length !== 1) throw new Error('Not one root element');
  return root.children[0];
}

export function* walk(
  n: XmlNode,
  parent = '#root',
): Generator<[string, XmlNode]> {
  yield [parent, n];
  for (const c of n.children) yield* walk(c, n.tag);
}

export const childText = (n: XmlNode, tag: string): string | undefined =>
  n.children.find((c) => c.tag === tag)?.text;

export const all = (n: XmlNode, tag: string): XmlNode[] =>
  [...walk(n)].map(([, x]) => x).filter((x) => x.tag === tag);
