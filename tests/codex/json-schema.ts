// A validator for the draft-07 subset Codex's generated hook schemas use: $ref into #/definitions, allOf, anyOf, oneOf, const, enum,
// type (one or a list), properties, required, additionalProperties, items and minimum. It returns every violation as a path-prefixed message.
type Schema = Record<string, any>;

const kindOf = (value: unknown): string => value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
const isType = (value: unknown, type: string) => type === "number" ? typeof value === "number" : kindOf(value) === type;

export function validate(schema: Schema, value: unknown): string[] {
  const errors: string[] = [];
  const resolve = (ref: string): Schema => {
    const target = ref.replace(/^#\//, "").split("/").reduce<any>((node, key) => node?.[key], schema);
    if (!target) throw new Error(`Unresolved schema reference ${ref}`);
    return target;
  };
  const visit = (node: Schema | boolean, data: unknown, at: string): string[] => {
    if (typeof node === "boolean") return node ? [] : [`${at}: not allowed`];
    const found: string[] = [];
    if (node.$ref) return visit(resolve(node.$ref), data, at);
    for (const part of node.allOf ?? []) found.push(...visit(part, data, at));
    if (node.anyOf && !node.anyOf.some((part: Schema) => visit(part, data, at).length === 0)) found.push(`${at}: matches none of anyOf`);
    if (node.oneOf && node.oneOf.filter((part: Schema) => visit(part, data, at).length === 0).length !== 1) found.push(`${at}: does not match exactly one of oneOf`);
    if ("const" in node && node.const !== data) found.push(`${at}: must be ${JSON.stringify(node.const)}`);
    if (node.enum && !node.enum.includes(data)) found.push(`${at}: must be one of ${JSON.stringify(node.enum)}`);
    if (node.type) {
      const types: string[] = Array.isArray(node.type) ? node.type : [node.type];
      if (!types.some(type => isType(data, type))) return [...found, `${at}: expected ${types.join("|")}, got ${kindOf(data)}`];
    }
    if (typeof data === "number" && typeof node.minimum === "number" && data < node.minimum) found.push(`${at}: below ${node.minimum}`);
    if (Array.isArray(data) && node.items) data.forEach((item, index) => found.push(...visit(node.items, item, `${at}[${index}]`)));
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const object = data as Record<string, unknown>, properties: Schema = node.properties ?? {};
      for (const key of node.required ?? []) if (!(key in object)) found.push(`${at}: missing ${key}`);
      for (const [key, item] of Object.entries(object)) {
        if (key in properties) found.push(...visit(properties[key], item, `${at}.${key}`));
        else if (node.additionalProperties === false) found.push(`${at}: unknown field ${key}`);
        else if (node.additionalProperties && typeof node.additionalProperties === "object") found.push(...visit(node.additionalProperties, item, `${at}.${key}`));
      }
    }
    return found;
  };
  errors.push(...visit(schema, value, "$"));
  return errors;
}
