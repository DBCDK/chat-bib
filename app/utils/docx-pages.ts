// Render Word pages as pictures for the model. Use the page breaks Word saved
// where possible. A browser can wrap the same text differently from Word.
// Charts and drawn shapes are left out.

const XHTML = "http://www.w3.org/1999/xhtml";
const PX_PER_PT = 96 / 72;

// Keep a place for page numbers in headers and footers until the pages are counted.
const PAGE = "\uE000";
const TOTAL = "\uE001";
// The Word reader keeps bookmark names as HTML ids. Use them to mark where
// tabs, pictures, footnotes and page breaks belong in the rendered document.
const SECTION_END = "docx-section-end-";
const TAB = "docx-tab";
const TAB_STOPS = "docx-tab-stops-";
const FLOATS = "docx-floats-";
const PAGE_TOP = "docx-page-top-";
const NOTE = "docx-note";
// List numbers use the hanging indent. Paragraph spacing uses the height of
// a line at the current font size.
const HANG = "--docx-hang";
const LINE = "--docx-line";
// Store the crop and rotation on the picture so the canvas can use them later.
const SHOWN = "docx-shown-";
// Draw up to this many pages from one section image.
const BATCH = 6;
// Use a clear pixel in place of pictures when drawing the text.
const NO_PICTURE =
  "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

// The iframe blocks scripts. This policy also keeps the document from
// loading pictures or fonts from the web.
const FRAME_HTML =
  '<!doctype html><html><head><meta charset="utf-8">' +
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
  "img-src data:; font-src data:; style-src 'unsafe-inline'\">" +
  "</head><body></body></html>";

// Set a default size and keep the browser from changing letter spacing
// or splitting words differently from Word. Give empty paragraphs one line
// and keep footers at the bottom of the page.
// A list number fits inside the hanging indent. A paragraph that continues
// on the next page keeps its indent but does not get another number.
const EXTRA_CSS =
  "html,body{margin:0}.docx{font-size:10pt;hyphens:manual;" +
  "text-rendering:geometricPrecision;font-kerning:none;" +
  "font-variant-ligatures:none}" +
  '.docx p::after{content:"\\200b"}' +
  ".docx>footer{display:flex;flex-direction:column;justify-content:flex-end}" +
  '.docx p[class*="docx-num-"]::before{display:inline-block;' +
  `box-sizing:border-box;min-width:var(${HANG},0pt);padding-right:.25em;` +
  "text-indent:0}" +
  ".docx-rest::before{content:none!important}" +
  ".docx tr.docx-head{display:table-header-group;break-inside:avoid}" +
  ".docx sup,.docx sub{font-size:.65em}" +
  ".docx-notes{display:flow-root;margin:0;padding:0;list-style:none}" +
  '.docx-notes::before{content:"";display:block;width:144pt;' +
  "border-top:1px solid;margin:4pt 0}";

type Section = {
  // Header and footer ids by kind, such as "hdefault" and "ffirst".
  parts: Record<string, string>;
  titlePage: boolean;
  format: string;
  start?: number;
};

// Work on the XML as text so large files do not need a second document tree.

function fieldText(xml: string, instruction: string): string {
  const name = /^\s*(PAGE|NUMPAGES)\b/i.exec(instruction)?.[1].toUpperCase();
  if (!name) return xml;
  let mark = name === "PAGE" ? PAGE : TOTAL;
  return xml.replace(/(<w:t\b[^>]*>)[^<]*(<\/w:t>)/g, (_, open, close) => {
    const text = mark;
    mark = "";
    return open + text + close;
  });
}

// Use ordinary bullet characters on devices without Symbol or Wingdings.
const BULLETS: Record<string, string> = {
  "": "•",
  "": "▪",
  "": "➢",
  "": "✓",
  "": "❖",
};

function fixPart(xml: string): string {
  // The Word reader skips simple fields. Keep their visible text and fill in
  // page numbers after the document has been split into pages.
  xml = xml.replace(
    /<w:fldSimple\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:fldSimple>)/g,
    (_, attributes, shown = "") =>
      fieldText(shown, /w:instr="([^"]*)"/.exec(attributes)?.[1] ?? ""),
  );
  // In a field made of several runs, the visible text sits between the
  // "separate" and "end" marks.
  let out = "";
  let from = 0;
  const instruction = /<w:instrText\b[^>]*>([^<]*)<\/w:instrText>/g;
  for (let field: RegExpExecArray | null; (field = instruction.exec(xml)); ) {
    const separate = xml.indexOf('w:fldCharType="separate"', field.index);
    const end = xml.indexOf('w:fldCharType="end"', field.index);
    if (separate < 0 || end < separate) continue;
    out +=
      xml.slice(from, separate) + fieldText(xml.slice(separate, end), field[1]);
    from = instruction.lastIndex = end;
  }
  // Word uses the frame size even when the picture has a different size.
  // Leave the size alone for shapes, groups and pictures with their own rotation.
  xml = (out + xml.slice(from)).replace(
    /<wp:(anchor|inline)\b[\s\S]*?<\/wp:\1>/g,
    (drawing) => {
      const size = /<wp:extent\b([^>]*)\/>/.exec(drawing)?.[1];
      return !size || /<wp[gs]:/.test(drawing)
        ? drawing
        : drawing.replace(
            /(<a:xfrm>(?:\s*<a:off\b[^>]*\/>)?\s*<a:ext)\b[^>]*\/>/,
            `$1${size}/>`,
          );
    },
  );
  // Save the position of each floating picture before the Word reader drops it.
  out = "";
  from = 0;
  const float = /<wp:anchor\b[\s\S]*?<\/wp:anchor>/g;
  for (let anchor: RegExpExecArray | null; (anchor = float.exec(xml)); ) {
    const own = anchor[0];
    const run = Math.max(
      xml.lastIndexOf("<w:r>", anchor.index),
      xml.lastIndexOf("<w:r ", anchor.index),
    );
    if (run < from) continue;
    const place = (axis: string) => {
      const [, start, kind, value] =
        new RegExp(
          `<wp:position${axis} relativeFrom="(\\w+)">\\s*<wp:(align|posOffset)>([^<]*)<`,
        ).exec(own) ?? [];
      // These values go into an XML attribute, so keep only letters, digits and
      // the few signs used in positions.
      return [start ?? "column", kind ?? "posOffset", value ?? "0"]
        .join("_")
        .replace(/[^\w.-]/g, "");
    };
    const behind = /\bbehindDoc="(1|true)"/.test(own) ? 1 : 0;
    out +=
      xml.slice(from, run) +
      `<w:bookmarkStart w:id="0" w:name="${FLOATS}${place("H")}_${place("V")}_${behind}"/>`;
    from = run;
  }
  return (
    (out + xml.slice(from))
      // Drop the link style from entries in the table of contents.
      .replace(
        /<w:hyperlink\b[^>]*w:anchor="_Toc[^>]*[^>/]>[\s\S]*?<\/w:hyperlink>/g,
        (link) => link.replace(/<w:rStyle\b[^>]*\/>/g, ""),
      )
      // The Word reader can pick the East Asian font for Latin text.
      .replace(/(<w:rFonts\b[^>]*?)\s+w:eastAsia="[^"]*"/g, "$1")
      // The Word reader needs an explicit value to recognise header rows.
      .replace(/<w:tblHeader\/>/g, '<w:tblHeader w:val="1"/>')
      // Replace bullets that need Symbol or Wingdings before dropping the font.
      .replace(
        /<w:lvlText w:val="([-])"\/>([\s\S]*?<\/w:lvl>)/g,
        (level, sign, rest) =>
          BULLETS[sign]
            ? `<w:lvlText w:val="${BULLETS[sign]}"/>` +
              rest.replace(/<w:rFonts\b[^>]*\/>/, "")
            : level,
      )
  );
}

// A section inherits missing headers and footers from the previous section.
// Most section breaks also start a new page.
function fixSections(source: string) {
  const xml = source
    // Ignore old section settings saved by Track Changes.
    .replace(/<w:sectPrChange\b[\s\S]*?<\/w:sectPrChange>/g, "")
    .replace(/<w:sectPr\b([^>]*)\/>/g, "<w:sectPr$1></w:sectPr>");
  const sections: Section[] = [];
  const all = Array.from(
    xml.matchAll(/<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>/g),
  );
  let links: Record<string, string> = {};
  let out = "";
  let from = 0;
  all.forEach((match, index) => {
    const own = match[0];
    const link = /<w:(header|footer)Reference\b[^>]*\/>/g;
    links = { ...links };
    for (const found of Array.from(own.matchAll(link))) {
      const type = /w:type="(\w+)"/.exec(found[0])?.[1] ?? "default";
      links[found[1][0] + type] = found[0];
    }
    const number = /<w:pgNumType\b([^>]*)\/>/.exec(own)?.[1] ?? "";
    const title = /<w:titlePg\b([^>]*)\/>/.exec(own)?.[1];
    const start = /w:start="(\d+)"/.exec(number)?.[1];
    sections.push({
      parts: Object.fromEntries(
        Object.entries(links).map(([kind, text]) => [
          kind,
          /:id="([^"]*)"/.exec(text)?.[1] ?? "",
        ]),
      ),
      titlePage: title !== undefined && !/w:val="(0|false|off)"/.test(title),
      format: /w:fmt="(\w+)"/.exec(number)?.[1] ?? "decimal",
      start: start ? Math.min(Number(start), 100000) : undefined,
    });
    const open = own.indexOf(">") + 1;
    const at = match.index ?? 0;
    // Use A4 when the file leaves out the page size. Otherwise the Word reader
    // can put the whole section on one tall page.
    const size = /<w:pgSz\b/.test(own)
      ? ""
      : '<w:pgSz w:w="11906" w:h="16838"/>';
    out +=
      xml.slice(from, at) +
      own.slice(0, open) +
      Object.values(links).join("") +
      size +
      own.slice(open).replace(link, "");
    from = at + own.length;
    // Word puts section settings in the last paragraph of the section. Mark it
    // so we can match the pages to the right headers and footers.
    const next = all[index + 1];
    const end = xml.indexOf("</w:p>", from);
    if (!next || end < 0 || end > (next.index ?? 0)) return;
    const type = /<w:type\b[^>]*w:val="(\w+)"/.exec(next[0])?.[1];
    out +=
      xml.slice(from, end) +
      `<w:bookmarkStart w:id="0" w:name="${SECTION_END}${index}"/>` +
      (type === "continuous" ? "" : '<w:r><w:br w:type="page"/></w:r>');
    from = end;
  });
  return { xml: out + xml.slice(from), sections };
}

async function prepare(file: Blob) {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(file);
  let sections: Section[] = [];
  let incomplete = false;
  // The Word reader skips the setting that hides space between neighbouring
  // paragraphs with the same style. This is common in lists.
  const contextual = new Map<string, boolean>();
  for (const name of Object.keys(zip.files)) {
    if (
      !/^word\/(document|styles|numbering|footnotes|endnotes|header\d+|footer\d+)\.xml$/.test(
        name,
      )
    )
      continue;
    let xml = fixPart(await zip.files[name].async("string"));
    if (name === "word/styles.xml") {
      const style =
        /<w:style\b[^>]*w:styleId="([^"]*)"[^>]*>[\s\S]*?<\/w:style>/g;
      for (const [own, id] of Array.from(xml.matchAll(style))) {
        const flag = /<w:contextualSpacing\b([^>]*)\/>/.exec(own)?.[1];
        if (flag !== undefined) {
          contextual.set(id, !/w:val="(0|false|off)"/.test(flag));
        }
      }
    }
    if (name === "word/document.xml") {
      ({ xml, sections } = fixSections(xml));
      // The Word reader leaves out charts, SmartArt and embedded objects.
      incomplete = /<(c:chart|dgm:relIds|w:object)\b/.test(xml);
    }
    zip.file(name, xml);
  }
  return {
    file: await zip.generateAsync({ type: "blob" }),
    sections,
    incomplete,
    contextual,
  };
}

const FONT = ["font-family", "font-size"];
const INDENT = ["margin-inline-start", "text-indent"];

// A paragraph can replace an inherited tab stop at the same position.
const addTabs = (base: any[] = [], own: any[] = []) => [
  ...base.filter(
    (stop) => !own.some((other) => other.position === stop.position),
  ),
  ...own,
];

function fixParsed(parsed: any, contextual: Map<string, boolean>): string[] {
  // A style can override its base style. The Word reader applies them in the
  // opposite order, so merge them here and remove the link to the base style.
  const styles: any[] = parsed.stylesPart?.styles ?? [];
  const byId = new Map(styles.map((style) => [style.id, style]));
  const done = new Set();
  const inherit = (style: any) => {
    if (done.has(style)) return;
    done.add(style);
    // A paragraph style with its own indent overrides the indent from its list.
    const own = style.styles?.find((x: any) => x.target === "p")?.values ?? {};
    const indents = INDENT.some((name) => name in own)
      ? true
      : style.paragraphProps?.numbering
        ? false
        : undefined;
    const base = style.basedOn && byId.get(style.basedOn);
    delete style.basedOn;
    style.indents = indents;
    style.contextual = contextual.get(style.id);
    if (!base) return;
    inherit(base);
    style.indents = indents ?? base.indents;
    style.contextual ??= base.contextual;
    style.paragraphProps = {
      ...base.paragraphProps,
      ...style.paragraphProps,
      tabs: addTabs(base.paragraphProps?.tabs, style.paragraphProps?.tabs),
    };
    style.runProps = { ...base.runProps, ...style.runProps };
    for (const inherited of base.styles ?? []) {
      const own = style.styles.find((x: any) => x.target === inherited.target);
      if (own) own.values = { ...inherited.values, ...own.values };
      else style.styles.push({ ...inherited, values: { ...inherited.values } });
    }
  };
  for (const style of styles) {
    inherit(style);
    if (style.target !== "p") continue;
    let paragraph = style.styles.find((x: any) => x.target === "p");
    if (!paragraph)
      style.styles.push((paragraph = { target: "p", values: {} }));
    // Keep the heading on the same page as the paragraph that follows it.
    if (style.paragraphProps?.keepNext)
      paragraph.values["break-after"] = "avoid";
    // Set the paragraph font too. Otherwise the browser can use the surrounding
    // font to work out the height of the line.
    const words = style.styles.find((x: any) => x.target === "span")?.values;
    for (const name of FONT) {
      if (words?.[name]) paragraph.values[name] = words[name];
    }
  }

  const isHard = (child: any) =>
    child.type === "break" && child.break === "page";
  const isSoft = (child: any) =>
    child.type === "break" && child.break === "lastRenderedPageBreak";
  const each = (element: any, paragraph?: any) => {
    if (element.type === "paragraph") paragraph = element;
    if (element.type === "image") {
      const [left, top, right, bottom] = element.srcRect ?? [0, 0, 0, 0];
      element.className =
        SHOWN + [left, top, right, bottom, element.rotation ?? 0].join("_");
    }
    // Mark tabs for layout once their positions can be measured. Mark footnotes
    // so we can tell them apart from endnotes.
    element.children = element.children?.flatMap(
      (child: any, index: number) => {
        if (child.type === "footnoteReference") {
          return [{ type: "bookmarkStart", name: NOTE }, child];
        }
        // Word saves where each page starts. Some of these breaks already have a
        // bookmark from the earlier loop over paragraphs.
        if (isSoft(child)) {
          return element.children[index + 1]?.name?.startsWith(PAGE_TOP)
            ? child
            : [child, { type: "bookmarkStart", name: PAGE_TOP }];
        }
        if (child.type !== "tab" || !paragraph) return child;
        paragraph.hasTab = true;
        return { type: "bookmarkStart", name: TAB };
      },
    );
    element.children?.forEach((child: any) => each(child, paragraph));
    // A run that contains only tabs should not make the line taller.
    if (
      element.type === "run" &&
      element.children?.length &&
      element.children.every((child: any) => child.name === TAB)
    ) {
      element.cssStyle = {
        ...element.cssStyle,
        "font-size": "0",
        "line-height": "0",
      };
    }
    // Mark header rows so they can be repeated when a table crosses a page.
    if (element.type === "row" && element.isHeader) {
      element.className = `${element.className ?? ""} docx-head`;
    }
    // Use the column widths saved by Word. If the browser picks its own widths,
    // text may wrap differently and change where the table breaks across pages.
    if (element.type === "table") {
      const widths: number[] = (element.columns ?? []).map((column: any) =>
        parseFloat(column.width),
      );
      if (widths.length > 0 && widths.every((width) => width > 0)) {
        element.cssStyle = {
          ...element.cssStyle,
          "table-layout": "fixed",
          width: `${widths.reduce((sum, width) => sum + width)}pt`,
        };
      }
    }
    if (element.type !== "paragraph") return;
    const style = (element.cssStyle ??= {});
    if (element.keepNext) style["break-after"] = "avoid";
    // The Word reader handles this setting on a style but misses it on a paragraph.
    if (element.pageBreakBefore) style["break-before"] = "column";
    // Set the indent on the paragraph so the list style cannot override it.
    const named = byId.get(element.styleName);
    if (
      !element.numbering &&
      named?.indents &&
      named.paragraphProps?.numbering
    ) {
      const values =
        named.styles.find((x: any) => x.target === "p")?.values ?? {};
      for (const name of INDENT) {
        if (values[name] && !style[name]) style[name] = values[name];
      }
    }
    const runs = element.children.filter(
      (run: any) => run.type === "run" && shows(run),
    );
    for (const name of FONT) {
      const values = new Set(runs.map((run: any) => run.cssStyle?.[name]));
      const [value] = Array.from(values);
      if (values.size === 1 && value) style[name] = value;
    }
    // Word uses the font size of the paragraph mark for an empty paragraph.
    if (!shows(element) && element.runProps?.fontSize) {
      style["font-size"] = element.runProps.fontSize;
    }
    const stops = addTabs(named?.paragraphProps?.tabs, element.tabs)
      .filter((stop: any) => stop.style !== "clear" && stop.style !== "bar")
      .map(
        (stop: any) =>
          `${parseFloat(stop.position)}:${stop.style}:${stop.leader ?? ""}`,
      );
    if (element.hasTab && stops.length > 0) {
      element.children.unshift({
        type: "bookmarkStart",
        name: TAB_STOPS + stops.join("|"),
      });
    }
  };

  // A plain bookmark marks a page break saved by Word. The suffix tells us
  // which spacing to use at the top of the page.
  // "start" is a saved break where Word left out the space above the paragraph.
  // "break" starts a paragraph after a manual page break, also without that space.
  // "rest" continues the same paragraph after a manual page break.
  const shows = (element: any): boolean =>
    element.type === "text"
      ? !!element.text?.trim()
      : element.type === "image" || !!element.children?.some(shows);
  const find = (runs: any[], wanted: (child: any) => boolean) => {
    const index = runs.findIndex((run) => run.children?.some(wanted));
    if (index < 0) return undefined;
    const children: any[] = runs[index].children;
    const at = children.findIndex(wanted);
    return {
      before: [
        ...runs.slice(0, index),
        { children: children.slice(0, at) },
      ].some(shows),
      follows: at < children.length - 1 || index < runs.length - 1,
      mark: (kind: string) =>
        children.splice(at + 1, 0, {
          type: "bookmarkStart",
          name: PAGE_TOP + kind,
        }),
    };
  };
  // Track whether the previous paragraph ended a section or a page.
  let section = true;
  let page = false;
  for (const paragraph of parsed.documentPart?.body?.children ?? []) {
    const runs: any[] =
      (paragraph.type === "paragraph" && paragraph.children) || [];
    const last = runs.flatMap((run) => run.children ?? []).pop();
    const plain =
      !section &&
      !(
        paragraph.pageBreakBefore ??
        byId.get(paragraph.styleName)?.paragraphProps?.pageBreakBefore
      );
    // A bookmark after a final page break would create an empty paragraph.
    const hard = find(runs, isHard);
    if (hard?.follows) hard.mark("rest");
    const soft = find(runs, isSoft);
    if (plain && soft && !soft.before) soft.mark("start");
    else if (plain && page && !soft) {
      runs.unshift({ type: "bookmarkStart", name: PAGE_TOP + "break" });
    }
    section = !!paragraph.sectionProps;
    page = !!last && isHard(last);
  }

  for (const part of [parsed.documentPart?.body, ...(parsed.parts ?? [])]) {
    const root = part?.rootElement ?? part;
    if (root?.children) each(root);
  }
  return styles.filter((style) => style.contextual).map((style) => style.id);
}

// Word measures tab stops from the left edge of the text area. After the
// last tab stop it uses the default spacing. Text can extend past a right
// indent, as page numbers often do in a table of contents.
function layoutTabs(root: HTMLElement, defaultStop: number) {
  const doc = root.ownerDocument;
  const view = doc.defaultView!;
  const lines = new Map<HTMLElement, HTMLElement[]>();
  for (const tab of Array.from(
    root.querySelectorAll<HTMLElement>(`[id="${TAB}"]`),
  )) {
    const paragraph = tab.closest("p");
    if (paragraph) lines.set(paragraph, [...(lines.get(paragraph) ?? []), tab]);
  }
  // Place the first tab in every paragraph before measuring the second.
  // Collect the measurements before changing the layout.
  for (let index = 0; lines.size > 0; index += 1) {
    const changes: (() => void)[] = [];
    for (const [paragraph, tabs] of Array.from(lines)) {
      const tab = tabs[index];
      if (!tab) {
        lines.delete(paragraph);
        continue;
      }
      const area = paragraph.closest("td,th,article,header,footer,li") ?? root;
      const areaStyle = view.getComputedStyle(area);
      const areaLeft =
        area.getBoundingClientRect().left +
        parseFloat(areaStyle.borderLeftWidth) +
        parseFloat(areaStyle.paddingLeft);
      const areaWidth =
        area.clientWidth -
        parseFloat(areaStyle.paddingLeft) -
        parseFloat(areaStyle.paddingRight);
      const box = paragraph.getBoundingClientRect();
      const at = tab.getBoundingClientRect().left - areaLeft;
      const mark = paragraph.querySelector(`:scope > [id^="${TAB_STOPS}"]`);
      const stops = (mark?.id.slice(TAB_STOPS.length).split("|") ?? []).map(
        (stop) => {
          const [position, style, leader] = stop.split(":");
          return { at: Number(position) * PX_PER_PT, style, leader };
        },
      );
      // A hanging indent also acts as a tab stop.
      if (parseFloat(view.getComputedStyle(paragraph).textIndent) < 0) {
        stops.push({ at: box.left - areaLeft, style: "left", leader: "" });
      }
      const size = defaultStop * PX_PER_PT || 48;
      const stop = stops
        .sort((a, b) => a.at - b.at)
        .find((candidate) => candidate.at > at + 0.5) ?? {
        at: (Math.floor(at / size) + 1) * size,
        style: "left",
        leader: "",
      };
      const end = Math.min(stop.at, Math.max(areaWidth, at));
      // A right or centre tab lines up the text that follows it.
      const after = doc.createRange();
      after.setStartAfter(tab);
      if (tabs[index + 1]) after.setEndBefore(tabs[index + 1]);
      else after.setEndAfter(paragraph.lastChild!);
      const aligned = stop.style !== "left" && stop.style !== "num";
      // Half the text sits past the stop for a centre tab.
      const width =
        end -
        at +
        (stop.style === "center" ? after.getBoundingClientRect().width / 2 : 0);
      const line =
        stop.leader === "dot" || stop.leader === "middleDot"
          ? ";border-bottom:1px dotted"
          : stop.leader === "hyphen"
            ? ";border-bottom:1px dashed"
            : stop.leader && stop.leader !== "none"
              ? ";border-bottom:1px solid"
              : "";
      const hang = Math.max(0, end - (box.right - areaLeft));
      changes.push(() => {
        if (!aligned) {
          tab.style.cssText =
            `display:inline-block;width:${Math.max(0, width)}px` + line;
          return;
        }
        // Keep the tab and its text on one line. A page number can change width
        // later and still needs to end at the same stop. The negative margin lets
        // it extend beyond the paragraph indent.
        const piece = doc.createElement("span");
        piece.style.cssText =
          "display:inline-flex;align-items:baseline;white-space:nowrap;" +
          `text-indent:0;width:${Math.max(0, width)}px` +
          (tabs[index + 1] ? "" : `;margin-right:${-hang - 2}px`);
        tab.style.cssText = "flex:1" + line;
        after.setStartBefore(tab);
        piece.append(after.extractContents());
        piece.prepend(tab);
        after.insertNode(piece);
      });
    }
    changes.forEach((change) => change());
  }
}

// Choose fonts with similar letter widths so missing fonts change as few
// line breaks as possible.
const SIMILAR_FONTS: [RegExp, string][] = [
  [/calibri|aptos/i, "Calibri, Carlito, sans-serif"],
  [/cambria/i, "Caladea, serif"],
  [/arial|helvetica/i, "Helvetica, Arimo, 'Liberation Sans', sans-serif"],
  [/times/i, "Times, Tinos, 'Liberation Serif', serif"],
  [/courier|consolas|mono/i, "'Courier New', Cousine, monospace"],
  [/georgia|garamond|palatino|antiqua|bookman|century/i, "serif"],
];

// Word measures line spacing from the normal height of a line in that font.
// CSS uses the font size, which can be smaller.
async function fixStyles(doc: Document, body: HTMLElement) {
  // The line height of each font. An empty font name means the document font.
  const lines = new Map<string, number>();
  const article = body.querySelector("article") ?? body;
  // Measure the line height of a font by putting one big letter on the page.
  // A big letter makes the rounding error small. The probe must show only the
  // line. So it sits outside the text flow and has no margin or border or
  // padding. Otherwise a table the text wraps around or a border the document
  // puts on paragraphs makes the line look taller than it is.
  const probeFor = (font: string) => {
    const probe = doc.createElement("p");
    probe.textContent = "x";
    probe.style.cssText =
      "font-size:100px;line-height:normal;margin:0;border:0;padding:0;min-height:0;position:absolute";
    probe.style.fontFamily = font;
    article.appendChild(probe);
    return probe;
  };
  // The styles that need a line height. They are measured in a second pass so
  // a substitute font loads first and its real line height is used.
  const styled: CSSStyleDeclaration[] = [];
  const substitute = (style: CSSStyleDeclaration) => {
    styled.push(style);
    if (style.fontFamily) {
      if (!/(^|[\s,])(sans-serif|serif|monospace)$/.test(style.fontFamily)) {
        const similar = SIMILAR_FONTS.find(([name]) =>
          name.test(style.fontFamily),
        );
        style.fontFamily += `, ${similar?.[1] ?? "sans-serif"}`;
      }
    }
    const indent = style.textIndent;
    if (indent) {
      style.setProperty(HANG, indent.startsWith("-") ? indent.slice(1) : "0pt");
    }
  };
  const measure = (style: CSSStyleDeclaration) => {
    const spacing = Number(style.lineHeight);
    if (spacing === 1) style.lineHeight = "normal";
    else if (spacing) {
      style.lineHeight = `calc(${spacing} * var(${LINE}, ${lines.get("")}))`;
    }
    if (style.fontFamily) {
      style.setProperty(LINE, String(lines.get(style.fontFamily)));
    }
  };
  for (const sheet of Array.from(doc.styleSheets)) {
    for (const rule of Array.from(sheet.cssRules) as CSSStyleRule[]) {
      // Skip font rules and the list rule that already reads the hanging indent.
      if (rule.selectorText && !rule.style.minWidth.includes(HANG)) {
        substitute(rule.style);
      }
      // In Word, a paragraph style wins over a table style. Give named paragraph
      // styles more weight and use the default only where no style was set.
      const selector = rule.selectorText ?? "";
      if (/^(p|span)\.[^,]+$/.test(selector)) {
        rule.selectorText = `.docx ${selector}`;
      } else if (/^\.docx (p|span), /.test(selector)) {
        rule.selectorText = selector.replace(
          /^\.docx (p|span), /,
          '.docx $1:not([class*="docx_"]), .docx ',
        );
      }
    }
  }
  for (const element of Array.from(
    body.querySelectorAll<HTMLElement>(
      '[style*="line-height"],[style*="text-indent"],[style*="font-family"]',
    ),
  )) {
    substitute(element.style);
  }
  // A substitute font only starts to load when a letter on the page needs it.
  // The letter we measure can be missing from the real font and then it falls
  // back to the substitute. So put a probe for every font on the page before we
  // wait. The fonts load while we wait. Measuring after the wait would ask too
  // late and read a fallback height.
  const probes = new Map<string, HTMLElement>([["", probeFor("")]]);
  for (const style of styled) {
    if (style.fontFamily && !probes.has(style.fontFamily)) {
      probes.set(style.fontFamily, probeFor(style.fontFamily));
    }
  }
  body.getBoundingClientRect();
  await doc.fonts.ready;
  for (const [font, probe] of probes) {
    lines.set(font, probe.getBoundingClientRect().height / 100 || 1.15);
    probe.remove();
  }
  for (const style of styled) {
    measure(style);
  }
}

// Some Word styles leave no gap between two paragraphs with the same style.
function fixSpacing(body: HTMLElement, styles: string[]) {
  for (const id of styles) {
    // Use the same class name the Word reader gives this style.
    const name = CSS.escape(
      `docx_${id.replace(/[ .]+/g, "-").replace(/&+/g, "and").toLowerCase()}`,
    );
    for (const second of Array.from(
      body.querySelectorAll<HTMLElement>(`p.${name} + p.${name}`),
    )) {
      second.style.marginTop = "0";
      (second.previousElementSibling as HTMLElement).style.marginBottom = "0";
    }
  }
}

// The Word reader starts the footnotes at one on each page. Number both the
// references and the notes in order through the document.
function fixNotes(sheets: HTMLElement[]) {
  let number = 0;
  for (const sheet of sheets) {
    const marks = Array.from(sheet.querySelectorAll(`[id="${NOTE}"]`));
    const list = marks.length ? sheet.querySelector(":scope > ol") : null;
    list?.classList.add("docx-notes");
    marks.forEach((mark, index) => {
      number += 1;
      if (mark.nextElementSibling?.matches("sup")) {
        mark.nextElementSibling.textContent = String(number);
      }
      const note = list?.children[index];
      const small = sheet.ownerDocument.createElement("sup");
      small.textContent = String(number);
      (note?.querySelector("p") ?? note)?.prepend(small);
    });
  }
}

// For each axis, the bookmark gives the starting edge, the kind of position
// and its value. The last value is "1" if the picture is behind the text.
const floatMark = (image: Element) => {
  const mark = image.closest("p > *")?.previousElementSibling;
  return mark?.id.startsWith(FLOATS)
    ? mark.id.slice(FLOATS.length).split("_")
    : undefined;
};

// Word uses 12700 units per point for picture positions.
const emuPixels = (length: string) => (Number(length) / 12700) * PX_PER_PT || 0;

const isEmpty = (element: Element) =>
  !element.textContent?.trim() && !element.querySelector("img,svg,table,math");

// Pictures in front of or behind text are painted later. Hide them during
// layout so they do not push text onto another page. For wide pictures,
// let blank paragraphs sit beside them and start the next text below.
function fixPictures(body: HTMLElement) {
  const view = body.ownerDocument.defaultView!;
  for (const picture of Array.from(body.querySelectorAll("img"))) {
    const box = picture.parentElement!;
    if (box.style.height === "0px") picture.style.display = "none";
    const area = box.closest("td,th,article,header,footer");
    if (!box.style.float || !area) continue;
    // Float the picture at the nearer edge and keep the offset Word saved.
    // This leaves room for the text to wrap beside it.
    const [fromX, kindX, valueX, fromY, kindY, valueY] =
      floatMark(picture) ?? [];
    if (kindX === "posOffset") {
      const sheet = box.closest("section");
      const left =
        emuPixels(valueX) -
        (sheet && /page|leftMargin/.test(fromX)
          ? parseFloat(view.getComputedStyle(sheet).paddingLeft)
          : 0);
      const right = area.clientWidth - left - box.offsetWidth;
      if (left <= right) box.style.marginLeft = `${Math.max(0, left)}px`;
      else {
        box.style.float = "right";
        box.style.marginRight = `${Math.max(0, right)}px`;
      }
    }
    if (kindY === "posOffset" && /paragraph|line/.test(fromY)) {
      box.style.marginTop = `${Math.max(0, emuPixels(valueY))}px`;
    }
    if (box.offsetWidth <= area.clientWidth / 2) continue;
    let next = box.closest("p")?.nextElementSibling as HTMLElement | null;
    while (next && isEmpty(next)) next = next.nextElementSibling as HTMLElement;
    if (next) next.style.clear = "both";
  }
}

type Flow = {
  // A single sheet can span several printed pages.
  sheet: HTMLElement;
  // Each column holds one page of text.
  body: HTMLElement;
  pages: number;
  zoom: number;
  width: number;
  height: number;
  section: Section;
  // Set on the first group of pages in a section.
  first: boolean;
  // Word's page number for the first page in this group.
  number: number;
};

function formatNumber(value: number, format: string): string {
  // An unusually large page number would take too many letters to write out.
  if (!Number.isInteger(value) || value < 1 || value > 100000) {
    return String(value);
  }
  const roman = () => {
    let left = value;
    let out = "";
    const digits: [number, string][] = [
      [1000, "m"],
      [900, "cm"],
      [500, "d"],
      [400, "cd"],
      [100, "c"],
      [90, "xc"],
      [50, "l"],
      [40, "xl"],
      [10, "x"],
      [9, "ix"],
      [5, "v"],
      [4, "iv"],
      [1, "i"],
    ];
    for (const [amount, letters] of digits) {
      while (left >= amount) {
        out += letters;
        left -= amount;
      }
    }
    return out;
  };
  const letter = () =>
    String.fromCharCode(97 + ((value - 1) % 26)).repeat(Math.ceil(value / 26));
  switch (format) {
    case "lowerRoman":
      return roman();
    case "upperRoman":
      return roman().toUpperCase();
    case "lowerLetter":
      return letter();
    case "upperLetter":
      return letter().toUpperCase();
    default:
      return String(value);
  }
}

// Look for text or a picture on the chosen side of the mark.
function showsBeside(paragraph: Element, mark: Element, after: boolean) {
  const range = paragraph.ownerDocument.createRange();
  range.selectNodeContents(paragraph);
  if (after) range.setStartAfter(mark);
  else range.setEndBefore(mark);
  const following = Node.DOCUMENT_POSITION_FOLLOWING;
  return (
    !!range.toString().trim() ||
    Array.from(paragraph.querySelectorAll("img,svg,math")).some(
      (drawn) => !!(mark.compareDocumentPosition(drawn) & following) === after,
    )
  );
}

// A paragraph that continues on the next page keeps its list number on the first page.
function drawAsRest(paragraph: HTMLElement) {
  paragraph.style.marginTop = "0";
  paragraph.style.textIndent = "0";
  paragraph.classList.add("docx-rest");
}

function splitParagraph(paragraph: HTMLElement, mark: Element) {
  const range = paragraph.ownerDocument.createRange();
  range.setStartBefore(mark);
  range.setEndAfter(paragraph.lastChild!);
  const rest = paragraph.cloneNode(false) as HTMLElement;
  rest.append(range.extractContents());
  paragraph.after(rest);
  drawAsRest(rest);
  return rest;
}

// Keep the heading rows on both pages. If a merged cell crosses the break,
// start it again in the first row on the next page.
function splitTable(row: Element) {
  const table = row.parentElement!;
  const head = table.cloneNode(false) as HTMLElement;
  const repeated: Node[] = [];
  while (table.firstElementChild !== row) {
    const child = table.firstElementChild!;
    if (child.matches("colgroup,.docx-head"))
      repeated.push(child.cloneNode(true));
    head.append(child);
  }
  table.before(head);
  table.prepend(...repeated);
  const merged = new Map<number, HTMLTableCellElement>();
  for (
    let below: Element | null = row;
    below && (below === row || merged.size > 0);
    below = below.nextElementSibling
  ) {
    let column = 0;
    for (const cell of Array.from((below as HTMLTableRowElement).cells)) {
      const above = merged.get(column);
      if (cell.style.display !== "none") merged.delete(column);
      else if (above) above.rowSpan += 1;
      else if (below === row) {
        cell.style.display = "";
        cell.rowSpan = 1;
        merged.set(column, cell);
      }
      column += cell.colSpan;
    }
  }
}

// Use Word's saved page breaks where they still fit. Between breaks the
// browser lays out the text in columns, each the size of a page.
function paginate(sheets: HTMLElement[], sections: Section[]) {
  const flows: Flow[] = [];
  const ends = new Map<string, HTMLElement>();
  const marked = `[id^="${PAGE_TOP}"]`;
  const tops = (paragraph?: Element | null) =>
    paragraph?.matches("p")
      ? Array.from(paragraph.querySelectorAll(marked))
          .filter((mark) => !showsBeside(paragraph, mark, false))
          .map((mark) => mark.id.slice(PAGE_TOP.length))
      : [];
  const all = sheets.map((sheet) => {
    const content = Array.from(sheet.children).filter(
      (child) => !/^(HEADER|FOOTER)$/.test(child.tagName),
    ) as HTMLElement[];
    return { sheet, content, empty: content.every(isEmpty) };
  });
  let sectionIndex = 0;
  // An empty sheet can have a header or footer even though we skip its body.
  let drawnFor: Section | undefined;
  let shownFor: Section | undefined;
  let number = 0;
  all.forEach(({ sheet, content, empty }, index) => {
    const doc = sheet.ownerDocument;
    const section = sections[sectionIndex] ?? sections[sections.length - 1];
    sectionIndex += sheet.querySelectorAll(`[id^="${SECTION_END}"]`).length;
    // A title page can have its own header and footer.
    const drawn =
      section?.titlePage && drawnFor !== section ? "first" : "default";
    drawnFor = section;
    for (const [end, tag] of [
      ["h", "header"],
      ["f", "footer"],
    ]) {
      const element = sheet.querySelector<HTMLElement>(`:scope > ${tag}`);
      const part =
        section?.parts[end + drawn] ?? section?.parts[end + "default"];
      const key = part + sheet.getAttribute("style");
      if (element && part && !ends.has(key)) ends.set(key, element);
    }
    if (empty) return;
    let first = shownFor !== section;
    shownFor = section;
    // Measure the space for text before moving the header or footer.
    const box = sheet.getBoundingClientRect();
    const style = doc.defaultView!.getComputedStyle(sheet);
    const height = parseFloat(style.minHeight) || box.height;
    const left = parseFloat(style.paddingLeft);
    const right = parseFloat(style.paddingRight);
    const footer = sheet.querySelector(":scope > footer");
    const above = content[0].getBoundingClientRect().top - box.top;
    const below = footer
      ? box.bottom - footer.getBoundingClientRect().top
      : parseFloat(style.paddingBottom);
    const width = box.width - left - right;
    // For smaller text, give each column more room and scale it down when drawing.
    const layout = (body: HTMLElement, zoom: number) => {
      body.style.cssText =
        `position:absolute;left:${left / zoom}px;top:${above / zoom}px;` +
        `width:${width / zoom}px;height:${(height - above - below) / zoom}px;` +
        `column-width:${width / zoom}px;column-gap:${(left + right) / zoom}px;` +
        "column-fill:auto";
      return Math.max(
        1,
        Math.round(
          (body.scrollWidth + (left + right) / zoom) / (box.width / zoom),
        ),
      );
    };

    const notes = sheet.querySelector<HTMLElement>(":scope > .docx-notes");
    const rest = content.filter((child) => child !== notes);
    const parts: HTMLElement[][] = [];
    // Page count for each part, based on the breaks Word saved.
    const wordPages = [1];
    const broken = new Map<Element, number>();
    // Word can leave old page breaks in the file. Measure each break before moving
    // any text, and count the space its footnotes need.
    const marks = Array.from(sheet.querySelectorAll(marked));
    const tall = height - above - below;
    const down = (element: Element) => element.getBoundingClientRect().top;
    const placed = marks.map(down);
    const numbers = Array.from(sheet.querySelectorAll(`[id="${NOTE}"]`)).map(
      down,
    );
    const noteTall = Array.from(notes?.children ?? []).map(
      (note) => note.getBoundingClientRect().height,
    );
    let pageTop = down(content[0]);
    marks.forEach((mark, index) => {
      const article = rest.find((element) => element.contains(mark));
      if (!article) return;
      const noteRoom = numbers.reduce(
        (sum, at, note) =>
          at >= pageTop && at < placed[index]
            ? sum + (noteTall[note] ?? 0)
            : sum,
        0,
      );
      // In a document with several columns, height alone cannot tell us where a page ends.
      const columns = Number(article.style.columnCount) > 1;
      if (!columns && placed[index] - pageTop + noteRoom < 0.7 * tall) return;
      let node: Element = mark;
      while (node.parentElement !== article) node = node.parentElement!;
      let row = mark.closest("tr");
      while (row?.parentElement?.closest("tr")) {
        row = row.parentElement.closest("tr");
      }
      let next: Element | null = null;
      if (row?.parentElement === node) {
        let cell: Element = mark;
        while (cell.parentElement !== row) cell = cell.parentElement!;
        // Keep the row together here. Word can mark the same break in several cells,
        // so count the breaks in the cell with the most.
        if (showsBeside(cell, mark, false)) {
          const times = (broken.get(cell) ?? 0) + 1;
          broken.set(cell, times);
          if (times > (broken.get(row) ?? 0)) {
            broken.set(row, times);
            wordPages[wordPages.length - 1] += 1;
            pageTop = placed[index];
          }
          return;
        }
        // If only heading rows come before this row, move the whole table.
        let before = row.previousElementSibling;
        while (before?.matches(".docx-head")) {
          before = before.previousElementSibling;
        }
        if (before?.matches("tr")) splitTable(row);
        next = node;
      } else if (!row && node.matches("p")) {
        next = !showsBeside(node, mark, false)
          ? node
          : showsBeside(node, mark, true)
            ? splitParagraph(node as HTMLElement, mark)
            : node.nextElementSibling;
      }
      if (!next) return;
      // Move the part before the break once. The rest can stay where it is.
      const part = rest.splice(0, rest.indexOf(article));
      if (next !== article.firstElementChild) {
        const before = article.cloneNode(false) as HTMLElement;
        while (article.firstElementChild !== next) {
          before.append(article.firstElementChild!);
        }
        part.push(before);
      }
      if (part.length === 0) return;
      parts.push(part);
      wordPages.push(1);
      pageTop = placed[index];
    });
    parts.push(rest);
    // A saved break at the start of the next sheet tells us where this one ended.
    const after = all.slice(index + 1).find((next) => !next.empty);
    const known = tops(after?.content[0].firstElementChild).some(
      (kind) => kind === "" || kind === "start",
    );

    // Keep the footer in place while moving the text into columns.
    sheet.insertBefore(doc.createElement("div"), footer).style.flex = "1";
    parts.forEach((articles, order) => {
      // Trailing empty paragraphs can push a blank page into the preview.
      const end = articles[articles.length - 1];
      while (
        end.lastElementChild?.matches("p") &&
        isEmpty(end.lastElementChild)
      ) {
        end.lastElementChild.remove();
      }
      if (articles.every(isEmpty)) return;
      const start = articles[0].firstElementChild as HTMLElement | null;
      const kinds = tops(start);
      if (start && kinds.includes("rest")) drawAsRest(start);
      else if (start && (kinds.includes("start") || kinds.includes("break"))) {
        start.style.marginTop = "0";
      }
      const body = doc.createElement("div");
      body.className = "docx";
      body.append(...articles);
      const named = body.querySelectorAll(`[id="${NOTE}"]`).length;
      const list =
        notes && named ? (notes.cloneNode(false) as HTMLElement) : undefined;
      if (list) {
        list.append(...Array.from(notes!.children).slice(0, named));
        body.append(list);
      }
      sheet.insertBefore(body, footer);
      let zoom = 1;
      let pages = layout(body, zoom);
      // Text can wrap a little earlier in the browser than in Word. Try a smaller
      // size when it spills past a saved break. If Word skipped some breaks, use
      // only a small change that saves a page.
      const fits = wordPages[order];
      if ((order < parts.length - 1 || known) && pages > fits) {
        let saves = 1;
        for (const smaller of [0.985, 0.97, 0.95, 0.92]) {
          const count = layout(body, smaller);
          if (count <= fits) zoom = smaller;
          else if (saves === 1 && count < pages && smaller >= 0.97) {
            saves = smaller;
          }
          if (zoom < 1) break;
        }
        if (zoom === 1) zoom = saves;
        pages = layout(body, zoom);
      }
      // Move footnotes to the bottom when they all fit on one page.
      const rects = list?.getClientRects();
      if (list && rects?.length === 1) {
        const room = body.getBoundingClientRect().bottom - rects[0].bottom;
        list.style.paddingTop = `${Math.max(0, room - 1)}px`;
      }
      number =
        first && section?.start !== undefined ? section.start : number + 1;
      flows.push({
        sheet,
        body,
        pages,
        zoom,
        width: box.width,
        height,
        section: section ?? { parts: {}, titlePage: false, format: "decimal" },
        first,
        number,
      });
      first = false;
      number += pages - 1;
    });
    notes?.remove();
  });
  return { flows, ends };
}

type Picture = {
  image: HTMLImageElement;
  page: number;
  // The centre of the picture, measured from the top left of its page.
  x: number;
  y: number;
  width: number;
  height: number;
  behind: boolean;
};

// The renderer gives picture sizes in points.
const pixels = (length: string) => parseFloat(length) * PX_PER_PT || 0;

type Paper = { width: number; height: number; text: DOMRect };

// Measure from the top left of the first page. The pitch is the distance
// between the left edges of two pages laid out side by side.
function findPictures(
  root: Element,
  left: number,
  top: number,
  pitch: number,
  paper: Paper,
): Picture[] {
  const view = root.ownerDocument.defaultView!;
  return Array.from(root.querySelectorAll("img")).map((image) => {
    if (image.style.display !== "none") {
      const box = image.getBoundingClientRect();
      const x = box.left + box.width / 2 - left;
      // Headers and footers have no next column, so their pitch is Infinity.
      const page = Number.isFinite(pitch)
        ? Math.max(0, Math.floor(x / pitch))
        : 0;
      return {
        image,
        page,
        x: x - page * (Number.isFinite(pitch) ? pitch : 0),
        y: box.top + box.height / 2 - top,
        width: image.offsetWidth,
        height: image.offsetHeight,
        behind: false,
      };
    }
    // Floating pictures are hidden during layout. Use the saved position and
    // the page where the paragraph starts to place them.
    const width = pixels(image.style.width);
    const height = pixels(image.style.height);
    const paragraph = image.closest("p") ?? image;
    const line =
      paragraph.getClientRects()[0] ?? paragraph.getBoundingClientRect();
    const page = Math.max(0, Math.floor((line.left - left) / pitch));
    const [fromX, kindX, valueX, fromY, kindY, valueY, behind] =
      floatMark(image) ??
      "column_posOffset_0_paragraph_posOffset_0_0".split("_");
    // Word can place a picture relative to the page, its margins or a paragraph.
    // Each pair gives the start and size of that area.
    const { text } = paper;
    const across: Record<string, number[]> = {
      page: [0, paper.width],
      leftMargin: [0, text.left],
      rightMargin: [text.right, paper.width - text.right],
    };
    const down: Record<string, number[]> = {
      page: [0, paper.height],
      margin: [text.top, text.height],
      topMargin: [0, text.top],
      bottomMargin: [text.bottom, paper.height - text.bottom],
    };
    const above = parseFloat(view.getComputedStyle(paragraph).marginTop);
    const start = Math.max(line.top - above, root.getBoundingClientRect().top);
    const edge = (
      kind: string,
      value: string,
      [from, length]: number[],
      size: number,
    ) =>
      kind !== "align"
        ? from + emuPixels(value)
        : value === "center"
          ? from + (length - size) / 2
          : /right|bottom|outside/.test(value)
            ? from + length - size
            : from;
    return {
      image,
      page,
      x:
        width / 2 +
        edge(kindX, valueX, across[fromX] ?? [text.left, text.width], width),
      y:
        height / 2 +
        edge(kindY, valueY, down[fromY] ?? [start - top, 0], height),
      width,
      height,
      behind: behind === "1",
    };
  });
}

// Safari can leave pictures out of the SVG. Draw them directly on the canvas
// in front of or behind the text, as Word does.
function paintPictures(
  context: CanvasRenderingContext2D,
  pictures: Picture[],
  scale: number,
  behind: boolean,
) {
  for (const { image, x, y, width, height, ...picture } of pictures) {
    if (picture.behind !== behind || !image.naturalWidth) continue;
    const [left, top, right, bottom, turn] = (
      image.className.split(SHOWN)[1] ?? "0_0_0_0_0"
    )
      .split("_")
      .map(Number);
    context.save();
    context.translate(x * scale, y * scale);
    context.rotate((turn * Math.PI) / 180);
    context.drawImage(
      image,
      left * image.naturalWidth,
      top * image.naturalHeight,
      (1 - left - right) * image.naturalWidth,
      (1 - top - bottom) * image.naturalHeight,
      (-width / 2) * scale,
      (-height / 2) * scale,
      width * scale,
      height * scale,
    );
    context.restore();
  }
}

// The box is in pixels on the page image. A word that wraps has a box on
// each line. The rest flag tells the viewer to leave out the space between them.
export type PageWord = [
  text: string,
  left: number,
  top: number,
  width: number,
  height: number,
  rest?: boolean,
];

// The viewer puts this text over the page image so the browser can find words.
export type PageText = {
  width: number;
  height: number;
  words: PageWord[];
};

// Save word positions in pixels for the pages we draw. The number or bullet of
// a list item is drawn by the style sheet and is not part of the text. So it
// cannot be found.
function findWords(
  root: Element,
  left: number,
  top: number,
  pitch: number,
  scale: number,
  pages: number,
): PageWord[][] {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  const between = doc.createRange();
  const found: PageWord[][] = [];
  // Round to one decimal place to keep the saved word positions small.
  const round = (length: number) => Math.round(length * 10) / 10;
  const size = (length: number) => round(length * scale);
  const across = Number.isFinite(pitch) ? pitch : 0;
  // Two pieces of text belong to one word when nothing but styling lies between
  // them in the same paragraph. A tab or a line break or a picture starts a new
  // word.
  const sameWord = (before: Node, after: Node) => {
    const paragraph = after.parentElement?.closest("p");
    if (!paragraph || before.parentElement?.closest("p") !== paragraph) {
      return false;
    }
    between.setStartAfter(before);
    between.setEndBefore(after);
    return !between
      .cloneContents()
      .querySelector(
        `:not(span):not(a):not(sub):not(sup):not(ins):not(del),[id="${TAB}"]`,
      );
  };
  // Word can split one word across text nodes, even in the middle of a line.
  let open: PageWord | undefined;
  let openNode: Node = root;
  let openPage = 0;
  let past = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node as Text).data;
    if (/^\s/.test(text)) open = undefined;
    // After the last page we draw most text is not needed. One box around
    // the whole text shows that without a look at each word. Do not take this
    // short cut in the middle of a word because a zero width joiner has a box
    // here but none when each word is measured on its own.
    if (past && !open) {
      range.selectNodeContents(node);
      if (range.getBoundingClientRect().left - left >= pages * across) {
        continue;
      }
    }
    for (const match of Array.from(text.matchAll(/\S+/g))) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      // A word that wraps needs a separate box on each line.
      for (let from = start, to = end; from < end; from = to, to = end) {
        range.setStart(node, from);
        range.setEnd(node, to);
        let boxes = range.getClientRects();
        if (boxes.length > 1) {
          for (to = from + 1; to < end; to += 1) {
            range.setEnd(node, to + 1);
            if (range.getClientRects().length > 1) break;
          }
          range.setEnd(node, to);
          boxes = range.getClientRects();
        }
        const box = boxes[0];
        if (!box?.width || !box.height) continue;
        const x = box.left - left;
        const page = across
          ? Math.max(0, Math.floor((x + box.width / 2) / across))
          : 0;
        // A wide table or a large indent can put a word past the pages we draw
        // while the text below it is back on one of them. So skip the word and
        // keep looking.
        if (page >= pages) {
          past = true;
          open = undefined;
          continue;
        }
        let word: PageWord = [
          text.slice(from, to),
          size(x - page * across),
          size(box.top - top),
          size(box.width),
          size(box.height),
        ];
        // The rest of a word that started on the page before is a new word here.
        const joins = page === openPage;
        if (from > start && joins) word[5] = true;
        if (
          open &&
          from === 0 &&
          joins &&
          Math.abs(open[2] - word[2]) < word[4] / 2 &&
          Math.abs(open[1] + open[3] - word[1]) < word[4] / 10
        ) {
          open[0] += word[0];
          open[3] = round(word[1] + word[3] - open[1]);
          word = open;
        } else {
          // A subscript sits lower than the letters around it and a word can
          // wrap where its styling changes. Such a piece keeps its own box but
          // gets no space before it.
          if (open && from === 0 && joins && sameWord(openNode, node)) {
            word[5] = true;
          }
          (found[page] ??= []).push(word);
        }
        open = to === text.length ? word : undefined;
        openNode = node;
        openPage = page;
      }
    }
  }
  return found;
}

export type DocxPages = {
  images: string[];
  texts: PageText[];
  preview: string;
  // Includes pages beyond the preview limit.
  pageCount: number;
  // Set when the file contains something we cannot draw, such as a chart.
  incomplete: boolean;
};

// Stop at the first page we cannot draw so the pictures keep their page numbers.
export async function docxToPageImages(
  source: Blob,
  maxPages: number,
  pageWidth: number,
  previewWidth: number,
  toJpeg: (canvas: HTMLCanvasElement) => string,
): Promise<DocxPages> {
  const { parseAsync, renderDocument } = await import("docx-preview");
  const { file, sections, incomplete, contextual } = await prepare(source);
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin");
  // Keep the frame hidden but let the browser lay out its contents.
  frame.style.cssText =
    "position:fixed;left:0;top:0;width:1200px;height:900px;border:0;visibility:hidden;pointer-events:none";
  frame.srcdoc = FRAME_HTML;
  const loaded = new Promise((resolve) =>
    frame.addEventListener("load", resolve, { once: true }),
  );
  document.body.appendChild(frame);
  try {
    await loaded;
    const doc = frame.contentDocument!;
    const styles = doc.body.appendChild(doc.createElement("div"));
    const body = doc.body.appendChild(doc.createElement("div"));
    const options = {
      // Let paginate handle Word's saved page breaks.
      ignoreLastRenderedPageBreak: true,
      // Embed the fonts so the SVG can use them.
      useBase64URL: true,
      // Skip embedded web pages because they can contain scripts.
      renderAltChunks: false,
    };
    const parsed = await parseAsync(file, options);
    const tight = fixParsed(parsed, contextual);
    for (const node of await renderDocument(parsed, options)) {
      (node.nodeName === "STYLE" ? styles : body).appendChild(node);
    }
    styles.appendChild(doc.createElement("style")).textContent = EXTRA_CSS;
    // The renderer sizes shapes in the next frame. A hidden tab may never get one.
    await new Promise((resolve) => {
      requestAnimationFrame(resolve);
      setTimeout(resolve, 200);
    });
    // Wait for the embedded fonts from the file so the layout below uses them.
    await doc.fonts.ready;
    const sheets = Array.from(
      body.querySelectorAll<HTMLElement>("section.docx"),
    );
    // fixStyles adds substitute fonts like Caladea for Cambria and waits for
    // them so the line heights and the word boxes use the real font.
    await fixStyles(doc, body);
    fixSpacing(body, tight);
    fixNotes(sheets);
    fixPictures(body);
    layoutTabs(body, parseFloat(parsed.settingsPart?.settings?.defaultTabStop));

    const { flows, ends } = paginate(sheets, sections);
    const pageCount = flows.reduce((sum, flow) => sum + flow.pages, 0);

    const serializer = new XMLSerializer();
    // Pictures are drawn separately. Leave a blank image in each one's place.
    const pageText = (node: Node) =>
      serializer
        .serializeToString(node)
        .replace(/ src="data:[^"]*"/g, ` src="${NO_PICTURE}"`);
    const cssElement = doc.createElementNS(XHTML, "style");
    cssElement.textContent = Array.from(doc.styleSheets)
      .flatMap((sheet) => Array.from(sheet.cssRules))
      .map((rule) => rule.cssText)
      .join("\n");
    const css = serializer.serializeToString(cssElement);

    const images: string[] = [];
    const texts: PageText[] = [];
    let preview = "";
    // The words in a header or footer are measured here in a copy of the page.
    const probe = doc.body.appendChild(doc.createElement("div"));
    probe.className = "docx-wrapper";
    probe.style.cssText =
      "position:absolute;left:0;top:0;display:block;padding:0";
    // Empty copies of earlier list items keep the numbering going across pages.
    let numbered = "";
    drawing: for (const flow of flows) {
      if (images.length >= maxPages) break;
      const content = Array.from(flow.body.childNodes).map(pageText).join("");
      const corner = flow.body.getBoundingClientRect();
      // Only the body text shrinks. The header and footer keep their original size.
      const zooms = [1, flow.zoom];
      const area = flow.body.style;
      const text = new DOMRect(
        parseFloat(area.left),
        parseFloat(area.top),
        parseFloat(area.width),
        parseFloat(area.height),
      );
      const [paper, big] = zooms.map((zoom) => ({
        width: flow.width / zoom,
        height: flow.height / zoom,
        text: new DOMRect(
          (text.x * flow.zoom) / zoom,
          (text.y * flow.zoom) / zoom,
          (text.width * flow.zoom) / zoom,
          (text.height * flow.zoom) / zoom,
        ),
      }));
      const pictures = findPictures(
        flow.body,
        corner.left - text.x,
        corner.top - text.y,
        big.width,
        big,
      );
      const scale = pageWidth / flow.width;
      const words = findWords(
        flow.body,
        corner.left - text.x,
        corner.top - text.y,
        big.width,
        scale * flow.zoom,
        Math.min(flow.pages, maxPages - images.length),
      );
      const setup = flow.sheet.getAttribute("style");
      const background = doc.defaultView!.getComputedStyle(
        flow.sheet,
      ).backgroundColor;
      for (let from = 0; from < flow.pages; from += BATCH) {
        const to = Math.min(
          flow.pages,
          from + BATCH,
          from + maxPages - images.length,
        );
        if (to <= from) break;
        // The copy must match the page size the picture draws in so the header
        // and footer words land where they appear.
        probe.style.width = `${(to - from) * flow.width}px`;
        probe.style.height = `${flow.height}px`;
        // Draw the headers and footers first. Even a picture behind the body text
        // can cover a header or footer.
        let papers = "";
        const onPage: Picture[][][] = [];
        const wordsOnPage: PageWord[][] = [];
        for (let page = from; page < to; page += 1) {
          // A title page with no header or footer of its own leaves that space blank.
          const kind =
            flow.section.titlePage && flow.first && page === 0
              ? "first"
              : "default";
          const sheet = flow.sheet.cloneNode(false) as HTMLElement;
          sheet.style.cssText +=
            `;position:absolute;top:0;left:${(page - from) * flow.width}px;` +
            `height:${flow.height}px;min-height:0;background:none`;
          const onPaper: Picture[] = [];
          const add = async (name: string) => {
            const end = ends.get(flow.section.parts[name + kind] + setup);
            if (!end) return;
            const from = end.parentElement!.getBoundingClientRect();
            onPaper.push(
              ...findPictures(end, from.left, from.top, Infinity, paper),
            );
            const copy = end.cloneNode(true) as Element;
            // The page draws a blank where each picture is. Do the same here so
            // a logo in a header does not move the words next to it.
            const blanked = Array.from(copy.querySelectorAll('[src^="data:"]'));
            blanked.forEach((node) => node.setAttribute("src", NO_PICTURE));
            sheet.appendChild(copy);
            // Wait for the blank image to decode so the copy is measured with the
            // logo already shrunk and not at its old size.
            await Promise.all(
              blanked.map((node) =>
                node instanceof doc.defaultView!.HTMLImageElement
                  ? node.decode().catch(() => {})
                  : null,
              ),
            );
            return copy;
          };
          const header = await add("h");
          sheet.appendChild(doc.createElement("div")).style.flex = "1";
          const footer = await add("f");
          onPage.push([
            onPaper,
            pictures.filter((picture) => picture.page === page),
          ]);
          const numbers = (text: string) =>
            text
              .replaceAll(
                PAGE,
                formatNumber(flow.number + page, flow.section.format),
              )
              .replaceAll(TOTAL, String(pageCount));
          papers += numbers(pageText(sheet));
          // A page number can be wider than its stand in and move the words
          // beside it. So measure the words in this copy with the number in.
          const marks = doc.createTreeWalker(sheet, NodeFilter.SHOW_TEXT);
          for (let mark = marks.nextNode(); mark; mark = marks.nextNode()) {
            (mark as Text).data = numbers((mark as Text).data);
          }
          probe.appendChild(sheet);
          const box = sheet.getBoundingClientRect();
          // Keep a header or footer word only when its box still touches the
          // page. A word fully off the side or below the page is not drawn so it
          // must not be searchable. A section with no page width set draws
          // narrower than the page so the right edge uses the drawn width.
          const onSheet = (word: PageWord) =>
            word[1] < Math.min(box.width, flow.width) * scale &&
            word[1] + word[3] > 0 &&
            word[2] < flow.height * scale &&
            word[2] + word[4] > 0;
          const written = (part?: Element) =>
            part
              ? (
                  findWords(part, box.left, box.top, Infinity, scale, 1)[0] ??
                  []
                ).filter(onSheet)
              : [];
          // Keep the words in reading order so a phrase cannot run from the
          // footer into the first line of the page.
          wordsOnPage.push([
            ...written(header),
            ...(words[page] ?? []),
            ...written(footer),
          ]);
        }
        // A list number in a header counts up over the pages of a batch just as
        // it does in the picture. So the copies stay side by side while they
        // are measured and are cleared once the batch is done.
        probe.replaceChildren();
        const columns = flow.body.cloneNode(false) as HTMLElement;
        columns.style.left = `${text.x - from * big.width}px`;
        const layers = await Promise.all(
          [
            papers,
            `<div class="docx" style="height:0;overflow:hidden">${numbered}</div>` +
              serializer
                .serializeToString(columns)
                // Use a function so dollar signs in the document keep their meaning as text.
                .replace(/<\/div>$/, () => content + "</div>"),
          ].map(async (layer, index) => {
            const width = ((to - from) * flow.width) / zooms[index];
            const height = flow.height / zooms[index];
            const drawn = new Image();
            drawn.src =
              "data:image/svg+xml;charset=utf-8," +
              encodeURIComponent(
                `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
                  '<foreignObject width="100%" height="100%">' +
                  `<div xmlns="${XHTML}" class="docx-wrapper" style="position:relative;` +
                  `display:block;padding:0;background:none;overflow:hidden;` +
                  `width:${width}px;height:${height}px">${css}${layer}` +
                  "</div></foreignObject></svg>",
              );
            await drawn.decode();
            return drawn;
          }),
        ).catch(() => null);
        if (!layers) break drawing;
        for (let page = from; page < to; page += 1) {
          const shown = onPage[page - from];
          await Promise.all(
            shown
              .flat()
              .map((picture) => picture.image.decode().catch(() => {})),
          );
          const canvas = document.createElement("canvas");
          const small = document.createElement("canvas");
          canvas.width = pageWidth;
          canvas.height = Math.round(flow.height * scale);
          try {
            const context = canvas.getContext("2d");
            if (!context) break drawing;
            context.fillStyle = background;
            context.fillRect(0, 0, canvas.width, canvas.height);
            layers.forEach((layer, index) => {
              const zoom = zooms[index];
              paintPictures(context, shown[index], scale * zoom, true);
              context.drawImage(
                layer,
                ((page - from) * flow.width) / zoom,
                0,
                flow.width / zoom,
                flow.height / zoom,
                0,
                0,
                canvas.width,
                canvas.height,
              );
              paintPictures(context, shown[index], scale * zoom, false);
            });
            const picture = toJpeg(canvas);
            if (!picture) break drawing;
            images.push(picture);
            texts.push({
              width: canvas.width,
              height: canvas.height,
              words: wordsOnPage[page - from],
            });
            if (images.length === 1) {
              small.width = previewWidth;
              small.height = Math.round(
                flow.height * (previewWidth / flow.width),
              );
              small
                .getContext("2d")
                ?.drawImage(canvas, 0, 0, small.width, small.height);
              preview = toJpeg(small);
            }
          } finally {
            // Release both canvases after each page to save memory on iPads.
            canvas.width = small.width = 0;
          }
        }
      }
      numbered += Array.from(
        flow.body.querySelectorAll('p[class*="docx-num-"]'),
      )
        .map((p) => `<p class="${p.getAttribute("class")}"></p>`)
        .join("");
    }
    return { images, texts, preview, pageCount, incomplete };
  } finally {
    frame.remove();
  }
}
