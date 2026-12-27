import dotenv from "dotenv";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { validateEmailEncryptionConfig } from "../config/emailEncryption.js";
import { pool } from "../db/pool.js";
import {
    decryptEmail,
    encryptEmail,
    type EmailCryptoContext,
} from "../services/emailCrypto.service.js";

dotenv.config({ quiet: true });

interface RotationOptions {
    dryRun: boolean;
    batchSize: number;
}

export interface RotationSummary {
    targetKeyVersion: number;
    usersRotated: number;
    usersPendingRotated: number;
}

function parseOptions(argv: string[]): RotationOptions {
    const dryRun = argv.includes("--dry-run");
    const batchArg = argv.find((arg) => arg.startsWith("--batch-size="));
    const batchSize = batchArg ? Number(batchArg.split("=")[1]) : 100;

    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 5000) {
        throw new Error("--batch-size must be an integer between 1 and 5000");
    }

    return { dryRun, batchSize };
}

async function rotateColumn(
    dbPool: Pool,
    context: EmailCryptoContext,
    prefix: "email" | "pending_email",
    activeKeyVersion: number,
    options: RotationOptions,
): Promise<number> {
    const connection = await dbPool.getConnection();
    let rotated = 0;

    try {
        const ciphertextColumn = `${prefix}_ciphertext`;
        const nonceColumn = `${prefix}_nonce`;
        const authTagColumn = `${prefix}_auth_tag`;
        const keyVersionColumn = `${prefix}_key_version`;

        if (options.dryRun) {
            const [rows] = await connection.execute<
                (RowDataPacket & { cnt: number })[]
            >(
                `
                    SELECT COUNT(*) AS cnt
                    FROM users
                    WHERE ${ciphertextColumn} IS NOT NULL
                        AND ${keyVersionColumn} <> ?
                `,
                [activeKeyVersion],
            );

            return Number(rows[0].cnt ?? 0);
        }

        while (true) {
            const [rows] = await connection.execute<
                (RowDataPacket & {
                    id: number;
                    ciphertext: Buffer;
                    nonce: Buffer;
                    auth_tag: Buffer;
                    key_version: number;
                })[]
            >(
                `
                    SELECT
                        id,
                        ${ciphertextColumn} AS ciphertext,
                        ${nonceColumn} AS nonce,
                        ${authTagColumn} AS auth_tag,
                        ${keyVersionColumn} AS key_version
                    FROM users
                    WHERE ${ciphertextColumn} IS NOT NULL
                        AND ${keyVersionColumn} <> ?
                    ORDER BY id ASC
                    LIMIT ?
                `,
                [activeKeyVersion, options.batchSize],
            );

            if (rows.length === 0) {
                break;
            }

            await connection.beginTransaction();

            try {
                for (const row of rows) {
                    const plaintext = decryptEmail(
                        {
                            ciphertext: row.ciphertext,
                            nonce: row.nonce,
                            authTag: row.auth_tag,
                            keyVersion: row.key_version,
                        },
                        context,
                    );
                    const reEncrypted = encryptEmail(plaintext, context);
                    const verifyPlaintext = decryptEmail(reEncrypted, context);

                    if (verifyPlaintext !== plaintext) {
                        throw new Error(
                            `Re-encryption verification failed for users.${context.column} id=${row.id}`,
                        );
                    }

                    await connection.execute(
                        `
                            UPDATE users
                            SET ${ciphertextColumn} = ?,
                                ${nonceColumn} = ?,
                                ${authTagColumn} = ?,
                                ${keyVersionColumn} = ?
                            WHERE id = ?
                                AND ${keyVersionColumn} = ?
                        `,
                        [
                            reEncrypted.ciphertext,
                            reEncrypted.nonce,
                            reEncrypted.authTag,
                            reEncrypted.keyVersion,
                            row.id,
                            row.key_version,
                        ],
                    );

                    rotated++;
                }

                await connection.commit();
            } catch (error) {
                await connection.rollback();

                throw error;
            }
        }

        return rotated;
    } finally {
        connection.release();
    }
}

export async function runEmailKeyRotation(
    dbPool: Pool,
    options: RotationOptions,
): Promise<RotationSummary> {
    const config = validateEmailEncryptionConfig();

    const [usersRotated, usersPendingRotated] = await Promise.all([
        rotateColumn(
            dbPool,
            { table: "users", column: "email" },
            "email",
            config.activeKeyVersion,
            options,
        ),
        rotateColumn(
            dbPool,
            { table: "users", column: "pending_email" },
            "pending_email",
            config.activeKeyVersion,
            options,
        ),
    ]);

    return {
        targetKeyVersion: config.activeKeyVersion,
        usersRotated,
        usersPendingRotated,
    };
}

if (
    process.argv[1] !== undefined &&
    import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"))
) {
    try {
        const options = parseOptions(process.argv.slice(2));
        const summary = await runEmailKeyRotation(pool, options);

        console.log(JSON.stringify({ status: "ok", ...summary }));
    } catch (error) {
        console.error(
            error instanceof Error ? error.message : "Key rotation failed",
        );

        process.exitCode = 1;
    } finally {
        await pool.end();
    }
}
