export const TAB_ID_PROPERTIES = 'tabProperties(tabId)';
export const TAB_LIST_PROPERTIES = 'tabProperties(tabId,title,index,parentTabId)';

/**
 * Builds a tabs field mask that includes childTabs recursion (3 levels deep) so that
 * findTabById() can locate tabs nested at any depth.
 *
 * @param documentTabFields - the documentTab(...) subfields needed, e.g. 'documentTab(body(content(endIndex)))'
 */
export function buildTabsFieldMask(
  documentTabFields: string,
  properties: string = TAB_ID_PROPERTIES
): string {
  const child3 = `childTabs(${properties},${documentTabFields})`;
  const child2 = `childTabs(${properties},${documentTabFields},${child3})`;
  const child1 = `childTabs(${properties},${documentTabFields},${child2})`;
  return `tabs(${properties},${documentTabFields},${child1})`;
}

/**
 * Field mask for a read with includeTabsContent: true, of the given tab or else of the first one.
 * The legacy body fields would give the first tab alone, but Google refuses them together with the
 * tab list, which tells whether there are others (see firstTabNote). So of nested tabs only the
 * IDs are asked for; the other top-level tabs cannot be left out.
 */
export function buildTabReadFields(documentTabFields: string, tabId?: string): string {
  if (tabId) return buildTabsFieldMask(documentTabFields);
  const nested = `childTabs(${TAB_ID_PROPERTIES},childTabs(${TAB_ID_PROPERTIES},childTabs(${TAB_ID_PROPERTIES})))`;
  return `tabs(${TAB_ID_PROPERTIES},${documentTabFields},${nested})`;
}

export const BODY_RANGE = 'documentTab(body(content(startIndex,endIndex)))';
export const BODY_END = 'documentTab(body(content(endIndex)))';

export const TAB_BODY_RANGE_FIELDS = buildTabsFieldMask(BODY_RANGE);

const TAB_LIST_CHILD_FIELDS = `childTabs(${TAB_LIST_PROPERTIES},childTabs(${TAB_LIST_PROPERTIES},childTabs(${TAB_LIST_PROPERTIES})))`;

export const TAB_LIST_FIELDS = `title,tabs(${TAB_LIST_PROPERTIES},${TAB_LIST_CHILD_FIELDS})`;
export const TAB_LIST_WITH_CONTENT_FIELDS = `title,${buildTabsFieldMask(BODY_END, TAB_LIST_PROPERTIES)}`;

export const TAB_FIELD_MASKS = {
  TAB_BODY_RANGE_FIELDS,
  FIRST_TAB_FIELDS: buildTabReadFields(BODY_END),
  TAB_LIST_FIELDS,
  TAB_LIST_WITH_CONTENT_FIELDS,
} as const;

// ── Shared body-level field strings for document.get calls ──────────────────
// Used to build conditional field masks: body fields for legacy (no tabId),
// or buildTabsFieldMask(`documentTab(${...})`) when a tabId is provided.

/** Text of paragraphs and table cells, with the index range of every run. */
export const TEXT_INDEXED_BODY_FIELDS =
  'body(content(paragraph(elements(startIndex,endIndex,textRun(content))),table(tableRows(tableCells(content(paragraph(elements(startIndex,endIndex,textRun(content))),table))))))';

/** Text of paragraphs and table cells, without indices. */
export const TEXT_BODY_FIELDS =
  'body(content(paragraph(elements(textRun(content))),table(tableRows(tableCells(content(paragraph(elements(textRun(content))),table))))))';

/** Minimal table index fields — rows/cells start+endIndex only. */
export const TABLE_INDEX_BODY_FIELDS =
  'body(content(startIndex,endIndex,table(tableRows(tableCells(startIndex,endIndex)))))';

/** Table fields with basic cell text (no content indices). */
export const TABLE_CONTENT_BASIC_BODY_FIELDS =
  'body(content(startIndex,endIndex,table(tableRows(tableCells(startIndex,endIndex,content(paragraph(elements(textRun(content)))))))))';

/** Table fields with full content + element indices (needed for in-cell editing). */
export const TABLE_CONTENT_INDEXED_BODY_FIELDS =
  'body(content(startIndex,endIndex,table(tableRows(tableCells(startIndex,endIndex,content(startIndex,endIndex,paragraph(elements(startIndex,endIndex,textRun(content)))))))))';

/** Heading + table fields for section-by-heading lookups. */
export const HEADING_BODY_FIELDS =
  'body(content(startIndex,endIndex,paragraph(paragraphStyle(namedStyleType),elements(textRun(content))),table(tableRows(tableCells(startIndex,endIndex,content(paragraph(elements(textRun(content)))))))))';

/** Smart chip fields (date, person, richLink) in body + table cells. */
export const SMART_CHIP_BODY_FIELDS =
  'body(content(paragraph(elements(startIndex,endIndex,dateElement(dateId,dateElementProperties),richLink(richLinkId,richLinkProperties),person(personId,personProperties))),table(tableRows(tableCells(content(paragraph(elements(startIndex,endIndex,dateElement(dateId,dateElementProperties),richLink(richLinkId,richLinkProperties),person(personId,personProperties)))))))))';

/** Index ranges of the body's elements, and which of them are paragraphs. */
export const PARAGRAPH_RANGE_BODY_FIELDS =
  'body(content(startIndex,endIndex,paragraph(paragraphStyle(namedStyleType))))';

/**
 * Returns the correct fields string for a documents.get call.
 * When tabId is set, wraps bodyFields in a tabs field mask.
 * When tabId is absent, returns bodyFields directly (legacy body mode).
 */
export function buildDocumentGetFields(bodyFields: string, tabId?: string): string {
  return tabId ? buildTabsFieldMask(`documentTab(${bodyFields})`) : bodyFields;
}
