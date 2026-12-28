/** src/schema.ts: the zod/mini stand-in. Behaviour matched zod 4.6.7 when written. */
import { describe, expect, expectTypeOf, it } from "vitest";

import * as z from "@/schema";

const ok = (s: z.ZodMiniType, value: unknown) => s.safeParse(value).success;

describe("schema", () => {
    it("primitives", () => {
        expect(ok(z.string(), "")).toBe(true);
        expect(ok(z.string(), 1)).toBe(false);
        expect(ok(z.number(), -0)).toBe(true);
        for (const bad of [NaN, Infinity, -Infinity, "1", null, undefined])
            expect(ok(z.number(), bad)).toBe(false);
        expect(ok(z.boolean(), false)).toBe(true);
        expect(ok(z.boolean(), 0)).toBe(false);
        for (const value of [undefined, null, 4, "a", {}])
            expect(z.unknown().parse(value)).toBe(value);
        const type = z.enum(["Vocab", "GrammarPoint"]);
        expect(type.parse("Vocab")).toBe("Vocab");
        expect(ok(type, "Kanji")).toBe(false);
        expect(z.literal(3).parse(3)).toBe(3);
        expect(ok(z.literal(3), 1)).toBe(false);
        expect(ok(z.literal(3), "3")).toBe(false);
    });

    it("checks", () => {
        const count = z.number().check(z.int(), z.nonnegative());
        expect(ok(count, 0)).toBe(true);
        expect(ok(count, 3)).toBe(true);
        for (const bad of [1.5, -1, 2 ** 60])
            expect(ok(count, bad)).toBe(false);
    });

    it("iso.datetime: seconds required, UTC only, real dates", () => {
        const dt = z.iso.datetime();
        for (const good of [
            "2026-12-13T09:00:00.000Z",
            "2026-12-13T09:00:00Z",
            "2028-02-29T23:59:59.5Z",
        ])
            expect(ok(dt, good)).toBe(true);
        for (const bad of [
            "2026-12-13T09:00Z",
            "2026-12-13T09:00:00+04:00",
            "2026-02-30T09:00:00Z",
            "2026-12-13",
            new Date().toString(),
        ])
            expect(ok(dt, bad)).toBe(false);
        expect(ok(dt, new Date().toISOString())).toBe(true);
    });

    it("object: keeps only its keys; a missing optional key stays missing", () => {
        const link = z.object({
            deckId: z.number(),
            userId: z.optional(z.number()),
        });
        expect(link.parse({ deckId: 1, extra: 2 })).toStrictEqual({
            deckId: 1,
        });
        expect(link.parse({ deckId: 1, userId: undefined })).toStrictEqual({
            deckId: 1,
            userId: undefined,
        });
        expect(link.parse({ deckId: 1, userId: 2 })).toStrictEqual({
            deckId: 1,
            userId: 2,
        });
        for (const bad of [
            { deckId: 1, userId: null },
            { userId: 2 },
            null,
            [],
            "s",
        ])
            expect(ok(link, bad)).toBe(false);
    });

    it("nullable and nullish", () => {
        const a = z.object({
            next: z.nullable(z.string()),
            times: z.nullish(z.number()),
        });
        expect(a.parse({ next: null })).toStrictEqual({ next: null });
        expect(a.parse({ next: "x", times: null })).toStrictEqual({
            next: "x",
            times: null,
        });
        expect(ok(a, {})).toBe(false);
        expect(ok(a, { next: null, times: "2" })).toBe(false);
    });

    it("lets an error that isn't a schema mismatch through a union", () => {
        const broken = {
            get id(): never {
                throw new TypeError("getter failed");
            },
        };
        const s = z.union([z.object({ id: z.number() }), z.string()]);
        expect(() => s.safeParse(broken)).toThrow("getter failed");
    });

    it("array and union", () => {
        const units = z.array(
            z.object({ id: z.union([z.number(), z.string()]) }),
        );
        expect(units.parse([{ id: 1 }, { id: "a", x: 1 }])).toStrictEqual([
            { id: 1 },
            { id: "a" },
        ]);
        expect(ok(units, [{ id: true }])).toBe(false);
        expect(ok(units, {})).toBe(false);
    });

    it("parse throws with the path of the first bad value", () => {
        const s = z.object({ data: z.array(z.object({ streak: z.number() })) });
        expect(() =>
            s.parse({ data: [{ streak: 1 }, { streak: "2" }] }),
        ).toThrow(new z.SchemaError("data[1].streak: expected number"));
        expect(() => z.number().parse("x")).toThrow("value: expected number");
    });

    it("safeParse lets other errors through", () => {
        const boom = {
            get deckId(): number {
                throw new TypeError("boom");
            },
        };
        expect(() => z.object({ deckId: z.number() }).safeParse(boom)).toThrow(
            TypeError,
        );
    });

    it("types", () => {
        const s = z.object({
            n: z.number(),
            o: z.optional(z.string()),
            ns: z.nullish(z.boolean()),
            nl: z.nullable(z.string()),
            u: z.union([z.number(), z.string()]),
            e: z.enum(["a", "b"]),
            a: z.array(z.number()),
        });
        expectTypeOf(
            s.parse({ n: 1, nl: null, u: 1, e: "a", a: [] }),
        ).toEqualTypeOf<{
            n: number;
            o?: string | undefined;
            ns?: boolean | null | undefined;
            nl: string | null;
            u: number | string;
            e: "a" | "b";
            a: number[];
        }>();
        // A generic schema parses to its own type.
        const read = <S extends z.ZodMiniType>(
            schema: S,
            v: unknown,
        ): z.infer<S> => schema.parse(v);
        expectTypeOf(read(z.number(), 1)).toEqualTypeOf<number>();
    });
});
