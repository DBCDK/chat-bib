// Draws a Word file as paper pages. Each page can then go to the model as a
// picture the way a PDF page does.
//
// docx-preview draws the document as web content inside a hidden iframe. It
// does not make pages. It also gets a number of things wrong that show on a
// page. This file puts those right and cuts the content into pages.
// 1. prepare changes the file before it is read. That covers field values
//    and sections and picture sizes. It also leaves marks for what
//    docx-preview would lose.
// 2. fixParsed changes what docx-preview read. That covers style inheritance
//    and tab stops and list indents and table widths. It also leaves marks
//    for the tops of pages.
// 3. fixStyles and fixSpacing and fixNotes and fixPictures and layoutTabs
//    change what it drew. That covers line heights and the space between
//    paragraphs and footnotes and floating pictures and tabs.
// 4. paginate cuts the content where Word started its pages the last time
//    the file was saved. The browser breaks the rest into pages.
// 5. docxToPageImages draws every page into a canvas.
//
// A browser and Word never measure text quite the same. So a page can differ
// a little from Word. Charts and drawn shapes are not drawn at all.

const XHTML = "http://www.w3.org/1999/xhtml";
const PX_PER_PT = 96 / 72;

// These stand in for the page number and the page total in a header or footer
// until the pages are counted. No document uses these characters.
const PAGE = "\uE000";
const TOTAL = "\uE001";
// Marks that are put into the document before it is drawn and are found
// again in what was drawn. There is one for the end of a section and one for
// a tab and one for the tab stops of a paragraph. There is one for where a
// floating picture is placed and one for the first words of a page and one
// for the number of a footnote.
// docx-preview draws a bookmark as an empty element with the name of the
// bookmark as its id. So each mark is made as a bookmark.
const SECTION_END = "docx-section-end-";
const TAB = "docx-tab";
const TAB_STOPS = "docx-tab-stops-";
const FLOATS = "docx-floats-";
const PAGE_TOP = "docx-page-top-";
const NOTE = "docx-note";
// Two style values that fixStyles writes down next to what they are worked
// out from. One is how far the first line of a paragraph hangs out to the
// left. The other is how tall one line of the font is as a multiple of its
// size.
const HANG = "--docx-hang";
const LINE = "--docx-line";
// A class on a picture that says which part of it is shown and how far it is
// turned. Word saves both with the picture.
const SHOWN = "docx-shown-";
// How many pages are drawn from one picture of a section.
const BATCH = 6;
// A picture of one dot that shows nothing. See pageText.
const NO_PICTURE =
  "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

// What the iframe holds before a document is drawn into it. The iframe is
// sandboxed without scripts. So nothing in a Word file can run code. This
// policy also stops the file from loading anything from another site.
const FRAME_HTML =
  '<!doctype html><html><head><meta charset="utf-8">' +
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
  "img-src data:; font-src data:; style-src 'unsafe-inline'\">" +
  "</head><body></body></html>";

// Added after the styles of the document. Word uses 10pt when a file names no
// size and does not split words on its own. It measures letters at their
// exact width. It does not move pairs of letters together or join them. A
// browser has to be told to do the same or lines break at other words.
// A paragraph with no text is one line tall. The mark with no width at its
// end sees to that.
// A footer stands on its bottom edge and grows upwards.
// The heading rows of a table are repeated on every page.
// The number or bullet of a list item gets a box as wide as the first line
// hangs out. So the text after it starts where the other lines start.
// The rest of a paragraph that started on the page before is drawn as a
// paragraph of its own and must not get a list number again.
// Footnotes are a plain list under a short line as in Word. fixNotes writes
// their numbers.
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
  // the header and footer parts by kind like "hdefault" or "ffirst"
  parts: Record<string, string>;
  titlePage: boolean;
  format: string;
  start?: number;
};

// The parts of the file are changed as text. Reading them into a tree here
// as well would hold a big document in memory twice.

// Puts a mark in place of what a page number field shows.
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

// The bullets Word offers and the sign that looks the same in any font. The
// first is from the font Symbol and the others are from Wingdings.
const BULLETS: Record<string, string> = {
  "": "•",
  "": "▪",
  "": "➢",
  "": "✓",
  "": "❖",
};

// Changes one part of the file so docx-preview draws what Word shows.
function fixPart(xml: string): string {
  // docx-preview drops a simple field with the text it shows. So take the
  // text out of the field. A page number field gets a mark in place of the
  // number Word saved. That number is the same on every page.
  xml = xml.replace(
    /<w:fldSimple\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:fldSimple>)/g,
    (_, attributes, shown = "") =>
      fieldText(shown, /w:instr="([^"]*)"/.exec(attributes)?.[1] ?? ""),
  );
  // The other kind of field is a row of runs. What it shows is between the
  // runs marked "separate" and "end".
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
  // Word shows a picture at the size of its frame. docx-preview uses the size
  // saved with the picture itself and that can be another. So the frame size
  // is written there too. A turned picture and a group are left alone.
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
  // A picture that floats has a place measured from the page or the margin
  // or its paragraph. docx-preview drops most of that. So a mark before the
  // run of such a picture says it. See fixPictures and findPictures.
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
      // The value is written into the name of a mark. So only what a number
      // or a word is made of is kept.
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
      // Word shows the lines of a table of contents as plain text. That is
      // also so when they carry the blue underlined link style.
      .replace(
        /<w:hyperlink\b[^>]*w:anchor="_Toc[^>]*[^>/]>[\s\S]*?<\/w:hyperlink>/g,
        (link) => link.replace(/<w:rStyle\b[^>]*\/>/g, ""),
      )
      // docx-preview takes the East Asian font of a run as its font when no
      // other is named. That turns Latin headings into that font.
      .replace(/(<w:rFonts\b[^>]*?)\s+w:eastAsia="[^"]*"/g, "$1")
      // docx-preview only sees a heading row of a table when the value is
      // spelled out.
      .replace(/<w:tblHeader\/>/g, '<w:tblHeader w:val="1"/>')
      // The usual bullet of a list is a letter of the font Symbol or
      // Wingdings. A device without that font shows an empty box. So the
      // bullet is swapped for the same sign that every font has.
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

// Reads the sections of the document and makes them drawable. A section with
// no header or footer of its own uses the one before it. A new section
// starts a new page unless it says otherwise. docx-preview does neither.
function fixSections(source: string) {
  const xml = source
    // the old settings of a changed section. They hold a section themselves
    .replace(/<w:sectPrChange\b[\s\S]*?<\/w:sectPrChange>/g, "")
    .replace(/<w:sectPr\b([^>]*)\/>/g, "<w:sectPr$1></w:sectPr>");
  const sections: Section[] = [];
  const all = Array.from(
    xml.matchAll(/<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>/g),
  );
  // the link to each header and footer part as the file writes it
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
      // a page number that is far too high makes no sense so it is bounded
      start: start ? Math.min(Number(start), 100000) : undefined,
    });
    const open = own.indexOf(">") + 1;
    const at = match.index ?? 0;
    // Word applies A4 when a section names no page size. A file made by
    // another program can leave the size out. Without it the whole document
    // comes out as one very tall page so a default is put in.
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
    // The last paragraph of a section holds its settings. Mark it so the
    // drawn pages can be matched to their section. Break the page after it
    // when the next section starts on a new page.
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

// Returns a copy of the file that docx-preview draws in full. Also returns
// what was read from it on the way.
async function prepare(file: Blob) {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(file);
  let sections: Section[] = [];
  let incomplete = false;
  // Styles that say if the space between two paragraphs of the same style is
  // left out. It is left out between the items of a list. docx-preview does
  // not read that. So it is read here. See fixParsed and fixSpacing.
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
      // charts and SmartArt and embedded objects are not drawn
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

// what makes a line of text as tall as it is
const FONT = ["font-family", "font-size"];
// how far a paragraph and its first line are moved in
const INDENT = ["margin-inline-start", "text-indent"];

// The tab stops of a style or paragraph added to those of the style it
// builds on. A stop at the same place takes the place of the other.
const addTabs = (base: any[] = [], own: any[] = []) => [
  ...base.filter(
    (stop) => !own.some((other) => other.position === stop.position),
  ),
  ...own,
];

// Puts right what docx-preview read from the file before it draws it.
// "contextual" says which styles leave out the space between two paragraphs
// of the same style. Returns the ids of all styles that do.
function fixParsed(parsed: any, contextual: Map<string, boolean>): string[] {
  // A style in Word takes what it does not set itself from the style it is
  // based on. docx-preview merges the two the wrong way round. Then the base
  // style wins and every heading starts a new page because the top heading
  // does. Do the merge here and remove the link. Then docx-preview leaves it.
  const styles: any[] = parsed.stylesPart?.styles ?? [];
  const byId = new Map(styles.map((style) => [style.id, style]));
  const done = new Set();
  const inherit = (style: any) => {
    if (done.has(style)) return;
    done.add(style);
    // A list says how far its paragraphs are indented. A style that names a
    // list and has an indent of its own wins over the list in Word. This
    // notes which of the two the style ends up with. See "each" below.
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
    // "Keep with next" is how a heading stays on the page of its text.
    if (style.paragraphProps?.keepNext)
      paragraph.values["break-after"] = "avoid";
    // docx-preview puts the font and the text size on the words only. The
    // line then keeps the height of the font and size around it. Word makes
    // a line as tall as the words on it.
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
    // The part of a picture that is shown and how far it is turned go into a
    // class. The picture is painted from that. See paintPictures.
    if (element.type === "image") {
      const [left, top, right, bottom] = element.srcRect ?? [0, 0, 0, 0];
      element.className =
        SHOWN + [left, top, right, bottom, element.rotation ?? 0].join("_");
    }
    // docx-preview places tabs wrongly in an indented paragraph and loses the
    // tab stops of a style. So each tab is swapped for a mark and layoutTabs
    // places it later. The number of a footnote gets a mark before it. That
    // lets fixNotes tell it from the number of an endnote.
    element.children = element.children?.flatMap(
      (child: any, index: number) => {
        if (child.type === "footnoteReference") {
          return [{ type: "bookmarkStart", name: NOTE }, child];
        }
        // Word saved a mark where each of its pages started. A mark of ours
        // after it lets paginate start a page there too. The loop below may
        // have put one there already.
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
    // The text size of a tab does not make its line taller in Word. So a run
    // that holds nothing but tabs gets no size at all.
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
    // Word repeats the heading rows of a table on every page. See splitTable.
    if (element.type === "row" && element.isHeader) {
      element.className = `${element.className ?? ""} docx-head`;
    }
    // Word saves the width it gave each column of a table. Left to itself
    // the browser works out widths of its own from the text in the cells.
    // The lines then break at other places than in Word and the table gets
    // another height. So the saved widths are made to hold.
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
    // the same two things as for a style above
    const style = (element.cssStyle ??= {});
    if (element.keepNext) style["break-after"] = "avoid";
    // docx-preview only starts a new page for this when a style asks for it
    if (element.pageBreakBefore) style["break-before"] = "column";
    // See "inherit" above. docx-preview lets the list win. The indent of the
    // style goes on the paragraph itself. The list cannot change it there.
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
    // an empty paragraph is as tall as the text size of its end mark
    if (!shows(element) && element.runProps?.fontSize) {
      style["font-size"] = element.runProps.fontSize;
    }
    // a second mark that lists the tab stops of the paragraph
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

  // Marks for the top of a page. They are bookmarks with a name that starts
  // with PAGE_TOP and ends with what paginate has to do there:
  // ""       Word started a page here the last time it saved the file.
  // "start"  The same and the paragraph has no space above it. Word leaves
  //          that space out at the top of a page. It keeps it when the page
  //          starts a section or the paragraph asks for a new page itself.
  // "break"  A paragraph after a page break. No space above it either.
  // "rest"   What follows a page break in the same paragraph. docx-preview
  //          draws it as a new paragraph but it is the rest of the first.
  const shows = (element: any): boolean =>
    element.type === "text"
      ? !!element.text?.trim()
      : element.type === "image" || !!element.children?.some(shows);
  // Finds the first break of a kind in the runs of a paragraph.
  const find = (runs: any[], wanted: (child: any) => boolean) => {
    const index = runs.findIndex((run) => run.children?.some(wanted));
    if (index < 0) return undefined;
    const children: any[] = runs[index].children;
    const at = children.findIndex(wanted);
    return {
      // true when the paragraph shows something before the break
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
  // what the paragraph before ended: a section or a page or neither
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
    // No mark when nothing follows the break. docx-preview would draw an
    // empty paragraph for it.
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

// Gives every tab its width the way Word does. A tab runs to the next tab
// stop of its paragraph. Past the last one it runs to the next default stop.
// Tab stops are measured from the left edge of the text area. Text after a
// right or centre stop is lined up at the stop. That text may run past the
// right indent of the paragraph. That is how a page number in a table of
// contents sits to the right of the titles. A stop past the text area ends
// at its edge.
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
  // A tab moves everything after it. So place the first tab of every
  // paragraph and then the second and so on. Each round measures everything
  // first and changes the page after. Then the browser lays it out once.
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
      // A hanging indent works as a tab stop at the indent.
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
      // the text from this tab to the next one. It is lined up at a right
      // or centre stop
      const after = doc.createRange();
      after.setStartAfter(tab);
      if (tabs[index + 1]) after.setEndBefore(tabs[index + 1]);
      else after.setEndAfter(paragraph.lastChild!);
      const aligned = stop.style !== "left" && stop.style !== "num";
      // The way to the stop. Text centred on a stop ends half its width
      // past it.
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
      // how far the line runs past the right edge of the paragraph
      const hang = Math.max(0, end - (box.right - areaLeft));
      changes.push(() => {
        if (!aligned) {
          tab.style.cssText =
            `display:inline-block;width:${Math.max(0, width)}px` + line;
          return;
        }
        // The tab and the text after it become one box that is as wide as
        // the way to the stop and has the text at its end. So the text ends
        // at the stop whatever its width is. A page number that is filled in
        // later needs that. The browser cannot split the box over two lines.
        // A margin below zero lets it run past the paragraph the way it does
        // in Word.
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

// Fonts to use when the font of the file is not on the device. Without one
// the browser draws the text in its own font and that one has serifs. The
// first fonts named are as wide as the font they stand in for. So lines break
// at the same words. A font that is not listed gets a plain font without
// serifs.
const SIMILAR_FONTS: [RegExp, string][] = [
  [/calibri|aptos/i, "Calibri, Carlito, sans-serif"],
  [/cambria/i, "Caladea, serif"],
  [/arial|helvetica/i, "Helvetica, Arimo, 'Liberation Sans', sans-serif"],
  [/times/i, "Times, Tinos, 'Liberation Serif', serif"],
  [/courier|consolas|mono/i, "'Courier New', Cousine, monospace"],
  [/georgia|garamond|palatino|antiqua|bookman|century/i, "serif"],
];

// Changes every style of the drawn document. That is the rules of its style
// sheets and the style on each element.
// A font gets a similar font to fall back on. See SIMILAR_FONTS.
// Word counts line spacing in lines of the font. A line of Arial is 1.15 times
// its size and a line of Calibri 1.22 times. CSS counts in font sizes. So the
// spacing docx-preview wrote is too tight. Single spacing becomes the line of
// the font itself. Any other spacing is multiplied by the line of the font.
// That value is written down wherever a font is set.
// Where the first line of a paragraph hangs out to the left this also writes
// down how far. The number of a list item needs that. See EXTRA_CSS.
function fixStyles(doc: Document, body: HTMLElement) {
  const lines = new Map<string, number>();
  // How tall one line of a font is. "" is the font of plain text.
  const lineOf = (font: string) => {
    if (!lines.has(font)) {
      const probe = doc.createElement("p");
      probe.textContent = "x";
      // big letters because the browser rounds the line of a small size
      probe.style.cssText =
        "font-size:100px;line-height:normal;margin:0;min-height:0";
      probe.style.fontFamily = font;
      (body.querySelector("article") ?? body).appendChild(probe);
      lines.set(font, probe.getBoundingClientRect().height / 100 || 1.15);
      probe.remove();
    }
    return lines.get(font)!;
  };
  const change = (style: CSSStyleDeclaration) => {
    const spacing = Number(style.lineHeight);
    if (spacing === 1) style.lineHeight = "normal";
    else if (spacing) {
      style.lineHeight = `calc(${spacing} * var(${LINE}, ${lineOf("")}))`;
    }
    if (style.fontFamily) {
      if (!/(^|[\s,])(sans-serif|serif|monospace)$/.test(style.fontFamily)) {
        const similar = SIMILAR_FONTS.find(([name]) =>
          name.test(style.fontFamily),
        );
        style.fontFamily += `, ${similar?.[1] ?? "sans-serif"}`;
      }
      style.setProperty(LINE, String(lineOf(style.fontFamily)));
    }
    const indent = style.textIndent;
    if (indent) {
      style.setProperty(HANG, indent.startsWith("-") ? indent.slice(1) : "0pt");
    }
  };
  for (const sheet of Array.from(doc.styleSheets)) {
    for (const rule of Array.from(sheet.cssRules) as CSSStyleRule[]) {
      // Only rules for elements. An embedded font has a rule of its own that
      // must stay as it is. And not the rule in EXTRA_CSS that reads the
      // value this writes.
      if (rule.selectorText && !rule.style.minWidth.includes(HANG)) {
        change(rule.style);
      }
      // In a table of Word the style of a paragraph wins over the style of
      // the table. So does the default paragraph style. docx-preview writes
      // selectors that let the table win. Longer ones turn it round.
      // And docx-preview gives the default style to every paragraph. Word
      // gives it to a paragraph with no style of its own. A style that
      // builds on it has its values already. See fixParsed.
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
    change(element.style);
  }
}

// Leaves out the space between two paragraphs of the same style. It does so
// for the styles that say so. "styles" holds their ids.
function fixSpacing(body: HTMLElement, styles: string[]) {
  for (const id of styles) {
    // the class docx-preview gives to a paragraph of this style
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

// docx-preview lists the footnotes of a page with numbers that start at 1 on
// every page. Word counts on through the document and writes the number small
// in front of the note.
function fixNotes(sheets: HTMLElement[]) {
  let number = 0;
  for (const sheet of sheets) {
    const marks = Array.from(sheet.querySelectorAll(`[id="${NOTE}"]`));
    const list = marks.length ? sheet.querySelector(":scope > ol") : null;
    list?.classList.add("docx-notes");
    marks.forEach((mark, index) => {
      number += 1;
      // the number in the text comes right after its mark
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

// What the mark before a floating picture says. First what its place across
// the page is measured from. Then if that is an offset or a way to line up.
// Then the value. Then the same three for its place down the page. Last "1"
// when it lies behind the text.
const floatMark = (image: Element) => {
  const mark = image.closest("p > *")?.previousElementSibling;
  return mark?.id.startsWith(FLOATS)
    ? mark.id.slice(FLOATS.length).split("_")
    : undefined;
};

// Word measures the place of a picture in a unit of its own
const emuPixels = (length: string) => (Number(length) / 12700) * PX_PER_PT || 0;

const isEmpty = (element: Element) =>
  !element.textContent?.trim() && !element.querySelector("img,svg,table,math");

// Puts pictures where Word has them. A picture that lies over or behind the
// text takes no room on the page. docx-preview gives it a box of no size but
// the picture in it still pushes text to the next page. So hide the picture.
// It is painted from the place of its box. See findPictures.
// And docx-preview lets text run beside every other picture that is anchored
// in the text. Word only does that when there is room. So beside a wide
// picture it has no text. Writers often put empty lines there. Those must
// stay beside the picture or they take the room twice. So the first paragraph
// with text after a wide picture starts below it.
function fixPictures(body: HTMLElement) {
  const view = body.ownerDocument.defaultView!;
  for (const picture of Array.from(body.querySelectorAll("img"))) {
    const box = picture.parentElement!;
    if (box.style.height === "0px") picture.style.display = "none";
    const area = box.closest("td,th,article,header,footer");
    if (!box.style.float || !area) continue;
    // docx-preview puts every picture that text runs beside at the left
    // edge. Word has it as far in and as far down as the file says. A
    // picture nearer the right edge is hung there. Then text can still run
    // beside it.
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
  // the page element docx-preview made. It can be many pages long
  sheet: HTMLElement;
  // its content laid out in columns that are each one page
  body: HTMLElement;
  pages: number;
  // 1 when the text is drawn at its own size and less when it is smaller
  zoom: number;
  width: number;
  height: number;
  section: Section;
  // true for the first pages of a section
  first: boolean;
  // the page number of its first page
  number: number;
};

function formatNumber(value: number, format: string): string {
  // A real page number is small. Anything else is drawn as a plain number so
  // a bad value in the file cannot make roman or letter build a huge string.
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

// True when a paragraph shows something before or after a mark in it.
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

// The rest of a paragraph that started on the page before is no new
// paragraph. It has no space above it and no first line indent and no list
// number. See EXTRA_CSS.
function drawAsRest(paragraph: HTMLElement) {
  paragraph.style.marginTop = "0";
  paragraph.style.textIndent = "0";
  paragraph.classList.add("docx-rest");
}

// Splits a paragraph in two at a mark in it and returns the second part.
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

// Splits a table in two before a row. The rows before it move to a new table
// in front of the first. The table itself keeps the row and what follows. It
// also gets a copy of the heading rows because Word repeats those on every
// page. A cell that was merged with the cells above it is hidden in what
// docx-preview drew. In the row such a cell is shown again. The hidden cells
// below it are merged into it.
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

// Splits what docx-preview drew into paper pages and returns them as flows.
// A flow is a stretch of text that is laid out on its own. Its columns are
// as wide and as tall as the text area of a page. So the browser breaks it
// the way it breaks text for print. It breaks between lines and keeps a
// heading on the page of its text. A new flow starts where Word started a
// page the last time it saved the file. So the pages here start where they
// do in Word.
// Also collects the headers and footers by the part they were drawn from and
// the page setup they were drawn for. Their place on the page depends on its
// margins.
function paginate(sheets: HTMLElement[], sections: Section[]) {
  const flows: Flow[] = [];
  const ends = new Map<string, HTMLElement>();
  const marked = `[id^="${PAGE_TOP}"]`;
  // What the marks at the start of a paragraph say. See fixParsed.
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
    // a sheet with nothing on it is a page break that Word did not show
    return { sheet, content, empty: content.every(isEmpty) };
  });
  let sectionIndex = 0;
  // the section of the last sheet and of the last sheet that had content
  let drawnFor: Section | undefined;
  let shownFor: Section | undefined;
  let number = 0;
  all.forEach(({ sheet, content, empty }, index) => {
    const doc = sheet.ownerDocument;
    const section = sections[sectionIndex] ?? sections[sections.length - 1];
    sectionIndex += sheet.querySelectorAll(`[id^="${SECTION_END}"]`).length;
    // docx-preview drew the first page header and footer on the first sheet
    // of a section with a title page. It drew the usual ones on every other.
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
    // Measure the text area while the sheet is still whole: from the end of
    // the header to the start of the footer.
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
    // Puts a flow into its columns and returns how many pages it takes.
    // With a zoom below 1 the page is laid out bigger than it is. It is
    // drawn that much smaller later.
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

    // Cut the sheet where Word started its pages. A mark can be at the start
    // of a paragraph or in the middle of one or in a row of a table.
    const notes = sheet.querySelector<HTMLElement>(":scope > .docx-notes");
    // the articles that are not cut off yet and the parts that are
    const rest = content.filter((child) => child !== notes);
    const parts: HTMLElement[][] = [];
    // how many pages each part is in Word. The last one is for the rest
    const wordPages = [1];
    // how often Word broke a cell or a row over two pages
    const broken = new Map<Element, number>();
    // A file can hold marks from an older layout that Word has not cleared
    // away. So a mark only counts when the text since the last page start
    // nearly fills a page here. That is measured before anything is moved.
    // It needs how far down each mark is and how tall each footnote is. A
    // footnote takes room on the page of its number.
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
      // Text in newspaper columns is not laid out down the page yet.
      const columns = Number(article.style.columnCount) > 1;
      if (!columns && placed[index] - pageTop + noteRoom < 0.7 * tall) return;
      let node: Element = mark;
      while (node.parentElement !== article) node = node.parentElement!;
      let row = mark.closest("tr");
      while (row?.parentElement?.closest("tr")) {
        row = row.parentElement.closest("tr");
      }
      // the first thing on the new page
      let next: Element | null = null;
      if (row?.parentElement === node) {
        let cell: Element = mark;
        while (cell.parentElement !== row) cell = cell.parentElement!;
        // A mark in the middle of a cell means Word broke the row over two
        // pages. The row stays whole here and its part is a page longer.
        // Word puts such a mark in every cell of the row. So the cell with
        // the most marks says how many pages the row is.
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
        // The row starts a page. When only heading rows come before it the
        // table does.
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
      // What comes before it is a part of its own. Only that is moved. So a
      // long document is not moved once for every page.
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
    // Word wrote a mark at the start of the next sheet when it knew where
    // the page before it ended. Then the last part here is one page too.
    const after = all.slice(index + 1).find((next) => !next.empty);
    const known = tops(after?.content[0].firstElementChild).some(
      (kind) => kind === "" || kind === "start",
    );

    // The text no longer holds the footer down. This keeps it at the bottom
    // of the page. Its pictures are measured there later.
    sheet.insertBefore(doc.createElement("div"), footer).style.flex = "1";
    parts.forEach((articles, order) => {
      // Empty paragraphs at the end of a page show nothing. Writers use them
      // to push text to the next page. Here they could push themselves onto
      // a page of their own.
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
      // the footnotes that are named in this part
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
      // More pages here than in Word means the text came out a little
      // longer than there. Small differences in how a browser and Word
      // measure text do that. So draw it a little smaller as long as that
      // makes it fit. Word does not save a mark for every page. So a part
      // can be more pages there than the marks say. Then a size that is
      // only a little smaller and saves a page is used. A last page with a
      // few lines on it is most often text that came out too long.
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
      // Word has footnotes at the bottom of the page. Here they come after
      // the text. So when they are all on one page they are moved down to
      // its end.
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
  // the middle of the picture on its page and its size
  x: number;
  y: number;
  width: number;
  height: number;
  // true for a picture that lies behind the text
  behind: boolean;
};

// docx-preview writes sizes in points
const pixels = (length: string) => parseFloat(length) * PX_PER_PT || 0;

// the size of a page and the place of the text area on it
type Paper = { width: number; height: number; text: DOMRect };

// Finds the pictures in a drawn element and where each one is on its page.
// "left" and "top" are the corner of the first page and "pitch" is the way
// from one page to the next.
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
      // A header or footer is drawn once and not in a flow so its pitch is
      // Infinity. Then there is one page and no page to take away.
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
    // A hidden picture floats over the text. Its place is worked out here
    // from the mark that fixPart left before its run. It is on the page
    // where the paragraph it is anchored in starts.
    const width = pixels(image.style.width);
    const height = pixels(image.style.height);
    const paragraph = image.closest("p") ?? image;
    const line =
      paragraph.getClientRects()[0] ?? paragraph.getBoundingClientRect();
    const page = Math.max(0, Math.floor((line.left - left) / pitch));
    const [fromX, kindX, valueX, fromY, kindY, valueY, behind] =
      floatMark(image) ??
      "column_posOffset_0_paragraph_posOffset_0_0".split("_");
    // What a place can be measured in. Each is where it starts on the page
    // and how long it is. Anything else is the text area across the page and
    // the paragraph down the page. Word counts the space above a paragraph
    // as part of it. The browser drops that space at the top of a page.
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
    // One edge of the picture. It is moved by an offset from the start of
    // what it is measured in or lined up inside it.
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

// Paints pictures onto a page. The text of a page is drawn by the browser
// from an SVG and Safari leaves out the pictures inside an SVG. So they are
// painted here and each in its place. "behind" picks the ones that lie
// behind the text.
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

export type DocxPages = {
  // one picture for each page from the first page on
  images: string[];
  // a small picture of the first page
  preview: string;
  // how many pages the file has
  pageCount: number;
  // true when the file has something that cannot be drawn like a chart
  incomplete: boolean;
};

// Draws a Word file and returns its first pages as pictures of the given
// width. "toJpeg" turns a canvas into a JPEG and returns "" when it cannot.
// Drawing stops at the first page that cannot be drawn. So no page is left
// out in between.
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
  // It has to be laid out to be measured but nobody should see it.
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
      // Word saves where its pages started the last time. paginate uses
      // those marks itself because docx-preview only sees some of them.
      ignoreLastRenderedPageBreak: true,
      // fonts as data links because a font inside an SVG has to be one
      useBase64URL: true,
      // an embedded web page could run code
      renderAltChunks: false,
    };
    const parsed = await parseAsync(file, options);
    const tight = fixParsed(parsed, contextual);
    for (const node of await renderDocument(parsed, options)) {
      (node.nodeName === "STYLE" ? styles : body).appendChild(node);
    }
    styles.appendChild(doc.createElement("style")).textContent = EXTRA_CSS;
    // docx-preview sizes drawn shapes in the next frame. Wait for that frame
    // or a moment when the page is hidden and no frame comes.
    await new Promise((resolve) => {
      requestAnimationFrame(resolve);
      setTimeout(resolve, 200);
    });
    const sheets = Array.from(
      body.querySelectorAll<HTMLElement>("section.docx"),
    );
    fixStyles(doc, body);
    fixSpacing(body, tight);
    fixNotes(sheets);
    fixPictures(body);
    layoutTabs(body, parseFloat(parsed.settingsPart?.settings?.defaultTabStop));

    const { flows, ends } = paginate(sheets, sections);
    const pageCount = flows.reduce((sum, flow) => sum + flow.pages, 0);

    const serializer = new XMLSerializer();
    // The text of a page as it goes into an SVG. Its pictures are painted
    // apart. So each is swapped for one that shows nothing and loads at once.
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
    let preview = "";
    // A list number in Word counts on from the pages before. These empty
    // copies of the numbered paragraphs so far let each flow count on.
    let numbered = "";
    drawing: for (const flow of flows) {
      if (images.length >= maxPages) break;
      const content = Array.from(flow.body.childNodes).map(pageText).join("");
      const corner = flow.body.getBoundingClientRect();
      // The header and footer are drawn at their own size. The text is drawn
      // at the zoom of its flow. See paginate.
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
        // The pages of this batch side by side in two layers. One layer is
        // the papers with their headers and footers. The other is the text
        // in its columns. Word draws the text layer over the other. A picture
        // that lies behind the text still covers the header and footer.
        let papers = "";
        const onPage: Picture[][][] = [];
        for (let page = from; page < to; page += 1) {
          // A section with a title page has its own header and footer for
          // the first page. It has none there when it names none.
          const kind =
            flow.section.titlePage && flow.first && page === 0
              ? "first"
              : "default";
          const sheet = flow.sheet.cloneNode(false) as HTMLElement;
          sheet.style.cssText +=
            `;position:absolute;top:0;left:${(page - from) * flow.width}px;` +
            `height:${flow.height}px;min-height:0;background:none`;
          const onPaper: Picture[] = [];
          const add = (name: string) => {
            const end = ends.get(flow.section.parts[name + kind] + setup);
            if (!end) return;
            sheet.appendChild(end.cloneNode(true));
            const from = end.parentElement!.getBoundingClientRect();
            onPaper.push(
              ...findPictures(end, from.left, from.top, Infinity, paper),
            );
          };
          add("h");
          sheet.appendChild(doc.createElement("div")).style.flex = "1";
          add("f");
          onPage.push([
            onPaper,
            pictures.filter((picture) => picture.page === page),
          ]);
          papers += pageText(sheet)
            .replaceAll(
              PAGE,
              formatNumber(flow.number + page, flow.section.format),
            )
            .replaceAll(TOTAL, String(pageCount));
        }
        const columns = flow.body.cloneNode(false) as HTMLElement;
        columns.style.left = `${text.x - from * big.width}px`;
        const layers = await Promise.all(
          [
            papers,
            `<div class="docx" style="height:0;overflow:hidden">${numbered}</div>` +
              serializer
                .serializeToString(columns)
                // A function so a "$" in the text is not read as a replacement.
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
          const scale = pageWidth / flow.width;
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
            // Free the canvas memory also when drawing fails. iPads run out.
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
    return { images, preview, pageCount, incomplete };
  } finally {
    frame.remove();
  }
}
