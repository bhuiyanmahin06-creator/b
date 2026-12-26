import JSZip from 'jszip';
import { convertText, detectTextEncoding } from './banglaEngine';
import { BANGLA_ANSI_FONTS } from './mappingTables';
import type { BatchConfig, FileExtension } from '../types';

export interface ProcessedDocResult {
  blob: Blob;
  outputName: string;
  report: {
    runsConverted: number;
    englishRunsPreserved: number;
    formulasPreserved: number;
    tablesPreserved: number;
    fontScaleRatio: number;
  };
}

const KNOWN_ENGLISH_FONTS = new Set([
  'arial',
  'times new roman',
  'calibri',
  'cambria',
  'segoe ui',
  'verdana',
  'tahoma',
  'helvetica',
  'georgia',
  'consolas',
  'courier new',
  'trebuchet ms',
  'aptos',
]);

function isBanglaAnsiFont(fontName: string | null | undefined): boolean {
  if (!fontName) return false;
  const lower = fontName.toLowerCase().trim();
  return BANGLA_ANSI_FONTS.some((f) => lower.includes(f));
}

function isExplicitEnglishFont(fontName: string | null | undefined): boolean {
  if (!fontName) return false;
  const lower = fontName.toLowerCase().trim();
  return KNOWN_ENGLISH_FONTS.has(lower);
}

function getElementLocalName(el: Element): string {
  return el.localName || el.nodeName.split(':').pop() || '';
}

function findDirectChildByLocalName(
  parent: Element,
  localName: string
): Element | null {
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (getElementLocalName(child) === localName) {
      return child;
    }
  }
  return null;
}

function findAllByLocalName(root: Document | Element, localName: string): Element[] {
  const result: Element[] = [];
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    if (getElementLocalName(all[i]) === localName) {
      result.push(all[i]);
    }
  }
  return result;
}

function getAttrAnyNs(el: Element, attrLocalName: string): string | null {
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i];
    const name = attr.localName || attr.name.split(':').pop();
    if (name === attrLocalName) {
      return attr.value;
    }
  }
  return null;
}

function setAttrKeepNs(
  el: Element,
  preferredAttrName: string,
  attrLocalName: string,
  value: string
): void {
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i];
    const name = attr.localName || attr.name.split(':').pop();
    if (name === attrLocalName) {
      attr.value = value;
      return;
    }
  }
  el.setAttribute(preferredAttrName, value);
}

function shouldConvertRun(
  fontName: string | null,
  text: string,
  direction: BatchConfig['direction']
): boolean {
  if (!text || !text.trim()) return false;

  if (direction === 'bijoy-to-unicode') {
    if (isBanglaAnsiFont(fontName)) return true;
    if (isExplicitEnglishFont(fontName)) return false;
    // If no explicit font on the run, check if text looks like Bijoy
    const detected = detectTextEncoding(text);
    return detected === 'bijoy' || detected === 'mixed';
  }

  // Unicode -> Bijoy
  if (isExplicitEnglishFont(fontName) && !/[\u0980-\u09FF]/.test(text)) {
    return false;
  }
  return /[\u0980-\u09FF]/.test(text);
}

function processDocxXml(
  xmlStr: string,
  config: BatchConfig,
  scaleRatio: number
): {
  xml: string;
  runsConverted: number;
  englishRunsPreserved: number;
  tablesPreserved: number;
} {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlStr, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    return {
      xml: xmlStr,
      runsConverted: 0,
      englishRunsPreserved: 0,
      tablesPreserved: 0,
    };
  }

  const tablesPreserved = findAllByLocalName(doc, 'tbl').length;
  const runs = findAllByLocalName(doc, 'r');

  let runsConverted = 0;
  let englishRunsPreserved = 0;

  for (const run of runs) {
    const rPr = findDirectChildByLocalName(run, 'rPr');
    const rFonts = rPr ? findDirectChildByLocalName(rPr, 'rFonts') : null;

    const fontName =
      (rFonts &&
        (getAttrAnyNs(rFonts, 'ascii') ||
          getAttrAnyNs(rFonts, 'hAnsi') ||
          getAttrAnyNs(rFonts, 'cs'))) ||
      null;

    // Collect <w:t> children
    const textNodes: Element[] = [];
    for (let i = 0; i < run.children.length; i++) {
      if (getElementLocalName(run.children[i]) === 't') {
        textNodes.push(run.children[i]);
      }
    }
    if (textNodes.length === 0) continue;

    const combinedText = textNodes.map((t) => t.textContent ?? '').join('');
    if (!shouldConvertRun(fontName, combinedText, config.direction)) {
      if (combinedText.trim()) {
        englishRunsPreserved++;
      }
      continue;
    }

    // Convert text inside each <w:t>
    for (const tNode of textNodes) {
      const original = tNode.textContent ?? '';
      if (!original) continue;
      const converted = convertText(original, config.direction, {
        keepEnglishIntact: config.keepEnglishIntact,
        autoCleaner: config.autoCleaner,
        convertDigits: config.convertDigits,
      });
      tNode.textContent = converted.output;
      if (/^\s|\s$/.test(converted.output)) {
        tNode.setAttribute('xml:space', 'preserve');
      }
    }

    // Update font family and proportionally scale <w:sz> / <w:szCs>
    if (rPr) {
      if (rFonts) {
        setAttrKeepNs(rFonts, 'w:ascii', 'ascii', config.targetFont);
        setAttrKeepNs(rFonts, 'w:hAnsi', 'hAnsi', config.targetFont);
        setAttrKeepNs(rFonts, 'w:cs', 'cs', config.targetFont);
      }
      if (Math.abs(scaleRatio - 1) > 0.001) {
        for (const szTag of ['sz', 'szCs']) {
          const szEl = findDirectChildByLocalName(rPr, szTag);
          if (szEl) {
            const valStr = getAttrAnyNs(szEl, 'val');
            const valNum = valStr ? Number(valStr) : NaN;
            if (!Number.isNaN(valNum) && valNum > 0) {
              const scaled = Math.max(8, Math.round(valNum * scaleRatio));
              setAttrKeepNs(szEl, 'w:val', 'val', String(scaled));
            }
          }
        }
      }
    }

    runsConverted++;
  }

  const serializer = new XMLSerializer();
  return {
    xml: serializer.serializeToString(doc),
    runsConverted,
    englishRunsPreserved,
    tablesPreserved,
  };
}

function processXlsxXmlParts(
  sharedStringsXml: string | null,
  stylesXml: string | null,
  sheetXmls: Map<string, string>,
  config: BatchConfig,
  scaleRatio: number
): {
  sharedStringsXml: string | null;
  stylesXml: string | null;
  sheetXmls: Map<string, string>;
  runsConverted: number;
  englishRunsPreserved: number;
  formulasPreserved: number;
} {
  const parser = new DOMParser();
  const serializer = new XMLSerializer();
  let runsConverted = 0;
  let englishRunsPreserved = 0;
  let formulasPreserved = 0;

  // 1. Convert sharedStrings.xml (formulas are NEVER in sharedStrings.xml)
  let updatedSharedStrings: string | null = sharedStringsXml;
  if (sharedStringsXml) {
    const doc = parser.parseFromString(sharedStringsXml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length === 0) {
      const sis = findAllByLocalName(doc, 'si');
      for (const si of sis) {
        const tNodes = findAllByLocalName(si, 't');
        for (const tNode of tNodes) {
          const txt = tNode.textContent ?? '';
          if (!txt.trim()) continue;
          const detected = detectTextEncoding(txt);
          const shouldConvert =
            config.direction === 'bijoy-to-unicode'
              ? detected === 'bijoy' || detected === 'mixed'
              : /[\u0980-\u09FF]/.test(txt);

          if (shouldConvert) {
            const res = convertText(txt, config.direction, {
              keepEnglishIntact: config.keepEnglishIntact,
              autoCleaner: config.autoCleaner,
              convertDigits: config.convertDigits,
            });
            tNode.textContent = res.output;
            runsConverted++;
          } else {
            englishRunsPreserved++;
          }
        }
      }
      updatedSharedStrings = serializer.serializeToString(doc);
    }
  }

  // 2. Inspect worksheets: count <f> formula tags (NEVER touch them!), convert inlineStr cells only
  const updatedSheets = new Map<string, string>();
  for (const [path, xml] of sheetXmls.entries()) {
    const doc = parser.parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) {
      updatedSheets.set(path, xml);
      continue;
    }

    // Count <f> formulas to verify 100% preservation
    formulasPreserved += findAllByLocalName(doc, 'f').length;

    const cells = findAllByLocalName(doc, 'c');
    let sheetModified = false;
    for (const cell of cells) {
      if (cell.getAttribute('t') === 'inlineStr') {
        const isEl = findDirectChildByLocalName(cell, 'is');
        if (!isEl) continue;
        const tNodes = findAllByLocalName(isEl, 't');
        for (const tNode of tNodes) {
          const txt = tNode.textContent ?? '';
          if (!txt.trim()) continue;
          const detected = detectTextEncoding(txt);
          const shouldConvert =
            config.direction === 'bijoy-to-unicode'
              ? detected === 'bijoy' || detected === 'mixed'
              : /[\u0980-\u09FF]/.test(txt);
          if (shouldConvert) {
            const res = convertText(txt, config.direction, {
              keepEnglishIntact: config.keepEnglishIntact,
              autoCleaner: config.autoCleaner,
              convertDigits: config.convertDigits,
            });
            tNode.textContent = res.output;
            runsConverted++;
            sheetModified = true;
          } else {
            englishRunsPreserved++;
          }
        }
      }
    }

    updatedSheets.set(
      path,
      sheetModified ? serializer.serializeToString(doc) : xml
    );
  }

  // 3. Update Bangla ANSI fonts in styles.xml & scale font sizes
  let updatedStyles: string | null = stylesXml;
  if (stylesXml) {
    const doc = parser.parseFromString(stylesXml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length === 0) {
      const fonts = findAllByLocalName(doc, 'font');
      for (const fontEl of fonts) {
        const nameEl = findDirectChildByLocalName(fontEl, 'name');
        const fontVal = nameEl?.getAttribute('val') ?? null;
        const isTarget =
          config.direction === 'bijoy-to-unicode'
            ? isBanglaAnsiFont(fontVal)
            : !isExplicitEnglishFont(fontVal);

        if (isTarget && nameEl) {
          nameEl.setAttribute('val', config.targetFont);
          const szEl = findDirectChildByLocalName(fontEl, 'sz');
          if (szEl && Math.abs(scaleRatio - 1) > 0.001) {
            const valNum = Number(szEl.getAttribute('val'));
            if (!Number.isNaN(valNum) && valNum > 0) {
              szEl.setAttribute(
                'val',
                String(Math.max(6, Math.round(valNum * scaleRatio)))
              );
            }
          }
        }
      }
      updatedStyles = serializer.serializeToString(doc);
    }
  }

  return {
    sharedStringsXml: updatedSharedStrings,
    stylesXml: updatedStyles,
    sheetXmls: updatedSheets,
    runsConverted,
    englishRunsPreserved,
    formulasPreserved,
  };
}

function processPptxXml(
  xmlStr: string,
  config: BatchConfig,
  scaleRatio: number
): {
  xml: string;
  runsConverted: number;
  englishRunsPreserved: number;
  tablesPreserved: number;
} {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlStr, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    return {
      xml: xmlStr,
      runsConverted: 0,
      englishRunsPreserved: 0,
      tablesPreserved: 0,
    };
  }

  const tablesPreserved = findAllByLocalName(doc, 'tbl').length;
  const runs = findAllByLocalName(doc, 'r');
  let runsConverted = 0;
  let englishRunsPreserved = 0;

  for (const run of runs) {
    const rPr = findDirectChildByLocalName(run, 'rPr');
    const latin = rPr ? findDirectChildByLocalName(rPr, 'latin') : null;
    const cs = rPr ? findDirectChildByLocalName(rPr, 'cs') : null;
    const fontName =
      latin?.getAttribute('typeface') || cs?.getAttribute('typeface') || null;

    const tNode = findDirectChildByLocalName(run, 't');
    if (!tNode) continue;
    const txt = tNode.textContent ?? '';

    if (!shouldConvertRun(fontName, txt, config.direction)) {
      if (txt.trim()) englishRunsPreserved++;
      continue;
    }

    const res = convertText(txt, config.direction, {
      keepEnglishIntact: config.keepEnglishIntact,
      autoCleaner: config.autoCleaner,
      convertDigits: config.convertDigits,
    });
    tNode.textContent = res.output;

    if (rPr) {
      if (latin) latin.setAttribute('typeface', config.targetFont);
      if (cs) cs.setAttribute('typeface', config.targetFont);
      const szAttr = rPr.getAttribute('sz');
      if (szAttr && Math.abs(scaleRatio - 1) > 0.001) {
        const szNum = Number(szAttr);
        if (!Number.isNaN(szNum) && szNum > 0) {
          rPr.setAttribute('sz', String(Math.round(szNum * scaleRatio)));
        }
      }
    }

    runsConverted++;
  }

  return {
    xml: new XMLSerializer().serializeToString(doc),
    runsConverted,
    englishRunsPreserved,
    tablesPreserved,
  };
}

export async function processOfficeDocument(
  file: File,
  ext: FileExtension,
  config: BatchConfig
): Promise<ProcessedDocResult> {
  const buffer = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buffer);
  const scaleRatio =
    config.sourceSizePt > 0 ? config.targetSizePt / config.sourceSizePt : 1;

  let runsConverted = 0;
  let englishRunsPreserved = 0;
  let formulasPreserved = 0;
  let tablesPreserved = 0;

  if (ext === 'docx') {
    const targetPaths = Object.keys(zip.files).filter((p) =>
      /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/i.test(p)
    );
    for (const path of targetPaths) {
      const xml = await zip.file(path)?.async('string');
      if (!xml) continue;
      const res = processDocxXml(xml, config, scaleRatio);
      zip.file(path, res.xml);
      runsConverted += res.runsConverted;
      englishRunsPreserved += res.englishRunsPreserved;
      tablesPreserved += res.tablesPreserved;
    }
  } else if (ext === 'xlsx') {
    const sharedStringsPath = 'xl/sharedStrings.xml';
    const stylesPath = 'xl/styles.xml';
    const sharedStringsXml =
      (await zip.file(sharedStringsPath)?.async('string')) ?? null;
    const stylesXml = (await zip.file(stylesPath)?.async('string')) ?? null;

    const sheetPaths = Object.keys(zip.files).filter((p) =>
      /^xl\/worksheets\/sheet\d+\.xml$/i.test(p)
    );
    const sheetXmls = new Map<string, string>();
    for (const sp of sheetPaths) {
      const content = await zip.file(sp)?.async('string');
      if (content) sheetXmls.set(sp, content);
    }

    const res = processXlsxXmlParts(
      sharedStringsXml,
      stylesXml,
      sheetXmls,
      config,
      scaleRatio
    );

    if (res.sharedStringsXml !== null) {
      zip.file(sharedStringsPath, res.sharedStringsXml);
    }
    if (res.stylesXml !== null) {
      zip.file(stylesPath, res.stylesXml);
    }
    for (const [sp, xml] of res.sheetXmls.entries()) {
      zip.file(sp, xml);
    }

    runsConverted = res.runsConverted;
    englishRunsPreserved = res.englishRunsPreserved;
    formulasPreserved = res.formulasPreserved;
  } else if (ext === 'pptx') {
    const slidePaths = Object.keys(zip.files).filter((p) =>
      /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/i.test(p)
    );
    for (const path of slidePaths) {
      const xml = await zip.file(path)?.async('string');
      if (!xml) continue;
      const res = processPptxXml(xml, config, scaleRatio);
      zip.file(path, res.xml);
      runsConverted += res.runsConverted;
      englishRunsPreserved += res.englishRunsPreserved;
      tablesPreserved += res.tablesPreserved;
    }
  }

  const outputBlob = await zip.generateAsync({ type: 'blob' });
  const baseName = file.name.replace(/\.(docx|xlsx|pptx)$/i, '');
  const suffix =
    config.direction === 'bijoy-to-unicode' ? '_Unicode' : '_Bijoy';

  return {
    blob: outputBlob,
    outputName: `${baseName}${suffix}.${ext}`,
    report: {
      runsConverted,
      englishRunsPreserved,
      formulasPreserved,
      tablesPreserved,
      fontScaleRatio: Number(scaleRatio.toFixed(3)),
    },
  };
}

// Programmatic sample .docx generator (with mixed SutonnyMJ + Arial + table) for instant testing
export async function createSampleDocxFile(): Promise<File> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r>
        <w:rPr><w:rFonts w:ascii="SutonnyMJ" w:hAnsi="SutonnyMJ" w:cs="SutonnyMJ"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr>
        <w:t>MYcÖRvZšÎx evsjv‡\`k miKvi</w:t>
      </w:r>
    </w:p>
    <w:p>
      <w:r>
        <w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr>
        <w:t>Ref: GOV/2026/BD-104 (English Arial text stays untouched)</w:t>
      </w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii="SutonnyMJ" w:hAnsi="SutonnyMJ"/><w:sz w:val="28"/></w:rPr><w:t>cÖwZôv‡bi bvg</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii="SutonnyMJ" w:hAnsi="SutonnyMJ"/><w:sz w:val="28"/></w:rPr><w:t>wk¶v gšÎYvjq</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`
  );
  const blob = await zip.generateAsync({ type: 'blob' });
  return new File([blob], 'Govt_Notice_Sample.docx', {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
}

// Programmatic sample .xlsx generator (with Bijoy sharedStrings + intact =SUM() formula)
export async function createSampleXlsxFile(): Promise<File> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
  );
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets>
</workbook>`
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  );
  zip.file(
    'xl/sharedStrings.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">
  <si><t>gv‡mi e¨q</t></si>
  <si><t>‡gvU cwigvY</t></si>
</sst>`
  );
  zip.file(
    'xl/styles.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="1"><font><sz val="14"/><name val="SutonnyMJ"/></font></fonts>
</styleSheet>`
  );
  zip.file(
    'xl/worksheets/sheet1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>1500</v></c></row>
    <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><f>SUM(B1:B1)</f><v>1500</v></c></row>
  </sheetData>
</worksheet>`
  );
  const blob = await zip.generateAsync({ type: 'blob' });
  return new File([blob], 'Budget_Formula_Sample.xlsx', {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}
