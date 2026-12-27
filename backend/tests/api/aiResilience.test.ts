import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const mockGenerateContent = vi.fn();

vi.mock("@google/genai", () => ({
    GoogleGenAI: class {
        models = { generateContent: mockGenerateContent };
    },
}));

vi.mock("../../src/db/pool.js", () => ({
    pool: {
        execute: vi.fn(),
    },
}));

import { analyzeTripDay } from "../../src/controllers/ai.controller.js";
import { getPlaces } from "../../src/controllers/places.controller.js";
import { forgotPassword } from "../../src/controllers/auth.controller.js";
import { pool } from "../../src/db/pool.js";

function createMockResponse() {
    let statusCode = 200;
    let body: unknown;
    const headers = new Map<string, string>();
    const response = {
        setHeader: (key: string, value: string) =>
            headers.set(key.toLowerCase(), value),
        status(code: number) {
            statusCode = code;

            return this;
        },
        json(payload: unknown) {
            body = payload;

            return this;
        },
        send(payload: unknown) {
            body = payload;

            return this;
        },
        get statusCode() {
            return statusCode;
        },
        get body() {
            return body;
        },
    };

    return response as unknown as Response & { statusCode: number; body: any };
}

const fakeGeminiApiKey = ["AIza", "Sy", "TestValidKeyFormat123456"].join("");

const validAiBody = {
    day: "2026-07-01",
    travelMode: "walking",
    places: [
        { id: 10, name: "Start", latitude: 50.0, longitude: 19.9 },
        { id: 20, name: "End", latitude: 50.05, longitude: 19.95 },
    ],
};

describe("InteractiveTravelMap controller behavior, resilience & audit bug regressions", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("returns 502 when Gemini returns schema-invalid JSON (not 400)", async () => {
        mockGenerateContent.mockResolvedValueOnce({
            text: JSON.stringify({ unexpected: true }),
        });

        const response = createMockResponse();

        await analyzeTripDay(
            {
                get: (headerName: string) =>
                    headerName.toLowerCase() === "x-gemini-api-key"
                        ? fakeGeminiApiKey
                        : undefined,
                body: validAiBody,
                log: {
                    error: vi.fn(),
                    warn: vi.fn(),
                    info: vi.fn(),
                    debug: vi.fn(),
                },
            } as unknown as Request,
            response,
        );

        expect(response.statusCode).toBe(502);
    });

    it("returns 502 when Gemini drops or swaps place IDs", async () => {
        mockGenerateContent.mockResolvedValueOnce({
            text: JSON.stringify({
                summary: "Swap",
                suggestedPlaceIds: [10, 999],
                recommendations: [{ type: "order", message: "Try this" }],
                warnings: [],
            }),
        });

        const response = createMockResponse();

        await analyzeTripDay(
            {
                get: (headerName: string) =>
                    headerName.toLowerCase() === "x-gemini-api-key"
                        ? fakeGeminiApiKey
                        : undefined,
                body: validAiBody,
                log: {
                    error: vi.fn(),
                    warn: vi.fn(),
                    info: vi.fn(),
                    debug: vi.fn(),
                },
            } as unknown as Request,
            response,
        );

        expect(response.statusCode).toBe(502);
    });

    it("binds false/0 facility filters instead of hardcoding = 1 in getPlaces", async () => {
        vi.mocked(pool.execute).mockResolvedValueOnce([[], []] as any);

        const response = createMockResponse();

        await getPlaces(
            {
                query: { parking: "0", wifi: "1" },
                log: { error: vi.fn() },
            } as unknown as Request,
            response,
        );

        expect(response.statusCode).toBe(200);

        const firstCall = vi.mocked(pool.execute).mock.calls[0];

        expect(firstCall).toBeDefined();

        if (!firstCall) {
            return;
        }

        const [sql, params] = firstCall;

        expect(String(sql)).toContain("f.parking = ?");
        expect(String(sql)).toContain("f.wifi = ?");
        expect(params).toContain(0);
        expect(params).toContain(1);
    });

    it("returns 400 (not 500) on invalid getPlaces query parameters", async () => {
        const response = createMockResponse();

        await getPlaces(
            {
                query: { limit: "999999" },
                log: { error: vi.fn() },
            } as unknown as Request,
            response,
        );

        expect(response.statusCode).toBe(400);
    });

    it("returns generic 200 on forgotPassword for unknown email to prevent enumeration", async () => {
        vi.mocked(pool.execute).mockResolvedValueOnce([[], []] as any);

        const response = createMockResponse();

        await forgotPassword(
            {
                body: { email: "nobody@example.com" },
                log: {
                    info: vi.fn(),
                    error: vi.fn(),
                    warn: vi.fn(),
                    debug: vi.fn(),
                },
            } as unknown as Request,
            response,
        );

        expect(response.statusCode).toBe(200);
        expect(response.body).toEqual({
            status: "message",
            message:
                "Check your email for instructions on resetting your password",
        });
    });
});
