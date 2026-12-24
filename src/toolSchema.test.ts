import { FastMCP } from 'fastmcp';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildCachedToolsListPayload, collectToolsWhileRegistering } from './cachedToolsList.js';
import { wrapServerForLocalAuth } from './localAuth.js';
import { registerAllTools } from './tools/index.js';

type ToolConfig = Parameters<FastMCP['addTool']>[0];

// The fields of the Gemini API's Schema object, revision 20261223 of
// https://generativelanguage.googleapis.com/$discovery/rest?version=v1
const GEMINI_FIELDS = new Set(
  (
    'type format title description nullable enum default example items minItems maxItems ' +
    'properties required minProperties maxProperties propertyOrdering minimum maximum ' +
    'minLength maxLength pattern anyOf'
  ).split(' ')
);
const GEMINI_TYPES = ['string', 'number', 'integer', 'boolean', 'array', 'object', 'null'];

/** Lists what Gemini refuses in a schema, each as "<path>: <what>". */
function refused(schema: any, path: string): string[] {
  const found = Object.keys(schema)
    .filter((key) => !GEMINI_FIELDS.has(key))
    .map((key) => `${path}: ${key}`);

  if (schema.anyOf) {
    if (Object.keys(schema).length > 1) found.push(`${path}: anyOf beside other keywords`);
    schema.anyOf.forEach((branch: any, i: number) => {
      found.push(...refused(branch, `${path}|${i}`));
    });
  } else if (!GEMINI_TYPES.includes(schema.type)) {
    found.push(`${path}: type ${JSON.stringify(schema.type)}`);
  }
  if (schema.enum?.some((value: unknown) => typeof value !== 'string')) {
    found.push(`${path}: enum of other values than strings`);
  }
  if (schema.type === 'array' && !schema.items) found.push(`${path}: array without items`);
  if (schema.items) found.push(...refused(schema.items, `${path}[]`));
  for (const [name, property] of Object.entries(schema.properties ?? {})) {
    found.push(...refused(property, `${path}.${name}`));
  }
  return found;
}

async function listed(parameters: z.ZodTypeAny): Promise<any> {
  const tool = { name: 't', parameters, execute: async () => '' };
  return (await buildCachedToolsListPayload([tool])).tools[0].inputSchema;
}

describe('listed tool schemas', () => {
  it('hold nothing Gemini refuses, for every tool', async () => {
    const tools: ToolConfig[] = [];
    const stdio = new FastMCP({ name: 'test', version: '1.0.0' });
    collectToolsWhileRegistering(stdio, tools);
    wrapServerForLocalAuth(stdio, () => {});
    registerAllTools(stdio);
    const list = await buildCachedToolsListPayload(tools);

    expect(list.tools.map((tool) => tool.name)).toContain('completeAuthorization');
    expect(list.tools.flatMap((tool) => refused(tool.inputSchema, tool.name))).toEqual([]);
  });
});

describe('toPortableSchema', () => {
  it('writes a repeated schema out, with its own description', async () => {
    const side = z.object({ style: z.string() });
    const schema = await listed(
      z.object({ top: side.describe('Top.'), left: side.describe('Left.') })
    );

    expect(schema.properties.left).toEqual({ ...schema.properties.top, description: 'Left.' });
  });

  it('lists the types of a cell and the description of a union as anyOf alone', async () => {
    const schema = await listed(
      z.object({
        cell: z.union([z.string(), z.number(), z.boolean(), z.null()]),
        to: z.union([z.string(), z.array(z.string())]).describe('Recipients.'),
      })
    );

    expect(schema.properties.cell).toEqual({
      anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, { type: 'null' }],
    });
    expect(schema.properties.to).toEqual({
      anyOf: [
        { type: 'string', description: 'Recipients.' },
        { type: 'array', items: { type: 'string' } },
      ],
    });
  });

  it('lists a positive number with a lowest value', async () => {
    const schema = await listed(
      z.object({ count: z.number().int().positive(), width: z.number().positive() })
    );

    expect(schema.properties.count).toEqual({ type: 'integer', minimum: 1 });
    expect(schema.properties.width).toEqual({ type: 'number', minimum: 0 });
  });
});
