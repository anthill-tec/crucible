// Whether text from outside (an address, a project's name, a subject) stands
// isolated where the Timeline writes it beside its own words, so a
// right-to-left mark in it turns nothing of the page's words around.
//
// Isolated, in the page's text, is one of:
//   - the words wrapped, in the text itself, in an isolate (LRI, RLI or FSI,
//     U+2066..U+2068) closed by PDI (U+2069);
//   - the words the whole text of an element that isolates: a `<bdi>`, an
//     element with a `dir` attribute, or one whose style (inline, or by the
//     page's own stylesheet, public/styles.css, which `loadPageStyles` puts in
//     the document as the page's `<link>` does in a browser) has
//     `unicode-bidi` `isolate`, `isolate-override` or `plaintext`.
// In an attribute (`aria-label`, `title`), only the first is possible.
//
// The words themselves are whole and unchanged: with the isolates taken out,
// the text reads as the page would write it without them.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const LRI = "\u2066";
export const RLI = "\u2067";
export const FSI = "\u2068";
export const PDI = "\u2069";
const OPENERS = [LRI, RLI, FSI];

/** The text as read with every isolate taken out. */
export function stripIsolates(text: string): string {
  return text.replace(/[\u2066-\u2069]/g, "");
}

/** The page's own stylesheet in the document, as its `<link>` puts it in a browser. */
export function loadPageStyles(): void {
  const css = readFileSync(join(import.meta.dir, "..", "..", "public", "styles.css"), "utf8");
  const style = document.createElement("style");
  style.setAttribute("data-test", "page-styles");
  style.textContent = css;
  document.head.appendChild(style);
}

const ISOLATING = new Set(["isolate", "isolate-override", "plaintext"]);

function isolates(el: Element): boolean {
  if (el.tagName === "BDI" || el.hasAttribute("dir")) return true;
  const inline = (el as HTMLElement).style?.unicodeBidi ?? "";
  if (ISOLATING.has(inline)) return true;
  const computed = window.getComputedStyle(el).unicodeBidi ?? "";
  return ISOLATING.has(computed);
}

function textNodes(root: Node): Text[] {
  const out: Text[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === 3) out.push(n as Text);
    for (const c of Array.from(n.childNodes)) walk(c);
  };
  walk(root);
  return out;
}

/** Each place `words` stands in `root`'s text, and whether it is isolated there. */
export function placesInText(root: Element, words: string): Array<{ context: string; isolated: boolean }> {
  const out: Array<{ context: string; isolated: boolean }> = [];
  for (const node of textNodes(root)) {
    const data = node.data;
    let from = 0;
    for (let i = data.indexOf(words, from); i >= 0; i = data.indexOf(words, from)) {
      from = i + words.length;
      const wrapped = OPENERS.includes(data[i - 1] ?? "") && data[i + words.length] === PDI;
      let byElement = false;
      if (data === words) {
        for (let el: Element | null = node.parentElement; el !== null && el !== root.parentElement; el = el.parentElement) {
          if (stripIsolates(el.textContent ?? "") !== words) break;
          if (isolates(el)) {
            byElement = true;
            break;
          }
        }
      }
      const around = node.parentElement?.closest("[data-testid]")?.textContent ?? data;
      out.push({ context: JSON.stringify(around.slice(0, 160)), isolated: wrapped || byElement });
    }
  }
  return out;
}

/** Each place `words` stands in the attribute's value, and whether it is wrapped in an isolate there. */
export function placesInAttribute(value: string, words: string): Array<{ context: string; isolated: boolean }> {
  const out: Array<{ context: string; isolated: boolean }> = [];
  let from = 0;
  for (let i = value.indexOf(words, from); i >= 0; i = value.indexOf(words, from)) {
    from = i + words.length;
    out.push({ context: JSON.stringify(value.slice(0, 160)), isolated: OPENERS.includes(value[i - 1] ?? "") && value[i + words.length] === PDI });
  }
  return out;
}
