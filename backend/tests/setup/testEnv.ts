import crypto from "node:crypto";

const setDefault = (key: string, value: string) => {
    if (!process.env[key]) {
        process.env[key] = value;
    }
};

process.env.VITEST = "true";
process.env.NODE_ENV = process.env.NODE_ENV || "test";
setDefault("PORT", "3002");
setDefault("HOSTS", "localhost,127.0.0.1,localhost:3002,127.0.0.1:3002");
setDefault("CORS_URLS", "http://127.0.0.1:3200,http://localhost:3200");
setDefault("WEB_URL", "http://127.0.0.1:3200");
setDefault("CSRF_SECRET", crypto.randomBytes(32).toString("hex"));
setDefault("BFF_SHARED_SECRET", "travel-test-bff-shared-secret-min-32-chars!!");
setDefault("JWT_ACCESS_SECRET", "travel-test-access-secret-key-min-32-chars!!");
setDefault(
    "JWT_REFRESH_SECRET",
    "travel-test-refresh-secret-key-min-32-chars!",
);
setDefault("MFA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
setDefault("LOGIN_CODE_SECRET", crypto.randomBytes(32).toString("hex"));
setDefault("DELETION_CODE_SECRET", crypto.randomBytes(32).toString("hex"));
setDefault(
    "GOOGLE_CLIENT_ID",
    "test-google-client-id.apps.googleusercontent.com",
);
setDefault("GOOGLE_CLIENT_SECRET", "test-google-client-secret");
setDefault("GOOGLE_REDIRECT_URI", "http://127.0.0.1:3002/auth/google/callback");
setDefault(
    "EMAIL_ENCRYPTION_KEYS",
    `1:${crypto.randomBytes(32).toString("base64")}`,
);
setDefault("EMAIL_ENCRYPTION_ACTIVE_KEY_VERSION", "1");
setDefault("EMAIL_BLIND_INDEX_KEY", crypto.randomBytes(32).toString("base64"));
setDefault("EMAIL_USER", "noreply@example.test");
setDefault("EMAIL_PASS", "test-email-password");
setDefault("DB_HOST", "127.0.0.1");
setDefault("DB_PORT", "33307");
setDefault("DB_USER", "test");
setDefault("DB_PASSWORD", "test");
setDefault("DB_NAME", "travelmap_test");
setDefault("DB_DATABASE", "travelmap_test");
setDefault("LOG_LEVEL", "silent");
setDefault("TERMS_VERSION", "2026-01");
setDefault("PRIVACY_VERSION", "2026-01");
