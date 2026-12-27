import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { tripAnalysisRequestSchema } from "../../src/validation/validation.js";
import {
    decryptEmail,
    encryptEmail,
    normalizeEmail,
} from "../../src/services/emailCrypto.service.js";

describe("InteractiveTravelMap property-based invariants (fast-check)", () => {
    it("accepts all valid WGS84 coordinates and rejects out-of-bounds latitudes/longitudes", () => {
        fc.assert(
            fc.property(
                fc.double({
                    min: -90,
                    max: 90,
                    noNaN: true,
                    noDefaultInfinity: true,
                }),
                fc.double({
                    min: -180,
                    max: 180,
                    noNaN: true,
                    noDefaultInfinity: true,
                }),
                (latitude, longitude) => {
                    const parsed = tripAnalysisRequestSchema.parse({
                        day: "2026-08-01",
                        travelMode: "driving",
                        places: [{ id: 1, name: "Point", latitude, longitude }],
                    });
                    const firstPlace = parsed.places[0];

                    expect(firstPlace).toBeDefined();
                    expect(firstPlace.latitude).toBe(latitude);
                    expect(firstPlace.longitude).toBe(longitude);
                },
            ),
            { numRuns: 150 },
        );

        fc.assert(
            fc.property(
                fc.oneof(
                    fc.double({
                        min: 90.0001,
                        max: 1000,
                        noNaN: true,
                        noDefaultInfinity: true,
                    }),
                    fc.double({
                        min: -1000,
                        max: -90.0001,
                        noNaN: true,
                        noDefaultInfinity: true,
                    }),
                ),
                (invalidLatitude) => {
                    expect(() =>
                        tripAnalysisRequestSchema.parse({
                            day: "2026-08-01",
                            travelMode: "walking",
                            places: [
                                {
                                    id: 1,
                                    name: "Bad",
                                    latitude: invalidLatitude,
                                    longitude: 0,
                                },
                            ],
                        }),
                    ).toThrow();
                },
            ),
            { numRuns: 50 },
        );
    });

    it("round-trips binary AES-256-GCM email encryption for arbitrary normalized emails", () => {
        const emailContext = { table: "users", column: "email" } as const;

        fc.assert(
            fc.property(
                fc
                    .tuple(
                        fc.stringMatching(/^[a-zA-Z0-9._+-]{1,25}$/),
                        fc.stringMatching(/^[a-zA-Z0-9-]{1,20}$/),
                        fc.constantFrom("com", "org", "pl", "ua", "io"),
                    )
                    .map(
                        ([local, domain, tld]) =>
                            `  ${local}@${domain}.${tld}  `,
                    ),
                (rawEmail) => {
                    const encryptedEmail = encryptEmail(rawEmail, emailContext);

                    expect(decryptEmail(encryptedEmail, emailContext)).toBe(
                        normalizeEmail(rawEmail),
                    );
                    expect(encryptedEmail.nonce.length).toBe(12);
                    expect(encryptedEmail.authTag.length).toBe(16);
                },
            ),
            { numRuns: 100 },
        );
    });
});
