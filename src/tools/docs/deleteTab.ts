import type { FastMCP } from 'fastmcp';
import { UserError } from 'fastmcp';
import { z } from 'zod';
import { getDocsClient } from '../../clients.js';
import { DocumentIdParameter } from '../../types.js';
import * as GDocsHelpers from '../../googleDocsApiHelpers.js';
import { TAB_LIST_FIELDS } from './tabFieldMasks.js';

export function register(server: FastMCP) {
  server.addTool({
    name: 'deleteTab',
    description: 'Deletes a tab of a Google Document with its content and all tabs nested in it.',
    parameters: DocumentIdParameter.extend({
      tabId: z.string().min(1).describe('The ID of the tab to delete, from listTabs.'),
    }),
    execute: async (args, { log }) => {
      const docs = await getDocsClient();
      log.info(`Deleting tab ${args.tabId} from doc ${args.documentId}`);

      try {
        const res = await docs.documents.get({
          documentId: args.documentId,
          includeTabsContent: true,
          fields: TAB_LIST_FIELDS,
        });
        const target = GDocsHelpers.findTabById(res.data, args.tabId);
        if (!target) throw new UserError(`Tab with ID "${args.tabId}" not found in document.`);
        const [deleted, ...nested] = GDocsHelpers.getAllTabs({ tabs: [target] }).map(
          (tab) => `"${tab.tabProperties?.title ?? ''}" (${tab.tabProperties?.tabId})`
        );

        await GDocsHelpers.executeBatchUpdate(docs, args.documentId, [
          { deleteTab: { tabId: args.tabId } },
        ]);

        return (
          `Successfully deleted tab ${deleted}` +
          (nested.length > 0 ? ` and the tabs nested in it: ${nested.join(', ')}.` : '.')
        );
      } catch (error: any) {
        log.error(`Error deleting tab from doc ${args.documentId}: ${error.message || error}`);
        if (error instanceof UserError) throw error;
        if (error.code === 404) throw new UserError(`Document not found (ID: ${args.documentId}).`);
        if (error.code === 403)
          throw new UserError(`Permission denied for document (ID: ${args.documentId}).`);
        throw new UserError(`Failed to delete tab: ${error.message || 'Unknown error'}`);
      }
    },
  });
}
