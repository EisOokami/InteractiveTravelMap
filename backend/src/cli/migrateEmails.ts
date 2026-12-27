import dotenv from "dotenv";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { validateEmailEncryptionConfig } from "../config/emailEncryption.js";
import { pool } from "../db/pool.js";
import {
    createEmailLookupHash,
    decryptEmail,
    decryptOptionalEmail,
    encryptEmail,
    normalizeEmail,
} from "../services/emailCrypto.service.js";

dotenv.config({ quiet: true });

interface MigrationOptions {
    dryRun: boolean;
    finalize: boolean;
    batchSize: number;
}

export interface MigrationSummary {
    alreadyFinalized: boolean;
    usersMigrated: number;
    usersPendingMigrated: number;
    usersVerified: number;
    finalized: boolean;
}

function parseOptions(argv: string[]): MigrationOptions {
    const dryRun = argv.includes("--dry-run");
    const finalize = argv.includes("--finalize");
    const batchArg = argv.find((arg) => arg.startsWith("--batch-size="));
    const batchSize = batchArg ? Number(batchArg.split("=")[1]) : 100;

    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 5000) {
        throw new Error("--batch-size must be an integer between 1 and 5000");
    }

    if (dryRun && finalize) {
        throw new Error("Cannot combine --dry-run and --finalize");
    }

    return { dryRun, finalize, batchSize };
}

async function hasColumn(
    connection: PoolConnection,
    table: string,
    column: string,
): Promise<boolean> {
    const [rows] = await connection.execute<
        (RowDataPacket & { cnt: number })[]
    >(
        `
            SELECT COUNT(*) AS cnt
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
                AND TABLE_NAME = ?
                AND COLUMN_NAME = ?
        `,
        [table, column],
    );

    return Number(rows[0].cnt ?? 0) > 0;
}

async function detectDuplicates(
    connection: PoolConnection,
): Promise<number[][]> {
    const [rows] = await connection.execute<
        (RowDataPacket & { id: number; email: string })[]
    >(
        `
            SELECT id, email
            FROM users
            ORDER BY id ASC
        `,
    );

    const byHash = new Map<string, number[]>();

    for (const row of rows) {
        const hash = createEmailLookupHash(normalizeEmail(row.email));
        const ids = byHash.get(hash) ?? [];

        ids.push(row.id);
        byHash.set(hash, ids);
    }

    const duplicates: number[][] = [];

    for (const ids of byHash.values()) {
        if (ids.length > 1) {
            duplicates.push(ids);
        }
    }

    return duplicates;
}

export async function runEmailMigration(
    dbPool: Pool,
    options: MigrationOptions,
): Promise<MigrationSummary> {
    validateEmailEncryptionConfig();

    const summary: MigrationSummary = {
        alreadyFinalized: false,
        usersMigrated: 0,
        usersPendingMigrated: 0,
        usersVerified: 0,
        finalized: false,
    };

    const connection = await dbPool.getConnection();

    try {
        const [hasEmail, hasPendingEmail, hasCipher, hasLookupHash] =
            await Promise.all([
                hasColumn(connection, "users", "email"),
                hasColumn(connection, "users", "pending_email"),
                hasColumn(connection, "users", "email_ciphertext"),
                hasColumn(connection, "users", "email_lookup_hash"),
            ]);

        if (!hasEmail && !hasPendingEmail) {
            summary.alreadyFinalized = true;

            return summary;
        }

        if (!hasCipher || !hasLookupHash) {
            throw new Error(
                "Encrypted email columns are missing. Apply database/migrations/0001_add_email_encryption_columns.sql first.",
            );
        }

        if (hasEmail) {
            const duplicates = await detectDuplicates(connection);

            if (duplicates.length > 0) {
                throw new Error(
                    `Aborting migration: found ${duplicates.length} normalized duplicate email group(s) in users (ids: ${duplicates.map((ids) => ids.join("/")).join(", ")})`,
                );
            }
        }

        if (options.dryRun) {
            const [userRows] = await connection.execute<
                (RowDataPacket & { cnt: number })[]
            >(
                `
                    SELECT COUNT(*) AS cnt
                    FROM users
                    WHERE email_ciphertext IS NULL
                `,
            );

            const [pendingRows] = hasPendingEmail
                ? await connection.execute<(RowDataPacket & { cnt: number })[]>(
                      `
                          SELECT COUNT(*) AS cnt
                          FROM users
                          WHERE pending_email IS NOT NULL
                              AND pending_email_ciphertext IS NULL
                      `,
                  )
                : [[{ cnt: 0 }]];

            summary.usersMigrated = Number(userRows[0].cnt ?? 0);
            summary.usersPendingMigrated = Number(pendingRows[0].cnt ?? 0);

            return summary;
        }

        if (hasEmail) {
            while (true) {
                const [rows] = await connection.execute<
                    (RowDataPacket & { id: number; email: string })[]
                >(
                    `
                        SELECT id, email
                        FROM users
                        WHERE email_ciphertext IS NULL
                        ORDER BY id ASC
                        LIMIT ?
                    `,
                    [options.batchSize],
                );

                if (rows.length === 0) {
                    break;
                }

                await connection.beginTransaction();

                try {
                    for (const row of rows) {
                        const encryptedEmail = encryptEmail(row.email, {
                            table: "users",
                            column: "email",
                        });

                        await connection.execute(
                            `
                                UPDATE users
                                SET email_ciphertext = ?,
                                    email_nonce = ?,
                                    email_auth_tag = ?,
                                    email_key_version = ?,
                                    email_lookup_hash = ?
                                WHERE id = ?
                            `,
                            [
                                encryptedEmail.ciphertext,
                                encryptedEmail.nonce,
                                encryptedEmail.authTag,
                                encryptedEmail.keyVersion,
                                encryptedEmail.lookupHash,
                                row.id,
                            ],
                        );

                        summary.usersMigrated++;
                    }

                    await connection.commit();
                } catch (error) {
                    await connection.rollback();

                    throw error;
                }
            }
        }

        if (hasPendingEmail) {
            while (true) {
                const [rows] = await connection.execute<
                    (RowDataPacket & { id: number; pending_email: string })[]
                >(
                    `
                        SELECT id, pending_email
                        FROM users
                        WHERE pending_email IS NOT NULL
                            AND pending_email_ciphertext IS NULL
                        ORDER BY id ASC
                        LIMIT ?
                    `,
                    [options.batchSize],
                );

                if (rows.length === 0) {
                    break;
                }

                await connection.beginTransaction();

                try {
                    for (const row of rows) {
                        const encryptedEmail = encryptEmail(row.pending_email, {
                            table: "users",
                            column: "pending_email",
                        });

                        await connection.execute(
                            `
                                UPDATE users
                                SET pending_email_ciphertext = ?,
                                    pending_email_nonce = ?,
                                    pending_email_auth_tag = ?,
                                    pending_email_key_version = ?,
                                    pending_email_lookup_hash = ?
                                WHERE id = ?
                            `,
                            [
                                encryptedEmail.ciphertext,
                                encryptedEmail.nonce,
                                encryptedEmail.authTag,
                                encryptedEmail.keyVersion,
                                encryptedEmail.lookupHash,
                                row.id,
                            ],
                        );

                        summary.usersPendingMigrated++;
                    }

                    await connection.commit();
                } catch (error) {
                    await connection.rollback();

                    throw error;
                }
            }
        }

        if (hasEmail) {
            const [rows] = await connection.execute<
                (RowDataPacket & {
                    id: number;
                    email: string;
                    email_ciphertext: Buffer;
                    email_nonce: Buffer;
                    email_auth_tag: Buffer;
                    email_key_version: number;
                    email_lookup_hash: string;
                    pending_email: string | null;
                    pending_email_ciphertext: Buffer | null;
                    pending_email_nonce: Buffer | null;
                    pending_email_auth_tag: Buffer | null;
                    pending_email_key_version: number | null;
                    pending_email_lookup_hash: string | null;
                })[]
            >(
                `
                    SELECT
                        id,
                        email,
                        email_ciphertext,
                        email_nonce,
                        email_auth_tag,
                        email_key_version,
                        email_lookup_hash,
                        ${hasPendingEmail ? "pending_email" : "NULL AS pending_email"},
                        pending_email_ciphertext,
                        pending_email_nonce,
                        pending_email_auth_tag,
                        pending_email_key_version,
                        pending_email_lookup_hash
                    FROM users
                `,
            );

            for (const row of rows) {
                const expected = normalizeEmail(row.email);
                const decrypted = decryptEmail(
                    {
                        ciphertext: row.email_ciphertext,
                        nonce: row.email_nonce,
                        authTag: row.email_auth_tag,
                        keyVersion: row.email_key_version,
                    },
                    { table: "users", column: "email" },
                );

                if (
                    decrypted !== expected ||
                    row.email_lookup_hash !== createEmailLookupHash(expected)
                ) {
                    throw new Error(
                        `Verification failed for users row id=${row.id}`,
                    );
                }

                if (row.pending_email !== null) {
                    const expectedPending = normalizeEmail(row.pending_email);
                    const decryptedPending = decryptOptionalEmail(
                        {
                            ciphertext: row.pending_email_ciphertext,
                            nonce: row.pending_email_nonce,
                            authTag: row.pending_email_auth_tag,
                            keyVersion: row.pending_email_key_version,
                        },
                        { table: "users", column: "pending_email" },
                    );

                    if (
                        decryptedPending !== expectedPending ||
                        row.pending_email_lookup_hash !==
                            createEmailLookupHash(expectedPending)
                    ) {
                        throw new Error(
                            `Pending email verification failed for users row id=${row.id}`,
                        );
                    }
                }

                summary.usersVerified++;
            }
        }

        if (options.finalize) {
            await connection.execute(`
                ALTER TABLE users
                  MODIFY COLUMN email_ciphertext varbinary(1024) NOT NULL,
                  MODIFY COLUMN email_nonce binary(12) NOT NULL,
                  MODIFY COLUMN email_auth_tag binary(16) NOT NULL,
                  MODIFY COLUMN email_key_version smallint(5) unsigned NOT NULL,
                  MODIFY COLUMN email_lookup_hash char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
            `);

            await connection.execute(`
                ALTER TABLE users
                  ADD UNIQUE KEY uq_users_email_lookup_hash (email_lookup_hash)
            `);

            await connection.execute(`
                ALTER TABLE users
                  DROP INDEX email,
                  DROP COLUMN email,
                  DROP COLUMN pending_email
            `);

            summary.finalized = true;
        }

        return summary;
    } finally {
        connection.release();
    }
}

if (
    process.argv[1] !== undefined &&
    import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"))
) {
    try {
        const options = parseOptions(process.argv.slice(2));
        const summary = await runEmailMigration(pool, options);

        console.log(JSON.stringify({ status: "ok", ...summary }));
    } catch (error) {
        console.error(
            error instanceof Error ? error.message : "Email migration failed",
        );

        process.exitCode = 1;
    } finally {
        await pool.end();
    }
}
