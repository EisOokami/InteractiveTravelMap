import { readFileSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import mysql from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pool } from "../../src/db/pool.js";
import {
    createEmailLookupHash,
    decryptEmail,
    encryptEmail,
} from "../../src/services/emailCrypto.service.js";
import { getPlaces } from "../../src/controllers/places.controller.js";
import { forgotPassword } from "../../src/controllers/auth.controller.js";
import { runEmailKeyRotation } from "../../src/cli/rotateEmailKeys.js";
import { resetEmailEncryptionConfigCache } from "../../src/config/emailEncryption.js";
import type { Request, Response } from "express";

function createMockResponse() {
    let statusCode = 200;
    let body: unknown;
    const response = {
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

beforeAll(async () => {
    const dbHost = process.env.DB_HOST || "127.0.0.1";
    const dbPort = Number(process.env.DB_PORT || 33307);
    const dbName = process.env.DB_NAME || "travelmap_test";

    let connection: mysql.Connection | undefined;

    for (let attempt = 0; attempt < 40; attempt++) {
        try {
            connection = await mysql.createConnection({
                host: dbHost,
                port: dbPort,
                user: process.env.DB_USER || "test",
                password: process.env.DB_PASSWORD || "test",
                database: dbName,
                multipleStatements: true,
            });

            break;
        } catch {
            await new Promise((resolve) => setTimeout(resolve, 500));
        }
    }

    if (!connection) {
        throw new Error(
            `MariaDB not reachable at ${dbHost}:${dbPort}/${dbName}`,
        );
    }

    const sqlPath = path.join(process.cwd(), "database/database.sql");
    let schema = readFileSync(sqlPath, "utf8");

    schema = schema
        .replace(/CREATE DATABASE IF NOT EXISTS `interactive_travel_map`;/i, "")
        .replace(/USE `interactive_travel_map`;/i, "");

    await connection.query(schema);

    await connection.end();
});

afterAll(async () => {
    await pool.end();
});

describe("InteractiveTravelMap live MariaDB 11.8 integration", () => {
    it("enforces UNIQUE email_lookup_hash on users with binary AES-256-GCM columns", async () => {
        const email = `uniq-${crypto.randomUUID()}@travel.test`;
        const firstEncrypted = encryptEmail(email, {
            table: "users",
            column: "email",
        });
        const secondEncrypted = encryptEmail(email.toUpperCase(), {
            table: "users",
            column: "email",
        });

        expect(firstEncrypted.nonce.equals(secondEncrypted.nonce)).toBe(false);
        expect(firstEncrypted.lookupHash).toBe(secondEncrypted.lookupHash);

        await pool.execute(
            `
                INSERT INTO users
                    (
                        username,
                        email_ciphertext,
                        email_nonce,
                        email_auth_tag,
                        email_key_version,
                        email_lookup_hash,
                        terms_version,
                        privacy_version
                    )
                VALUES (?, ?, ?, ?, ?, ?, '2026-01', '2026-01')
            `,
            [
                `u-${crypto.randomBytes(4).toString("hex")}`,
                firstEncrypted.ciphertext,
                firstEncrypted.nonce,
                firstEncrypted.authTag,
                firstEncrypted.keyVersion,
                firstEncrypted.lookupHash,
            ],
        );

        await expect(
            pool.execute(
                `
                    INSERT INTO users
                        (
                            username,
                            email_ciphertext,
                            email_nonce,
                            email_auth_tag,
                            email_key_version,
                            email_lookup_hash,
                            terms_version,
                            privacy_version
                        )
                    VALUES (?, ?, ?, ?, ?, ?, '2026-01', '2026-01')
                `,
                [
                    `u-${crypto.randomBytes(4).toString("hex")}`,
                    secondEncrypted.ciphertext,
                    secondEncrypted.nonce,
                    secondEncrypted.authTag,
                    secondEncrypted.keyVersion,
                    secondEncrypted.lookupHash,
                ],
            ),
        ).rejects.toThrow();
    });

    it("filters places accurately by parking=0 and wifi=1 on live MariaDB", async () => {
        const suffix = crypto.randomBytes(4).toString("hex");
        const [firstPlaceResult] = await pool.execute<mysql.ResultSetHeader>(
            `
                INSERT INTO places
                    (
                        name,
                        category,
                        address,
                        location,
                        price,
                        img,
                        average_visit_duration,
                        description_full,
                        description_short,
                        rating,
                        x,
                        y
                    )
                VALUES (?, 'Cafe', 'Addr 1', 'Krakow', 15.00, '/img1.png', 45, 'Full 1', 'Short 1', 4.5, 50.06, 19.94)
            `,
            [`NoParkWifi-${suffix}`],
        );
        const [secondPlaceResult] = await pool.execute<mysql.ResultSetHeader>(
            `
                INSERT INTO places
                    (
                        name,
                        category,
                        address,
                        location,
                        price,
                        img,
                        average_visit_duration,
                        description_full,
                        description_short,
                        rating,
                        x,
                        y
                    )
                VALUES (?, 'Cafe', 'Addr 2', 'Krakow', 25.00, '/img2.png', 60, 'Full 2', 'Short 2', 4.8, 50.07, 19.95)
            `,
            [`ParkWifi-${suffix}`],
        );

        await pool.execute(
            `
                INSERT INTO facilities
                    (
                        place_id,
                        parking,
                        pet_friendly,
                        wheelchair_access,
                        wifi
                    )
                VALUES (?, 0, 1, 1, 1), (?, 1, 0, 0, 1)
            `,
            [firstPlaceResult.insertId, secondPlaceResult.insertId],
        );

        await pool.execute(
            `
                INSERT INTO working_hours (place_id, day, hours)
                VALUES (?, 'mon', '09:00-18:00'), (?, 'mon', '09:00-18:00')
            `,
            [firstPlaceResult.insertId, secondPlaceResult.insertId],
        );

        const response = createMockResponse();

        await getPlaces(
            {
                query: { name: suffix, parking: "0", wifi: "1" },
                log: { error: vi.fn() },
            } as unknown as Request,
            response,
        );

        expect(response.statusCode).toBe(200);
        expect(response.body.length).toBe(1);
        expect(response.body[0].id).toBe(firstPlaceResult.insertId);
        expect(response.body[0].facilities.parking).toBe(false);
        expect(response.body[0].facilities.wifi).toBe(true);
    });

    it("enforces favorites FK and returns generic 200 on forgotPassword for unknown email", async () => {
        await expect(
            pool.execute(
                `
                    INSERT INTO favorites (place_id, user_id)
                    VALUES (999999, 999999)
                `,
            ),
        ).rejects.toThrow();

        const response = createMockResponse();

        await forgotPassword(
            {
                body: { email: `missing-${crypto.randomUUID()}@travel.test` },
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
        expect(response.body.status).toBe("message");
    });

    it("rotates encrypted user email keys v1 -> v2 on live MariaDB and preserves lookup hash", async () => {
        const email = `rot-${crypto.randomUUID()}@travel.test`;
        const encryptedEmail = encryptEmail(email, {
            table: "users",
            column: "email",
        });
        const [insertResult] = await pool.execute<mysql.ResultSetHeader>(
            `
                INSERT INTO users
                    (
                        username,
                        email_ciphertext,
                        email_nonce,
                        email_auth_tag,
                        email_key_version,
                        email_lookup_hash,
                        terms_version,
                        privacy_version
                    )
                VALUES (?, ?, ?, ?, ?, ?, '2026-01', '2026-01')
            `,
            [
                `rot-${crypto.randomBytes(4).toString("hex")}`,
                encryptedEmail.ciphertext,
                encryptedEmail.nonce,
                encryptedEmail.authTag,
                encryptedEmail.keyVersion,
                encryptedEmail.lookupHash,
            ],
        );

        const originalKeys = process.env.EMAIL_ENCRYPTION_KEYS;
        const originalActiveVersion =
            process.env.EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION;

        expect(originalKeys).toBeDefined();
        expect(originalActiveVersion).toBeDefined();

        if (!originalKeys || !originalActiveVersion) {
            return;
        }

        const keyV2 = crypto.randomBytes(32).toString("base64");

        try {
            process.env.EMAIL_ENCRYPTION_KEYS = `${originalKeys},2:${keyV2}`;
            process.env.EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION = "2";
            resetEmailEncryptionConfigCache();

            const summary = await runEmailKeyRotation(pool, {
                dryRun: false,
                batchSize: 50,
            });

            expect(summary.targetKeyVersion).toBe(2);
            expect(summary.usersRotated).toBeGreaterThanOrEqual(1);

            const [rows] = await pool.execute<mysql.RowDataPacket[]>(
                `
                    SELECT
                        email_ciphertext,
                        email_nonce,
                        email_auth_tag,
                        email_key_version,
                        email_lookup_hash
                    FROM users
                    WHERE id = ?
                `,
                [insertResult.insertId],
            );
            const row = rows[0];

            expect(row).toBeDefined();

            if (!row) {
                return;
            }

            expect(row.email_key_version).toBe(2);
            expect(row.email_lookup_hash).toBe(createEmailLookupHash(email));
            expect(
                decryptEmail(
                    {
                        ciphertext: row.email_ciphertext,
                        nonce: row.email_nonce,
                        authTag: row.email_auth_tag,
                        keyVersion: row.email_key_version,
                    },
                    { table: "users", column: "email" },
                ),
            ).toBe(email);
        } finally {
            process.env.EMAIL_ENCRYPTION_KEYS = originalKeys;
            process.env.EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION =
                originalActiveVersion;
            resetEmailEncryptionConfigCache();
        }
    });
});
