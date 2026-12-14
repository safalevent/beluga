import { Lexer } from './lexer.js';
import type { Field, Shape } from './shape.js';

/**
 * A Zod schema read as the shape of the type it gives (`type Project = z.infer<typeof
 * ProjectSchema>`), so props typed that way get samples as rich as an interface's. Only the
 * schema's declaration is read, never run: `z.object`, `z.string`… `z.enum`, `z.literal`,
 * `z.union`, `z.discriminatedUnion`, `z.array`, `z.record`, `z.tuple`, `z.lazy`, a reference to
 * another schema, and the methods that change the shape (`.optional()`, `.nullable()`,
 * `.default(v)`, `.extend({…})`, `.merge(X)`, `.pick`, `.omit`, `.partial()`, `.array()`). The rest
 * (`.min()`, `.email()`, `.refine(…)`…) leave it as it is. Browser-safe.
 */

const UNKNOWN: Shape = { kind: 'unknown' };

/** A schema's shape, and what its methods said about it as a field. */
interface Read {
  readonly shape: Shape;
  readonly optional?: boolean;
  readonly fallback?: unknown;
}

/** Another schema by name (this file's, or one it imports): its shape. */
export type SchemaLookup = (name: string) => Shape;

/** Where `const <name> = …` starts its value, in `src`. */
export function schemaAt(src: string, name: string): number | undefined {
  const m = new RegExp(`(?:^|[\\n;])[ \\t]*(?:export[ \\t]+)?(?:const|let|var)[ \\t]+${name.replace(/\$/g, '\\$')}\\b[^=\\n]*=`).exec(src);
  return m ? m.index + m[0].length : undefined;
}

/** The schema whose value starts at `at`. `lookup` follows references to other schemas. */
export function zodShapeAt(src: string, at: number, lookup: SchemaLookup): Shape {
  return new ZodReader(src, lookup).expr(new Lexer(src, at), 0).shape;
}

const MAX_DEPTH = 24;

/** A literal value (a default, an enum's option): a string, number, boolean or null. */
function literal(lx: Lexer): unknown {
  const t = lx.next();
  if (t.kind === 'string') return t.text;
  if (t.kind === 'number') return Number(t.text);
  if (t.text === '-' && lx.peek().kind === 'number') return -Number(lx.next().text);
  if (t.text === 'true') return true;
  if (t.text === 'false') return false;
  if (t.text === 'null') return null;
  return undefined;
}

/** Skip one argument (an arrow function, an object), up to the "," or ")" that ends it. */
function skipArg(lx: Lexer): void {
  while (lx.peek().kind !== 'eof' && lx.peek().text !== ',' && lx.peek().text !== ')') {
    if (lx.peek().text === '(' || lx.peek().text === '{' || lx.peek().text === '[') lx.skipGroup();
    else lx.next();
  }
}

/** Skip a call's arguments: from "(" to its matching ")". */
function skipCall(lx: Lexer): void {
  if (lx.peek().text === '(') lx.skipGroup();
}

class ZodReader {
  constructor(
    private readonly src: string,
    private readonly lookup: SchemaLookup,
  ) {}

  /** A schema expression and its method chain. */
  expr(lx: Lexer, depth: number): Read {
    if (depth > MAX_DEPTH) return { shape: UNKNOWN };
    let read = this.primary(lx, depth);
    // Its methods, in order.
    while (lx.peek().text === '.') {
      lx.next();
      const method = lx.next().text;
      read = this.method(method, read, lx, depth);
    }
    return read;
  }

  private method(name: string, read: Read, lx: Lexer, depth: number): Read {
    switch (name) {
      case 'optional':
      case 'nullable':
      case 'nullish':
        skipCall(lx);
        return { ...read, optional: true };
      case 'default':
      case 'catch': {
        if (lx.peek().text !== '(') return read;
        // A plain value (a string, a number) is kept as the field's default; anything else only makes it optional.
        const ahead = new Lexer(this.src, lx.position);
        ahead.eat('(');
        const v = literal(ahead);
        const plain = ahead.peek().text === ')' && v !== undefined && v !== null;
        lx.skipGroup();
        return { ...read, optional: true, ...(plain ? { fallback: v } : {}) };
      }
      case 'array':
        skipCall(lx);
        return { shape: { kind: 'array', of: read.shape } };
      case 'partial':
        skipCall(lx);
        return read.shape.kind === 'object' ? { ...read, shape: { kind: 'object', fields: read.shape.fields.map((f) => ({ ...f, optional: true })) } } : read;
      case 'extend':
      case 'merge':
      case 'and': {
        if (!lx.eat('(')) return read;
        const more = lx.peek().text === '{' ? { shape: this.objectBody(lx, depth + 1) } : this.expr(lx, depth + 1);
        lx.eat(')');
        return { ...read, shape: merge(read.shape, more.shape) };
      }
      case 'pick':
      case 'omit': {
        if (!lx.eat('(')) return read;
        const keys = new Set<string>();
        if (lx.eat('{')) {
          while (lx.peek().kind !== 'eof' && lx.peek().text !== '}') {
            const k = lx.next();
            if ((k.kind === 'ident' || k.kind === 'string') && lx.eat(':')) {
              keys.add(k.text);
              literal(lx);
            }
            lx.eat(',');
          }
          lx.eat('}');
        }
        lx.eat(')');
        if (read.shape.kind !== 'object') return read;
        return { ...read, shape: { kind: 'object', fields: read.shape.fields.filter((f) => keys.has(f.name) === (name === 'pick')) } };
      }
      case 'pipe': {
        // .pipe(Out): what comes out.
        if (!lx.eat('(')) return read;
        const out = this.expr(lx, depth + 1);
        lx.eat(')');
        return { ...read, shape: out.shape };
      }
      case 'or': {
        if (!lx.eat('(')) return read;
        const other = this.expr(lx, depth + 1);
        lx.eat(')');
        return { ...read, shape: { kind: 'union', of: [read.shape, other.shape] } };
      }
      default:
        // .min(), .email(), .refine(…), .describe(…), .brand(): the same shape.
        skipCall(lx);
        return read;
    }
  }

  private primary(lx: Lexer, depth: number): Read {
    const t = lx.next();
    if (t.kind !== 'ident') return { shape: UNKNOWN };
    // A reference to another schema (this file's or an import).
    if (t.text !== 'z' && t.text !== 'zod' && lx.peek().text !== '.') return { shape: this.lookup(t.text) };
    if (t.text !== 'z' && t.text !== 'zod') {
      // `Schemas.Project` or `OtherSchema.extend(…)`: the name, then its methods.
      return { shape: this.lookup(t.text) };
    }
    if (!lx.eat('.')) return { shape: UNKNOWN };
    let kind = lx.next().text;
    // z.coerce.number(), z.string().…: the kind after coerce.
    if (kind === 'coerce' && lx.eat('.')) kind = lx.next().text;
    if (!lx.eat('(')) return { shape: UNKNOWN };
    const shape = this.kind(kind, lx, depth);
    // The rest of its arguments, up to its ")".
    while (lx.peek().kind !== 'eof' && lx.peek().text !== ')') lx.peek().text === '(' || lx.peek().text === '{' || lx.peek().text === '[' ? lx.skipGroup() : lx.next();
    lx.eat(')');
    return { shape };
  }

  /** The inside of `z.<kind>(…)`, read from just after its "(". */
  private kind(kind: string, lx: Lexer, depth: number): Shape {
    switch (kind) {
      case 'string':
      case 'email':
      case 'url':
      case 'uuid':
      case 'cuid':
      case 'iso':
        return { kind: 'string' };
      case 'number':
      case 'bigint':
      case 'int':
        return { kind: 'number' };
      case 'boolean':
        return { kind: 'boolean' };
      case 'date':
        return { kind: 'date' };
      case 'function':
        return { kind: 'function' };
      case 'literal': {
        const v = literal(lx);
        return v === undefined ? UNKNOWN : { kind: 'literal', value: v as string | number | boolean | null };
      }
      case 'enum': {
        if (!lx.eat('[')) return UNKNOWN;
        const of: Shape[] = [];
        while (lx.peek().kind !== 'eof' && lx.peek().text !== ']') {
          const v = literal(lx);
          if (typeof v === 'string') of.push({ kind: 'literal', value: v });
          lx.eat(',');
        }
        lx.eat(']');
        return of.length ? { kind: 'union', of } : UNKNOWN;
      }
      case 'object':
      case 'strictObject':
      case 'looseObject':
        return lx.peek().text === '{' ? this.objectBody(lx, depth + 1) : UNKNOWN;
      case 'array':
        return { kind: 'array', of: this.expr(lx, depth + 1).shape };
      case 'optional':
      case 'nullable':
        return this.expr(lx, depth + 1).shape;
      case 'record': {
        const first = this.expr(lx, depth + 1).shape;
        if (!lx.eat(',')) return { kind: 'record', of: first };
        return { kind: 'record', of: this.expr(lx, depth + 1).shape };
      }
      case 'union':
      case 'discriminatedUnion':
      case 'tuple': {
        // A discriminated union names its key first.
        if (kind === 'discriminatedUnion') {
          literal(lx);
          lx.eat(',');
        }
        if (!lx.eat('[')) return UNKNOWN;
        const of: Shape[] = [];
        while (lx.peek().kind !== 'eof' && lx.peek().text !== ']') {
          of.push(this.expr(lx, depth + 1).shape);
          lx.eat(',');
        }
        lx.eat(']');
        return kind === 'tuple' ? { kind: 'tuple', of } : of.length === 1 ? of[0]! : { kind: 'union', of };
      }
      case 'preprocess': {
        // z.preprocess(fn, Schema): what it gives is the schema's.
        skipArg(lx);
        lx.eat(',');
        return this.expr(lx, depth + 1).shape;
      }
      case 'pipe':
        // z.pipe(In, Out): what comes out.
        this.expr(lx, depth + 1);
        lx.eat(',');
        return this.expr(lx, depth + 1).shape;
      case 'lazy': {
        // z.lazy(() => Schema)
        lx.eat('(');
        lx.eat(')');
        lx.eat('=>');
        if (lx.peek().text === '=') {
          lx.next();
          lx.eat('>');
        }
        return this.expr(lx, depth + 1).shape;
      }
      default:
        return UNKNOWN;
    }
  }

  /** `{ key: schema, … }` as an object's fields. */
  private objectBody(lx: Lexer, depth: number): Shape {
    if (!lx.eat('{')) return UNKNOWN;
    const fields: Field[] = [];
    while (lx.peek().kind !== 'eof' && lx.peek().text !== '}') {
      // A spread of another schema's shape (...Base.shape): its fields.
      if (lx.eat('...')) {
        const name = lx.next().text;
        while (lx.eat('.')) lx.next();
        const base = this.lookup(name);
        if (base.kind === 'object') fields.push(...base.fields);
        lx.eat(',');
        continue;
      }
      const key = lx.next();
      if ((key.kind !== 'ident' && key.kind !== 'string') || !lx.eat(':')) {
        if (key.kind === 'eof') break;
        continue;
      }
      const read = this.expr(lx, depth);
      fields.push({ name: key.text, optional: Boolean(read.optional), shape: read.shape, ...(read.fallback !== undefined ? { fallback: read.fallback } : {}) });
      lx.eat(',');
    }
    lx.eat('}');
    return { kind: 'object', fields };
  }
}

function merge(a: Shape, b: Shape): Shape {
  if (a.kind !== 'object' || b.kind !== 'object') return b.kind === 'object' ? b : a;
  const names = new Set(b.fields.map((f) => f.name));
  return { kind: 'object', fields: [...a.fields.filter((f) => !names.has(f.name)), ...b.fields] };
}
