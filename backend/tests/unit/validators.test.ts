import { describe, expect, it } from "vitest";
import {
    getPlacesSchema,
    tripAnalysisRequestSchema,
    tripAnalysisResponseSchema,
    validateParamsIdSchema,
} from "../../src/validation/validation.js";

describe("InteractiveTravelMap Zod validators", () => {
    it("parses boolean facility filters accurately including false/0 values", () => {
        const parsed = getPlacesSchema.parse({
            parking: "0",
            pet_friendly: "false",
            wheelchair_access: "1",
            wifi: "true",
            minPrice: "10",
            maxPrice: "100",
            limit: "50",
        });

        expect(parsed.parking).toBe(false);
        expect(parsed.pet_friendly).toBe(false);
        expect(parsed.wheelchair_access).toBe(true);
        expect(parsed.wifi).toBe(true);
        expect(parsed.limit).toBe(50);

        expect(() => getPlacesSchema.parse({ limit: "999" })).toThrow();
        expect(() => getPlacesSchema.parse({ minPrice: "-5" })).toThrow();
        expect(() => getPlacesSchema.parse({ parking: "maybe" })).toThrow();
    });

    it("rejects out-of-range coordinates, duplicate place IDs, and extra fields in tripAnalysisRequestSchema", () => {
        const validRequest = {
            day: "2026-07-10",
            travelMode: "walking" as const,
            places: [
                { id: 1, name: "Louvre", latitude: 48.8606, longitude: 2.3376 },
                { id: 2, name: "Orsay", latitude: 48.86, longitude: 2.3266 },
            ],
        };

        expect(
            tripAnalysisRequestSchema.parse(validRequest).places.length,
        ).toBe(2);

        expect(() =>
            tripAnalysisRequestSchema.parse({
                ...validRequest,
                places: [{ id: 1, name: "Bad", latitude: 91, longitude: 0 }],
            }),
        ).toThrow();

        expect(() =>
            tripAnalysisRequestSchema.parse({
                ...validRequest,
                places: [{ id: 1, name: "Bad", latitude: 0, longitude: -181 }],
            }),
        ).toThrow();

        expect(() =>
            tripAnalysisRequestSchema.parse({
                ...validRequest,
                places: [
                    { id: 1, name: "A", latitude: 10, longitude: 10 },
                    { id: 1, name: "B", latitude: 11, longitude: 11 },
                ],
            }),
        ).toThrow();

        expect(() =>
            tripAnalysisRequestSchema.parse({
                ...validRequest,
                extraField: true,
            }),
        ).toThrow();
    });

    it("validates tripAnalysisResponseSchema and numeric param IDs", () => {
        const response = tripAnalysisResponseSchema.parse({
            summary: "Balanced day",
            suggestedPlaceIds: [1, 2],
            recommendations: [{ type: "pace", message: "Start early" }],
            warnings: [],
        });

        expect(response.suggestedPlaceIds).toEqual([1, 2]);

        expect(() =>
            tripAnalysisResponseSchema.parse({
                summary: "",
                suggestedPlaceIds: [],
                recommendations: [],
                warnings: [],
            }),
        ).toThrow();

        expect(validateParamsIdSchema.parse({ id: "42" }).id).toBe(42);
        expect(() =>
            validateParamsIdSchema.parse({ id: "1; DROP TABLE users" }),
        ).toThrow();
    });
});
