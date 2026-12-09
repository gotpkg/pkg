import { describe, expect, test } from "vitest";

import { cropSquare, MAX_IMAGE_SIDE } from "./crop";

describe("cropSquare", () => {
    test("at zoom 1 and centered, takes the largest centered square", () => {
        expect(cropSquare({ width: 3000, height: 2000 }, { zoom: 1, x: 0.5, y: 0.5 })).toEqual({
            sx: 500,
            sy: 0,
            side: 2000,
            output: MAX_IMAGE_SIDE,
        });
    });

    test("zooming shrinks the square around the chosen center", () => {
        expect(cropSquare({ width: 2000, height: 2000 }, { zoom: 2, x: 0.5, y: 0.5 })).toEqual({
            sx: 500,
            sy: 500,
            side: 1000,
            output: 1000,
        });
    });

    test("moving to an edge never crops outside the image", () => {
        expect(cropSquare({ width: 3000, height: 2000 }, { zoom: 1, x: 1, y: 1 })).toMatchObject({
            sx: 1000,
            sy: 0,
            side: 2000,
        });
        expect(cropSquare({ width: 3000, height: 2000 }, { zoom: 1, x: 0, y: 0 })).toMatchObject({
            sx: 0,
            sy: 0,
        });
    });

    test("never upscales a small photo", () => {
        expect(cropSquare({ width: 300, height: 400 }, { zoom: 1, x: 0.5, y: 0.5 })).toEqual({
            sx: 0,
            sy: 50,
            side: 300,
            output: 300,
        });
    });
});
