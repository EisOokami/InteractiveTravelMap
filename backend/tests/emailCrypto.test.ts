import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";
import {
    loadEmailEncryptionConfig,
    resetEmailEncryptionConfigCache,
    validateEmailEncryptionConfig,
} from "../src/config/emailEncryption.js";
import {
    EmailCryptoError,
    createEmailLookupHash,
    decryptEmail,
    decryptOptionalEmail,
    encryptEmail,
    normalizeEmail,
    timingSafeEqualHash,
} from "../src/services/emailCrypto.service.js";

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
        EMAIL_ENCRYPTION_KEYS_FILE: process.env.EMAIL_ENCRYPTION_KEYS_FILE,
        EMAIL_BLIND_INDEX_KEY_FILE: process.env.EMAIL_BLIND_INDEX_KEY_FILE,
    };

    setEnv({
        EMAIL_ENCRYPTION_KEYS: `1:${keyV1}`,
        EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION: "1",
        EMAIL_BLIND_INDEX_KEY: blindKey,
        EMAIL_ENCRYPTION_KEYS_FILE: undefined,
        EMAIL_BLIND_INDEX_KEY_FILE: undefined,
    });

    validateEmailEncryptionConfig();
});

afterEach(() => {
    setEnv(savedEnv);
});

describe("InteractiveTravelMap email cryptography", () => {
    it("round-trips binary Buffer AES-256-GCM encryption and normalization", () => {
        const emailContext = { table: "users", column: "email" } as const;
        const encrypted = encryptEmail(
            "  Traveler.One+Trip@Example.COM ",
            emailContext,
        );

        assert.ok(Buffer.isBuffer(encrypted.ciphertext));
        assert.equal(encrypted.nonce.length, 12);
        assert.equal(encrypted.authTag.length, 16);
        assert.equal(encrypted.keyVersion, 1);
        assert.match(encrypted.lookupHash, /^[0-9a-f]{64}$/);
        assert.equal(
            decryptEmail(encrypted, emailContext),
            "traveler.one+trip@example.com",
        );
    });

    it("produces different ciphertext and nonce on repeated encryptions", () => {
        const emailContext = { table: "users", column: "email" } as const;
        const first = encryptEmail("trip@example.com", emailContext);
        const second = encryptEmail("trip@example.com", emailContext);

        assert.equal(first.nonce.equals(second.nonce), false);
        assert.equal(first.ciphertext.equals(second.ciphertext), false);
        assert.equal(first.lookupHash, second.lookupHash);
    });

    it("rejects tampered ciphertext, authTag, nonce, or AAD context", () => {
        const emailContext = { table: "users", column: "email" } as const;
        const encrypted = encryptEmail("trip@example.com", emailContext);

        const tamperedCiphertext = Buffer.from(encrypted.ciphertext);

        tamperedCiphertext[0] = (tamperedCiphertext[0] ?? 0) ^ 0x01;

        assert.throws(
            () =>
                decryptEmail(
                    { ...encrypted, ciphertext: tamperedCiphertext },
                    emailContext,
                ),
            EmailCryptoError,
        );

        const tamperedAuthTag = Buffer.from(encrypted.authTag);

        tamperedAuthTag[0] = (tamperedAuthTag[0] ?? 0) ^ 0x01;

        assert.throws(
            () =>
                decryptEmail(
                    { ...encrypted, authTag: tamperedAuthTag },
                    emailContext,
                ),
            EmailCryptoError,
        );

        const tamperedNonce = Buffer.from(encrypted.nonce);

        tamperedNonce[0] = (tamperedNonce[0] ?? 0) ^ 0x01;

        assert.throws(
            () =>
                decryptEmail(
                    { ...encrypted, nonce: tamperedNonce },
                    emailContext,
                ),
            EmailCryptoError,
        );

        assert.throws(
            () =>
                decryptEmail(encrypted, {
                    table: "users",
                    column: "pending_email",
                }),
            EmailCryptoError,
        );
    });

    it("rejects decryption with wrong key or malformed buffers", () => {
        const emailContext = { table: "users", column: "email" } as const;
        const encrypted = encryptEmail("secret@example.com", emailContext);

        setEnv({
            EMAIL_ENCRYPTION_KEYS: `1:${generateKey()}`,
            EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION: "1",
            EMAIL_BLIND_INDEX_KEY: blindKey,
        });

        assert.throws(
            () => decryptEmail(encrypted, emailContext),
            EmailCryptoError,
        );

        assert.equal(
            decryptOptionalEmail(
                {
                    ciphertext: null,
                    nonce: null,
                    authTag: null,
                    keyVersion: null,
                },
                emailContext,
            ),
            null,
        );

        assert.throws(
            () =>
                decryptOptionalEmail(
                    {
                        ciphertext: Buffer.from("abc"),
                        nonce: null,
                        authTag: null,
                        keyVersion: 1,
                    },
                    emailContext,
                ),
            EmailCryptoError,
        );
    });

    it("fails startup validation on missing, malformed, duplicate, or reused keys", () => {
        assert.throws(() =>
            loadEmailEncryptionConfig({
                EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION: "1",
                EMAIL_BLIND_INDEX_KEY: blindKey,
            }),
        );

        assert.throws(() =>
            loadEmailEncryptionConfig({
                EMAIL_ENCRYPTION_KEYS: `1:${blindKey}`,
                EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION: "1",
                EMAIL_BLIND_INDEX_KEY: blindKey,
            }),
        );

        assert.throws(() =>
            loadEmailEncryptionConfig({
                EMAIL_ENCRYPTION_KEYS: `1:${keyV1},1:${keyV2}`,
                EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION: "1",
                EMAIL_BLIND_INDEX_KEY: blindKey,
            }),
        );
    });

    it("supports key rotation and Docker secrets files", () => {
        const emailContext = { table: "users", column: "email" } as const;
        const encryptedV1 = encryptEmail("rotate@example.com", emailContext);

        setEnv({
            EMAIL_ENCRYPTION_KEYS: `1:${keyV1},2:${keyV2}`,
            EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION: "2",
            EMAIL_BLIND_INDEX_KEY: blindKey,
        });

        assert.equal(
            decryptEmail(encryptedV1, emailContext),
            "rotate@example.com",
        );

        const encryptedV2 = encryptEmail("rotate@example.com", emailContext);

        assert.equal(encryptedV2.keyVersion, 2);
        assert.equal(encryptedV2.lookupHash, encryptedV1.lookupHash);

        const tempDirectory = mkdtempSync(
            path.join(tmpdir(), "travel-secret-"),
        );

        try {
            const keyringPath = path.join(tempDirectory, "keys");
            const blindPath = path.join(tempDirectory, "blind");

            writeFileSync(keyringPath, `2:${keyV2}\n`, { mode: 0o600 });
            writeFileSync(blindPath, `${blindKey}\n`, { mode: 0o600 });

            const config = loadEmailEncryptionConfig({
                EMAIL_ENCRYPTION_KEYS_FILE: keyringPath,
                EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION: "2",
                EMAIL_BLIND_INDEX_KEY_FILE: blindPath,
            });

            assert.equal(config.activeKeyVersion, 2);
        } finally {
            rmSync(tempDirectory, { recursive: true, force: true });
        }
    });

    it("computes deterministic HMAC blind indexes distinct from plain SHA-256 and benchmarks performance", () => {
        const email = "traveler.user+map@example.com";
        const uppercaseHash = createEmailLookupHash(
            `  ${email.toUpperCase()} `,
        );
        const lowercaseHash = createEmailLookupHash(email);
        const differentEmailHash = createEmailLookupHash(
            "traveleruser@example.com",
        );
        const plainSha256 = crypto
            .createHash("sha256")
            .update(email)
            .digest("hex");

        assert.equal(timingSafeEqualHash(uppercaseHash, lowercaseHash), true);
        assert.notEqual(uppercaseHash, differentEmailHash);
        assert.notEqual(uppercaseHash, plainSha256);
        assert.equal(normalizeEmail("  A.B+c@D.com "), "a.b+c@d.com");

        const emailContext = { table: "users", column: "email" } as const;
        const iterations = 10_000;
        const encryptStart = performance.now();
        const batch = Array.from({ length: iterations }, () =>
            encryptEmail(email, emailContext),
        );
        const encryptMs = performance.now() - encryptStart;

        const decryptStart = performance.now();

        for (const item of batch) {
            decryptEmail(item, emailContext);
        }

        const decryptMs = performance.now() - decryptStart;

        const hmacStart = performance.now();

        for (let index = 0; index < iterations; index++) {
            createEmailLookupHash(email);
        }

        const hmacMs = performance.now() - hmacStart;

        console.log(
            `[InteractiveTravelMap perf] ${iterations} ops — encrypt: ${encryptMs.toFixed(1)}ms (${((encryptMs * 1000) / iterations).toFixed(2)}µs/op), decrypt: ${decryptMs.toFixed(1)}ms (${((decryptMs * 1000) / iterations).toFixed(2)}µs/op), hmac: ${hmacMs.toFixed(1)}ms (${((hmacMs * 1000) / iterations).toFixed(2)}µs/op)`,
        );

        assert.ok(encryptMs < 5000);
        assert.ok(decryptMs < 5000);
        assert.ok(hmacMs < 5000);
    });
});
