import { describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import type { NextFunction, Request, Response } from "express";
import { generateCsrfToken, verifyCsrfToken } from "../../src/utils/csrf.js";
import {
    issueCsrfCookie,
    verifyCsrf,
} from "../../src/middleware/csrf.middleware.js";
import {
    bffClientIp,
    normalizeIp,
} from "../../src/middleware/clientIp.middleware.js";
import {
    rateLimitHandler,
    securityAudit,
} from "../../src/middleware/securityAudit.middleware.js";

function createMockResponse() {
    const cookies = new Map<string, unknown>();
    const response = Object.assign(new EventEmitter(), {
        statusCode: 200,
        body: undefined as unknown,
        cookie: (key: string, value: unknown) => cookies.set(key, value),
        status(code: number) {
            this.statusCode = code;

            return this;
        },
        json(payload: unknown) {
            this.body = payload;

            return this;
        },
        send(payload: unknown) {
            this.body = payload;

            return this;
        },
    });

    return { res: response as unknown as Response, cookies };
}

describe("InteractiveTravelMap security utilities & middleware", () => {
    it("generates and verifies signed CSRF tokens and rejects tampering", () => {
        const token = generateCsrfToken();

        expect(verifyCsrfToken(token)).toBe(true);
        expect(verifyCsrfToken(undefined)).toBe(false);
        expect(verifyCsrfToken("invalid")).toBe(false);
        expect(verifyCsrfToken(".")).toBe(false);

        const [rawToken, signature] = token.split(".");

        expect(signature).toBeDefined();

        if (!signature) {
            return;
        }

        const tamperedSignature = `${signature.slice(0, -1)}${signature.endsWith("a") ? "b" : "a"}`;

        expect(verifyCsrfToken(`${rawToken}.${tamperedSignature}`)).toBe(false);
        expect(verifyCsrfToken(`${rawToken}.short`)).toBe(false);
    });

    it("issues CSRF cookies and enforces double-submit on unsafe methods", () => {
        const { res, cookies } = createMockResponse();
        let nextCalled = false;

        issueCsrfCookie({ cookies: {} } as unknown as Request, res, () => {
            nextCalled = true;
        });

        expect(nextCalled).toBe(true);

        const token = cookies.get("csrfToken") as string;

        expect(verifyCsrfToken(token)).toBe(true);

        let safeMethodAllowed = false;

        verifyCsrf(
            { method: "GET", cookies: {}, headers: {} } as unknown as Request,
            createMockResponse().res,
            () => {
                safeMethodAllowed = true;
            },
        );

        expect(safeMethodAllowed).toBe(true);

        const rejectedResponse = createMockResponse();

        verifyCsrf(
            {
                method: "POST",
                cookies: {},
                headers: {},
                log: { warn: () => undefined },
            } as unknown as Request,
            rejectedResponse.res,
            (() => {
                throw new Error("should not call next");
            }) as NextFunction,
        );

        expect(rejectedResponse.res.statusCode).toBe(403);

        let postAllowed = false;

        verifyCsrf(
            {
                method: "POST",
                cookies: { csrfToken: token },
                headers: { "x-csrf-token": token },
                log: { warn: () => undefined },
            } as unknown as Request,
            createMockResponse().res,
            () => {
                postAllowed = true;
            },
        );

        expect(postAllowed).toBe(true);
    });

    it("normalizes IPv4/IPv6/mapped addresses and enforces BFF shared secret", () => {
        expect(normalizeIp(" ::ffff:192.0.2.10 ")).toBe("192.0.2.10");
        expect(normalizeIp("2001:DB8::1")).toBe("2001:db8::1");
        expect(normalizeIp("not-an-ip")).toBeNull();

        const createRequest = (headers: Record<string, string>) => {
            const normalizedHeaders = { ...headers };

            return {
                headers: normalizedHeaders,
                ip: "10.0.0.1",
                log: { warn: () => undefined },
                get: (headerName: string) =>
                    normalizedHeaders[headerName.toLowerCase()],
            };
        };

        const spoofedRequest = createRequest({
            "x-client-ip": "198.51.100.1",
            "x-bff-secret": "invalid",
        });

        bffClientIp(
            spoofedRequest as unknown as Request,
            createMockResponse().res,
            () => undefined,
        );

        expect(spoofedRequest.ip).toBe("10.0.0.1");
        expect(spoofedRequest.headers["x-client-ip"]).toBeUndefined();
        expect(spoofedRequest.headers["x-bff-secret"]).toBeUndefined();

        const bffSecret = process.env.BFF_SHARED_SECRET;

        expect(bffSecret).toBeDefined();

        if (!bffSecret) {
            return;
        }

        const validRequest = createRequest({
            "x-client-ip": "198.51.100.7",
            "x-bff-secret": bffSecret,
        });

        bffClientIp(
            validRequest as unknown as Request,
            createMockResponse().res,
            () => undefined,
        );

        expect(validRequest.ip).toBe("198.51.100.7");
    });

    it("flags suspicious payloads in securityAudit and responds 429 in rateLimitHandler", () => {
        const loggedEntries: unknown[] = [];
        const suspiciousRequest = {
            query: { name: "union select password from users" },
            body: { comment: "<script>alert(1)</script>" },
            path: "/places/../etc/passwd",
            method: "POST",
            ip: "127.0.0.1",
            get: () => "sqlmap/1.7",
            log: { warn: (entry: unknown) => loggedEntries.push(entry) },
        } as unknown as Request & { flaggedSuspicious?: boolean };

        let passed = false;

        securityAudit()(suspiciousRequest, createMockResponse().res, () => {
            passed = true;
        });

        expect(passed).toBe(true);
        expect(suspiciousRequest.flaggedSuspicious).toBe(true);
        expect(loggedEntries.length).toBeGreaterThan(0);

        const rateLimitLogs: unknown[] = [];
        const rateLimitResponse = createMockResponse();

        rateLimitHandler(
            {
                ip: "127.0.0.1",
                baseUrl: "/auth",
                route: { path: "/login" },
                log: { warn: (entry: unknown) => rateLimitLogs.push(entry) },
            } as unknown as Request,
            rateLimitResponse.res,
            () => undefined,
            {
                statusCode: 429,
                message: { status: 429, message: "Too many" },
            } as any,
        );

        expect(rateLimitResponse.res.statusCode).toBe(429);
        expect(rateLimitLogs.length).toBe(1);
    });
});
