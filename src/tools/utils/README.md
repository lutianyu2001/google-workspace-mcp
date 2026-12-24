# Utils

Higher-level utility tools that orchestrate multiple API operations to support common workflows. These tools aren't coupled to a single API call but instead combine parsing, content manipulation, and batch updates.

| Tool                          | Description                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------- |
| `replaceDocumentWithMarkdown` | Replaces entire document content with Markdown-formatted content (headings, bold, italic, links, lists) |
| `replaceRangeWithMarkdown`    | Replaces a character range with Markdown-formatted content                                              |
| `appendMarkdown`              | Appends Markdown content to the end of a document with full formatting                                  |

What they write is reset to plain normal text before the Markdown's formatting is applied, since Google gives inserted text the style of its surroundings.
