export interface ValidationSchemaLike {
  required?: readonly string[];
  properties?: Record<string, unknown>;
  additionalProperties?: boolean;
  type?: string;
  items?: unknown;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
}

type UnknownRecord = Record<string, unknown>;

export function asRecord(value: unknown): UnknownRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected object arguments");
  return value as UnknownRecord;
}

function asRecordWithLabel(value: unknown, label: string): UnknownRecord {
  try {
    return asRecord(value);
  } catch (_error) {
    throw new Error(`${label} must be an object`);
  }
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function requireNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label} must be a finite number`);
  return value;
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
  return value;
}

function requireArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value;
}

function assertClosedShape(value: unknown, schemaUnknown: unknown, label: string): void {
  const schema = schemaUnknown as ValidationSchemaLike & { const?: unknown; enum?: readonly unknown[] };
  if (schema.const !== undefined && value !== schema.const) throw new Error(`${label} must equal ${String(schema.const)}`);
  if (schema.enum && !(schema.enum as readonly unknown[]).includes(value)) throw new Error(`${label} must be one of: ${schema.enum.join(", ")}`);
  if (schema.type === "string" && value !== undefined && value !== null) {
    const stringValue = requireString(value, label);
    if (schema.minLength !== undefined && stringValue.length < schema.minLength) throw new Error(`${label} must have length >= ${schema.minLength}`);
    if (schema.maxLength !== undefined && stringValue.length > schema.maxLength) throw new Error(`${label} must have length <= ${schema.maxLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(stringValue)) throw new Error(`${label} must match pattern ${schema.pattern}`);
    return;
  }
  if (schema.type === "integer" && value !== undefined && value !== null) {
    if (typeof value !== "number" || !Number.isInteger(value)) throw new Error(`${label} must be an integer`);
    if (schema.minimum !== undefined && value < schema.minimum) throw new Error(`${label} must be >= ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) throw new Error(`${label} must be <= ${schema.maximum}`);
    return;
  }
  if (schema.type === "number" && value !== undefined && value !== null) {
    const numberValue = requireNumber(value, label);
    if (schema.minimum !== undefined && numberValue < schema.minimum) throw new Error(`${label} must be >= ${schema.minimum}`);
    if (schema.maximum !== undefined && numberValue > schema.maximum) throw new Error(`${label} must be <= ${schema.maximum}`);
    return;
  }
  if (schema.type === "boolean" && value !== undefined && value !== null) {
    requireBoolean(value, label);
    return;
  }
  if (schema.type === "array" && value !== undefined && value !== null) {
    const arrayValue = requireArray(value, label);
    if (schema.minItems !== undefined && arrayValue.length < schema.minItems) throw new Error(`${label} must contain at least ${schema.minItems} item(s)`);
    if (schema.maxItems !== undefined && arrayValue.length > schema.maxItems) throw new Error(`${label} must contain at most ${schema.maxItems} item(s)`);
    if (schema.items) arrayValue.forEach((item, index) => assertClosedShape(item, schema.items, `${label}[${index}]`));
    return;
  }
  if ((schema.type === "object" || schema.properties || schema.additionalProperties === false) && value !== undefined && value !== null) {
    const record = asRecordWithLabel(value, label);
    if (schema.additionalProperties === false && schema.properties) {
      const allowed = new Set(Object.keys(schema.properties));
      const unknown = Object.keys(record).filter((key) => !allowed.has(key));
      if (unknown.length > 0) throw new Error(`${label} rejected unknown key(s): ${unknown.join(", ")}`);
    }
    for (const required of schema.required ?? []) {
      if (!(required in record) || record[required] === undefined || record[required] === null) throw new Error(`${label} missing required field: ${required}`);
    }
    for (const [key, childSchema] of Object.entries(schema.properties ?? {})) {
      if (key in record && record[key] !== undefined && record[key] !== null) assertClosedShape(record[key], childSchema, `${label}.${key}`);
    }
    return;
  }
}

export function assertClosedArgs(argsUnknown: unknown, schema: ValidationSchemaLike, toolName: string): UnknownRecord {
  const args = asRecord(argsUnknown ?? {});
  try {
    assertClosedShape(args, schema, toolName);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("rejected unknown key(s)")) throw new Error(message.replace(`${toolName} rejected unknown key(s)`, `${toolName} rejected unknown top-level key(s)`));
    throw error;
  }
  return args;
}
