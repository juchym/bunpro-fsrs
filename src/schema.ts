/**
 * A small stand-in for the part of zod/mini this script uses, with the same
 * names, so `import * as z from "@/schema"` replaces `import { z } from
 * "zod/mini"`. Synchronous, one-way (parse only); a failure reports the path
 * of the first bad value, e.g. `data[3].attributes.streak: expected number`.
 *
 * Semantics follow zod's: `number()` rejects NaN and ±Infinity, `int()` means
 * a safe integer, `object()` keeps only its keys (a missing optional key stays
 * missing), `union()` takes the first option that fits.
 */

export class SchemaError extends Error {
    override name = "SchemaError";
}

/** Fails a parse at `path`. */
function fail(path: string, expected: string): never {
    throw new SchemaError(`${path || "value"}: expected ${expected}`);
}

export interface Check<T> {
    test: (value: T) => boolean;
    expected: string;
}

type SafeParse<T> = { success: true; data: T } | { success: false };

export interface Schema<T> {
    /** Parses `value` at `path`, throwing a SchemaError if it doesn't fit. */
    run(value: unknown, path: string): T;
    // Typed from `this`, so a schema of generic type `S` parses to `infer<S>`.
    parse(value: unknown): Infer<this>;
    safeParse(value: unknown): SafeParse<Infer<this>>;
    /** The same schema, with extra conditions on the parsed value. */
    check(...checks: Check<T>[]): Schema<T>;
}

/** A schema whose key an object may leave out. */
interface Optional<T> extends Schema<T | undefined> {
    optional: true;
}

type Infer<S> = S extends { run(value: unknown, path: string): infer T }
    ? T
    : never;
/** Any schema, for functions that take one (zod's name). */
type ZodMiniType<T = unknown> = Schema<T>;
export type { Infer as infer, ZodMiniType };

function schema<T>(run: (value: unknown, path: string) => T): Schema<T> {
    // Infer<this> is T; TypeScript can't see that inside the object literal.
    const top = (value: unknown) => run(value, "") as never;
    return {
        run,
        parse: top,
        safeParse(value) {
            try {
                return { success: true, data: top(value) };
            } catch (error) {
                if (error instanceof SchemaError) return { success: false };
                throw error;
            }
        },
        check: (...checks) =>
            schema((value, path) => {
                const parsed = run(value, path);
                for (const c of checks)
                    if (!c.test(parsed)) fail(path, c.expected);
                return parsed;
            }),
    };
}

function primitive<T>(expected: string, is: (value: unknown) => value is T) {
    return schema((value, path) => (is(value) ? value : fail(path, expected)));
}

export const string = () =>
    primitive("string", (v): v is string => typeof v === "string");
export const number = () =>
    primitive("number", (v): v is number => Number.isFinite(v));
export const boolean = () =>
    primitive("boolean", (v): v is boolean => typeof v === "boolean");

function _enum<const T extends readonly string[]>(values: T) {
    return primitive(values.join(" | "), (v): v is T[number] =>
        values.includes(v as string),
    );
}
export { _enum as enum };

export const literal = <const T extends number>(expected: T) =>
    primitive(String(expected), (v): v is T => v === expected);

export const int = (): Check<number> => ({
    test: Number.isSafeInteger,
    expected: "integer",
});
export const nonnegative = (): Check<number> => ({
    test: (n) => n >= 0,
    expected: "number ≥ 0",
});
export const maximum = (limit: number): Check<number> => ({
    test: (n) => n <= limit,
    expected: `number ≤ ${limit}`,
});

/**
 * zod's date and time patterns, as `iso.datetime()` uses them by default:
 * seconds required, optional fraction, UTC only (`Z`).
 * From zod 4 (src/v4/core/regexes.ts), MIT License, Copyright (c) 2025 Colin
 * McDonnell: https://github.com/colinhacks/zod/blob/main/LICENSE
 */
const dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;
const timeSource = `(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?`;
const DATETIME = new RegExp(`^${dateSource}T(?:${timeSource}(?:Z))$`);

export const iso = {
    datetime: () =>
        string().check({
            test: (s) => DATETIME.test(s),
            expected: "ISO date-time in UTC",
        }),
};

function optionalOf<T>(inner: Schema<T>): Optional<T> {
    return {
        ...schema((value, path) =>
            value === undefined ? undefined : inner.run(value, path),
        ),
        optional: true,
    };
}

export const optional = <T>(inner: Schema<T>) => optionalOf(inner);

export const nullable = <T>(inner: Schema<T>): Schema<T | null> =>
    schema((value, path) => (value === null ? null : inner.run(value, path)));

export const nullish = <T>(inner: Schema<T>) => optionalOf(nullable(inner));

export const array = <T>(item: Schema<T>): Schema<T[]> =>
    schema((value, path) =>
        Array.isArray(value)
            ? value.map((v, i) => item.run(v, `${path}[${i}]`))
            : fail(path, "array"),
    );

type Shape = Record<string, Schema<unknown>>;
type OptionalKeys<S extends Shape> = {
    [K in keyof S]: S[K] extends Optional<unknown> ? K : never;
}[keyof S];
type Flat<T> = { [K in keyof T]: T[K] } & {};
type ObjectOf<S extends Shape> = Flat<
    { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & {
        [K in OptionalKeys<S>]?: Infer<S[K]>;
    }
>;

export const object = <S extends Shape>(shape: S): Schema<ObjectOf<S>> =>
    schema((value, path) => {
        if (typeof value !== "object" || value === null || Array.isArray(value))
            fail(path, "object");
        const out: Record<string, unknown> = {};
        for (const [key, field] of Object.entries(shape)) {
            const present = Object.hasOwn(value, key);
            if (!present && "optional" in field) continue;
            out[key] = field.run(
                present ? (value as Record<string, unknown>)[key] : undefined,
                path ? `${path}.${key}` : key,
            );
        }
        return out as ObjectOf<S>;
    });

export const union = <const O extends readonly Schema<unknown>[]>(
    options: O,
): Schema<Infer<O[number]>> =>
    schema((value, path) => {
        for (const option of options) {
            try {
                return option.run(value, path) as Infer<O[number]>;
            } catch (error) {
                if (!(error instanceof SchemaError)) throw error;
            }
        }
        return fail(path, "one of the union's types");
    });
