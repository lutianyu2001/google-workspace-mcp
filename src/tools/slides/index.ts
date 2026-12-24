import type { FastMCP } from 'fastmcp';
import { register as createPresentation } from './createPresentation.js';
import { register as readPresentation } from './readPresentation.js';
import { register as getSlideThumbnail } from './getSlideThumbnail.js';
import { register as addSlides } from './addSlides.js';
import { register as arrangeSlides } from './arrangeSlides.js';
import { register as editSlideText } from './editSlideText.js';
import { register as styleSlideText } from './styleSlideText.js';
import { register as addSlideElement } from './addSlideElement.js';
import { register as placeSlideElement } from './placeSlideElement.js';
import { register as deleteSlideObjects } from './deleteSlideObjects.js';
import { register as batchUpdatePresentation } from './batchUpdatePresentation.js';

/** Registers the Google Slides tools. The Slides API takes the `drive` scope. */
export function registerSlidesTools(server: FastMCP) {
  createPresentation(server);
  readPresentation(server);
  getSlideThumbnail(server);
  addSlides(server);
  arrangeSlides(server);
  editSlideText(server);
  styleSlideText(server);
  addSlideElement(server);
  placeSlideElement(server);
  deleteSlideObjects(server);
  batchUpdatePresentation(server);
}
