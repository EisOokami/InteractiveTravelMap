import request from "supertest";
import { describe, expect, it } from "vitest";
import { app } from "../../src/app.js";

const HOST = "127.0.0.1:3002";

describe("InteractiveTravelMap API middleware, negative & OWASP security tests", () => {
    it("sets Helmet security headers and hides X-Powered-By", async () => {
        const response = await request(app)
            .get("/nonexistent")
            .set("Host", HOST);

        expect(response.headers["x-powered-by"]).toBeUndefined();
        expect(response.headers["x-content-type-options"]).toBe("nosniff");
        expect(response.headers["x-frame-options"]).toBeDefined();
        expect(response.status).toBe(404);
    });

    it("rejects unauthorized Host headers", async () => {
        const response = await request(app)
            .get("/places")
            .set("Host", "evil.example.com");

        expect(response.status).toBe(403);
    });

    it("returns 400 on malformed JSON without leaking stack traces", async () => {
        const response = await request(app)
            .post("/auth/login")
            .set("Host", HOST)
            .set("Content-Type", "application/json")
            .send("{bad json");

        expect(response.status).toBe(400);
        expect(JSON.stringify(response.body)).not.toMatch(/at\s+\w+\s+\(/);
    });

    it("rejects oversized JSON payloads (> 10kb) with 413", async () => {
        const oversizedPayload = JSON.stringify({ data: "x".repeat(12_000) });

        const response = await request(app)
            .post("/auth/login")
            .set("Host", HOST)
            .set("Content-Type", "application/json")
            .send(oversizedPayload);

        expect(response.status).toBe(413);
    });

    it("blocks unauthenticated access to protected /favorites and /users/me endpoints", async () => {
        const favoritesResponse = await request(app)
            .get("/favorites")
            .set("Host", HOST);

        expect(favoritesResponse.status).toBe(401);

        const profileResponse = await request(app)
            .get("/users/me")
            .set("Host", HOST);

        expect(profileResponse.status).toBe(401);
    });

    it("handles /auth/refresh without cookie or with invalid refresh cookie without throwing 500", async () => {
        const missingCookieResponse = await request(app)
            .post("/auth/refresh")
            .set("Host", HOST);

        expect([400, 401, 403]).toContain(missingCookieResponse.status);

        const invalidCookieResponse = await request(app)
            .post("/auth/refresh")
            .set("Host", HOST)
            .set("Cookie", ["refreshToken=not-a-valid-jwt"]);

        expect([400, 401, 403]).toContain(invalidCookieResponse.status);
    });

    it("rejects invalid JWT Bearer tokens cleanly with 401", async () => {
        const invalidJwt = [
            Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url"),
            "invalid",
            "sig",
        ].join(".");

        const response = await request(app)
            .get("/users/me")
            .set("Host", HOST)
            .set("Authorization", `Bearer ${invalidJwt}`);

        expect(response.status).toBe(401);
    });
});
