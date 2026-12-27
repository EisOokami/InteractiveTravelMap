import crypto from "node:crypto";
import { getEmailEncryptionConfig } from "../config/emailEncryption.js";

export interface EmailCryptoContext {
    readonly table: "users";
    readonly column: "email" | "pending_email";
}

export interface EncryptedEmailRecord {
    readonly ciphertext: Buffer;
    readonly nonce: Buffer;
    readonly authTag: Buffer;
    readonly keyVersion: number;
    readonly lookupHash: string;
}

export interface StoredEncryptedEmail {
    readonly ciphertext: Buffer;
    readonly nonce: Buffer;
    readonly authTag: Buffer;
    readonly keyVersion: number;
}

export interface NullableStoredEncryptedEmail {
    readonly ciphertext: Buffer | null;
    readonly nonce: Buffer | null;
    readonly authTag: Buffer | null;
    readonly keyVersion: number | null;
}

export class EmailCryptoError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "EmailCryptoError";
    }
}

function buildAad(context: EmailCryptoContext, keyVersion: number): Buffer {
    return Buffer.from(
        `travelmap:${context.table}:${context.column}:v${keyVersion}`,
        "utf8",
    );
}

function assertBuffer(value: unknown, expectedLength?: number): Buffer {
    if (!Buffer.isBuffer(value) || value.length === 0) {
        throw new EmailCryptoError("Malformed encrypted email payload");
    }

    if (expectedLength !== undefined && value.length !== expectedLength) {
        throw new EmailCryptoError("Malformed encrypted email payload");
    }

    return value;
}

export function normalizeEmail(email: string): string {
    if (typeof email !== "string") {
        throw new EmailCryptoError("Invalid email value");
    }

    const normalized = email.trim().toLowerCase();

    if (!normalized) {
        throw new EmailCryptoError("Email value must not be empty");
    }

    return normalized;
}

export function createEmailLookupHash(email: string): string {
    const normalized = normalizeEmail(email);
    const { blindIndexKey } = getEmailEncryptionConfig();

    return crypto
        .createHmac("sha256", blindIndexKey)
        .update(normalized, "utf8")
        .digest("hex");
}

export function timingSafeEqualHash(
    firstHash: string,
    secondHash: string,
): boolean {
    if (
        !/^[0-9a-f]{64}$/.test(firstHash) ||
        !/^[0-9a-f]{64}$/.test(secondHash)
    ) {
        return false;
    }

    return crypto.timingSafeEqual(
        Buffer.from(firstHash, "hex"),
        Buffer.from(secondHash, "hex"),
    );
}

export function encryptEmail(
    email: string,
    context: EmailCryptoContext,
): EncryptedEmailRecord {
    const normalized = normalizeEmail(email);
    const config = getEmailEncryptionConfig();
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(
        "aes-256-gcm",
        config.activeKey,
        nonce,
        {
            authTagLength: 16,
        },
    );

    cipher.setAAD(buildAad(context, config.activeKeyVersion));

    const ciphertext = Buffer.concat([
        cipher.update(normalized, "utf8"),
        cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();

    if (authTag.length !== 16) {
        throw new EmailCryptoError("Failed to generate authentication tag");
    }

    return {
        ciphertext,
        nonce,
        authTag,
        keyVersion: config.activeKeyVersion,
        lookupHash: createEmailLookupHash(normalized),
    };
}

export function decryptEmail(
    encrypted: StoredEncryptedEmail,
    context: EmailCryptoContext,
): string {
    if (
        !encrypted ||
        typeof encrypted.keyVersion !== "number" ||
        !Number.isInteger(encrypted.keyVersion) ||
        encrypted.keyVersion < 1
    ) {
        throw new EmailCryptoError("Invalid encrypted email metadata");
    }

    const config = getEmailEncryptionConfig();
    const key = config.keys.get(encrypted.keyVersion);

    if (!key) {
        throw new EmailCryptoError("Unknown email encryption key version");
    }

    const nonce = assertBuffer(encrypted.nonce, 12);
    const authTag = assertBuffer(encrypted.authTag, 16);
    const ciphertext = assertBuffer(encrypted.ciphertext);

    try {
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce, {
            authTagLength: 16,
        });

        decipher.setAAD(buildAad(context, encrypted.keyVersion));
        decipher.setAuthTag(authTag);

        const plaintext = Buffer.concat([
            decipher.update(ciphertext),
            decipher.final(),
        ]).toString("utf8");

        if (!plaintext) {
            throw new EmailCryptoError("Decrypted email is empty");
        }

        return plaintext;
    } catch (error) {
        if (error instanceof EmailCryptoError) {
            throw error;
        }

        throw new EmailCryptoError("Failed to decrypt email");
    }
}

export function decryptOptionalEmail(
    encrypted: NullableStoredEncryptedEmail,
    context: EmailCryptoContext,
): string | null {
    const values = [
        encrypted.ciphertext,
        encrypted.nonce,
        encrypted.authTag,
        encrypted.keyVersion,
    ];
    const presentCount = values.filter(
        (value) => value !== null && value !== undefined,
    ).length;

    if (presentCount === 0) {
        return null;
    }

    if (
        presentCount !== 4 ||
        encrypted.ciphertext === null ||
        encrypted.nonce === null ||
        encrypted.authTag === null ||
        encrypted.keyVersion === null
    ) {
        throw new EmailCryptoError("Incomplete encrypted email record");
    }

    return decryptEmail(
        {
            ciphertext: encrypted.ciphertext,
            nonce: encrypted.nonce,
            authTag: encrypted.authTag,
            keyVersion: encrypted.keyVersion,
        },
        context,
    );
}
