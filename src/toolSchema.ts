// src/toolSchema.ts
//
// The input schemas tools/list answers with, in the form the strictest hosts take.
//
// A host for Gemini copies each inputSchema into a function declaration's
// `parameters`, whose Schema object knows fewer keywords than JSON Schema does
// (https://generativelanguage.googleapis.com/$discovery/rest?version=v1). One
// keyword it does not know fails the whole request, before any tool is called.
//
// Only what is listed is rewritten: a call is still checked against the tool's
// own zod schema.

type JsonSchema = Record<string, any>;

/** An anyOf without siblings, which Vertex AI requires: they move into the first branch. */
function anyOf([first, ...others]: JsonSchema[], siblings: JsonSchema): JsonSchema {
  const description = [siblings.description, first.description].filter(Boolean).join(' ');
  return { anyOf: [{ ...first, ...siblings, ...(description && { description }) }, ...others] };
}

/** Rewrites the keywords Gemini's Schema object lacks into ones it has, or drops them. */
export function toPortableSchema(node: JsonSchema, root: JsonSchema = node): JsonSchema {
  if (node.$ref) {
    const { $ref, ...siblings } = node;
    const target = $ref
      .split('/')
      .slice(1)
      .reduce((parent: JsonSchema, key: string) => parent[key], root);
    return toPortableSchema({ ...target, ...siblings }, root);
  }

  // Dropped: a call is checked for unknown arguments anyway, and a map's value type
  // has no other form, so the description of such a parameter has to give it.
  const { $schema, additionalProperties, ...schema } = node;

  if (typeof schema.exclusiveMinimum === 'number') {
    // For a fraction the bound itself is listed too, though a call with it is refused.
    schema.minimum = schema.exclusiveMinimum + (schema.type === 'integer' ? 1 : 0);
    delete schema.exclusiveMinimum;
  }
  if (schema.properties) {
    schema.properties = Object.fromEntries(
      Object.entries<JsonSchema>(schema.properties).map(([name, property]) => [
        name,
        toPortableSchema(property, root),
      ])
    );
  }
  if (schema.items) schema.items = toPortableSchema(schema.items, root);

  if (Array.isArray(schema.type)) {
    const { type, ...siblings } = schema;
    return anyOf(
      type.map((name: string) => ({ type: name })),
      siblings
    );
  }
  if (schema.anyOf) {
    const { anyOf: branches, ...siblings } = schema;
    return anyOf(
      branches.map((branch: JsonSchema) => toPortableSchema(branch, root)),
      siblings
    );
  }
  return schema;
}
