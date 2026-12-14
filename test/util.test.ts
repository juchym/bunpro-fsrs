import { describe, expect, it } from "vitest";

import { chunks, messageOf, pageBody, plural } from "@/util";

describe("util", () => {
    it("gives an error's message, or what else was thrown as text", () => {
        expect(messageOf(new Error("busy"))).toBe("busy");
        expect(messageOf("busy")).toBe("busy");
    });

    it("splits a list into slices", () => {
        expect(chunks([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
    });

    it("gives the page's <body>, if there is one yet", () => {
        expect(pageBody()).toBeNull();
    });

    it("says 1 item, 2 items", () => {
        expect(plural(1, "item")).toBe("1 item");
        expect(plural(2, "item")).toBe("2 items");
        expect(plural(2, "child", "children")).toBe("2 children");
    });
});
