import { expect, it } from 'vitest';
import { buildCachedToolsListPayload } from '../../cachedToolsList.js';
import { registerUtilsTools } from '../utils/index.js';
import { registerDocsTools } from './index.js';

it('the Docs tools send the model only to tools that exist', async () => {
  const registered: any[] = [];
  const server = { addTool: (tool: any) => registered.push(tool) } as any;
  registerDocsTools(server);
  registerUtilsTools(server);

  const { tools } = await buildCachedToolsListPayload(registered);
  const names = new Set(tools.map((tool) => tool.name));
  const mentioned = JSON.stringify(tools).match(/\b(?:read|list)[A-Z]\w+/g) ?? [];
  expect(mentioned.filter((name) => !names.has(name))).toEqual([]);
});
