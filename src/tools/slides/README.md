# Slides

Tools for making, reading and changing Google Slides presentations. They need the Google Slides API enabled in the Google Cloud project, and no scope beyond `drive`.

| Tool                      | Description                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------- |
| `createPresentation`      | Creates a presentation with one empty title slide                                           |
| `readPresentation`        | Reads slides as short text with the IDs the other tools take, or as the API's own JSON      |
| `getSlideThumbnail`       | Returns a slide as an image                                                                 |
| `addSlides`               | Adds slides, fills their layouts' placeholders and writes speaker notes                     |
| `arrangeSlides`           | Moves or duplicates slides                                                                  |
| `editSlideText`           | Replaces text in shapes, table cells and speaker notes, by object or wherever a text occurs |
| `styleSlideText`          | Sets text style, paragraph style and bullets                                                |
| `addSlideElement`         | Adds a text box or shape, an image or a table                                               |
| `placeSlideElement`       | Moves or resizes an element                                                                 |
| `deleteSlideObjects`      | Deletes slides or elements                                                                  |
| `batchUpdatePresentation` | Passes requests to `presentations.batchUpdate` as they are                                  |

## What the tools share

- **Slides** are named by object ID or by number, from 1. `readPresentation` and `arrangeSlides` also take ranges (`3-5`).
- **Positions and sizes** are in points from the top left corner of the slide. Table rows and columns count from 0, as in the API.
- **Text targets** (`editSlideText`, `styleSlideText`) are an object, a table cell, a slide or, without an ID, the whole presentation. With `find` they are every occurrence of a text there. Speaker notes have an ID of their own.
- **Each call is one batch** that Google applies whole or not at all. Two exceptions take a second batch, and the answer says so if only that one fails: the notes of new slides, and putting a new image in its place.
- **Text indices** count UTF-16 code units, as JavaScript strings do.
