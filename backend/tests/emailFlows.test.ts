import assert from "node:assert/strict";
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, it } from "vitest";
import type { Pool, PoolConnection } from "mysql2/promise";
import {
    resetEmailEncryptionConfigCache,
    validateEmailEncryptionConfig,
} from "../src/config/emailEncryption.js";
import {
    createEmailLookupHash,
    decryptEmail,
    encryptEmail,
} from "../src/services/emailCrypto.service.js";
import { runEmailMigration } from "../src/cli/migrateEmails.js";
import { runEmailKeyRotation } from "../src/cli/rotateEmailKeys.js";

const generateKey = () => crypto.randomBytes(32).toString("base64");

let keyV1 = "";
let keyV2 = "";
let blindKey = "";
let savedEnv: Record<string, string | undefined> = {};

function setEnv(values: Record<string, string | undefined>) {
    for (const [key, value] of Object.entries(values)) {
        if (value === undefined) {
            delete process.env[key];
        }

        if (value !== undefined) {
            process.env[key] = value;
        }
    }

    resetEmailEncryptionConfigCache();
}

beforeEach(() => {
    keyV1 = generateKey();
    keyV2 = generateKey();
    blindKey = generateKey();
    savedEnv = {
        EMAIL_ENCRYPTION_KEYS: process.env.EMAIL_ENCRYPTION_KEYS,
        EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION:
            process.env.EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION,
        EMAIL_BLIND_INDEX_KEY: process.env.EMAIL_BLIND_INDEX_KEY,
    };

    setEnv({
        EMAIL_ENCRYPTION_KEYS: `1:${keyV1}`,
        EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION: "1",
        EMAIL_BLIND_INDEX_KEY: blindKey,
    });

    validateEmailEncryptionConfig();
});

afterEach(() => {
    setEnv(savedEnv);
});

describe("InteractiveTravelMap flows, migration & rotation", () => {
    it("supports two-stage pending_email promotion with column AAD re-encryption", () => {
        const pending = encryptEmail("  New@Travel.Example ", {
            table: "users",
            column: "pending_email",
        });
        const pendingPlain = decryptEmail(pending, {
            table: "users",
            column: "pending_email",
        });
        const promoted = encryptEmail(pendingPlain, {
            table: "users",
            column: "email",
        });

        assert.equal(
            promoted.lookupHash,
            createEmailLookupHash("new@travel.example"),
        );
        assert.equal(promoted.nonce.equals(pending.nonce), false);
        assert.equal(
            decryptEmail(promoted, { table: "users", column: "email" }),
            "new@travel.example",
        );
    });

    it("detects duplicate normalized emails without logging plaintext", async () => {
        const connection = {
            execute: async (sql: string) => {
                const normalizedSql = sql.replace(/\s+/g, " ").trim();

                if (normalizedSql.includes("information_schema.COLUMNS")) {
                    return [[{ cnt: 1 }]];
                }

                if (
                    normalizedSql.includes(
                        "SELECT id, email FROM users ORDER BY id ASC",
                    )
                ) {
                    return [
                        [
                            { id: 1, email: "Dup@Travel.com" },
                            { id: 2, email: "  dup@travel.com " },
                        ],
                    ];
                }

                return [[]];
            },
            release: () => undefined,
        } as unknown as PoolConnection;
        const dbPool = {
            getConnection: async () => connection,
        } as unknown as Pool;

        await assert.rejects(
            () =>
                runEmailMigration(dbPool, {
                    dryRun: false,
                    finalize: false,
                    batchSize: 10,
                }),
            (error: unknown) => {
                assert.ok(error instanceof Error);
                assert.match(error.message, /duplicate/i);
                assert.equal(
                    error.message.toLowerCase().includes("dup@travel.com"),
                    false,
                );

                return true;
            },
        );
    });

    it("migrates, verifies, stays idempotent, and rotates keys v1 -> v2", async () => {
        const users: Record<number, Record<string, unknown>> = {
            1: {
                id: 1,
                email: "Alice@Travel.com",
                pending_email: "  Next@Travel.com ",
                email_ciphertext: null,
                email_nonce: null,
                email_auth_tag: null,
                email_key_version: null,
                email_lookup_hash: null,
                pending_email_ciphertext: null,
                pending_email_nonce: null,
                pending_email_auth_tag: null,
                pending_email_key_version: null,
                pending_email_lookup_hash: null,
            },
        };

        const connection = {
            beginTransaction: async () => undefined,
            commit: async () => undefined,
            rollback: async () => undefined,
            execute: async (sql: string, params: unknown[] = []) => {
                const normalizedSql = sql.replace(/\s+/g, " ").trim();

                if (normalizedSql.includes("information_schema.COLUMNS")) {
                    return [[{ cnt: 1 }]];
                }

                if (
                    normalizedSql.includes(
                        "SELECT id, email FROM users ORDER BY id ASC",
                    )
                ) {
                    return [Object.values(users)];
                }

                if (normalizedSql.includes("WHERE email_ciphertext IS NULL")) {
                    return [
                        Object.values(users).filter(
                            (row) => row.email_ciphertext === null,
                        ),
                    ];
                }

                if (
                    normalizedSql.includes("SET email_ciphertext = ?") &&
                    normalizedSql.includes("email_lookup_hash = ?")
                ) {
                    const row = users[params[5] as number];

                    if (!row) {
                        throw new Error("User not found");
                    }

                    row.email_ciphertext = params[0];
                    row.email_nonce = params[1];
                    row.email_auth_tag = params[2];
                    row.email_key_version = params[3];
                    row.email_lookup_hash = params[4];

                    return [{ affectedRows: 1 }];
                }

                if (
                    normalizedSql.includes(
                        "WHERE pending_email IS NOT NULL AND pending_email_ciphertext IS NULL",
                    )
                ) {
                    return [
                        Object.values(users).filter(
                            (row) =>
                                row.pending_email !== null &&
                                row.pending_email_ciphertext === null,
                        ),
                    ];
                }

                if (
                    normalizedSql.includes(
                        "SET pending_email_ciphertext = ?",
                    ) &&
                    normalizedSql.includes("pending_email_lookup_hash = ?")
                ) {
                    const row = users[params[5] as number];

                    if (!row) {
                        throw new Error("User not found");
                    }

                    row.pending_email_ciphertext = params[0];
                    row.pending_email_nonce = params[1];
                    row.pending_email_auth_tag = params[2];
                    row.pending_email_key_version = params[3];
                    row.pending_email_lookup_hash = params[4];

                    return [{ affectedRows: 1 }];
                }

                if (
                    normalizedSql.includes(
                        "pending_email_lookup_hash FROM users",
                    )
                ) {
                    return [Object.values(users)];
                }

                const isPending = normalizedSql.includes(
                    "pending_email_ciphertext",
                );
                const prefix = isPending ? "pending_email" : "email";

                if (normalizedSql.includes("AS ciphertext")) {
                    return [
                        Object.values(users)
                            .filter(
                                (row) =>
                                    row[`${prefix}_ciphertext`] !== null &&
                                    row[`${prefix}_key_version`] !== params[0],
                            )
                            .map((row) => ({
                                id: row.id,
                                ciphertext: row[`${prefix}_ciphertext`],
                                nonce: row[`${prefix}_nonce`],
                                auth_tag: row[`${prefix}_auth_tag`],
                                key_version: row[`${prefix}_key_version`],
                            })),
                    ];
                }

                if (normalizedSql.includes(`SET ${prefix}_ciphertext = ?`)) {
                    const row = users[params[4] as number];

                    if (!row) {
                        throw new Error("User not found");
                    }

                    row[`${prefix}_ciphertext`] = params[0];
                    row[`${prefix}_nonce`] = params[1];
                    row[`${prefix}_auth_tag`] = params[2];
                    row[`${prefix}_key_version`] = params[3];

                    return [{ affectedRows: 1 }];
                }

                throw new Error(`Unexpected SQL: ${sql}`);
            },
            release: () => undefined,
        } as unknown as PoolConnection;
        const dbPool = {
            getConnection: async () => connection,
        } as unknown as Pool;

        const firstMigration = await runEmailMigration(dbPool, {
            dryRun: false,
            finalize: false,
            batchSize: 10,
        });

        assert.equal(firstMigration.usersMigrated, 1);
        assert.equal(firstMigration.usersPendingMigrated, 1);
        assert.equal(firstMigration.usersVerified, 1);

        const secondMigration = await runEmailMigration(dbPool, {
            dryRun: false,
            finalize: false,
            batchSize: 10,
        });

        assert.equal(secondMigration.usersMigrated, 0);
        assert.equal(secondMigration.usersPendingMigrated, 0);

        setEnv({
            EMAIL_ENCRYPTION_KEYS: `1:${keyV1},2:${keyV2}`,
            EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION: "2",
            EMAIL_BLIND_INDEX_KEY: blindKey,
        });

        const rotationSummary = await runEmailKeyRotation(dbPool, {
            dryRun: false,
            batchSize: 10,
        });
        const migratedUser = users[1];

        assert.equal(rotationSummary.usersRotated, 1);
        assert.equal(rotationSummary.usersPendingRotated, 1);
        assert.ok(migratedUser);
        assert.equal(migratedUser.email_key_version, 2);
        assert.equal(migratedUser.pending_email_key_version, 2);
    });
});
