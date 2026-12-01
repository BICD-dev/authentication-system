// Shared harness for node:test. Import this BEFORE any dist/* module so Env
// reads the test values instead of the developer's .env file.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "auth-system-test-"));
const dbPath = path.join(tempDir, "test.db").replace(/\\/g, "/");

Object.assign(process.env, {
	NODE_ENV: "test",
	DATABASE_URL: `file:${dbPath}`,
	PORT: "5000",
	JWT_SECRET: "test-secret",
	JWT_EXPIRES_IN: "2h",
	JWT_REFRESH_EXPIRES_IN: "7d",
	EMAIL_PROVIDER: "brevo",
	BREVO_SMTP_HOST: "127.0.0.1",
	BREVO_SMTP_PORT: "1",
	BREVO_SMTP_LOGIN: "test-login",
	BREVO_SMTP_KEY: "test-key",
	BREVO_SENDER_EMAIL: "no-reply@example.com",
	CACHE_PROVIDER: "memory",
	OTP_PEPPER: "test-pepper",
	CORS_ALLOWED_ORIGINS: "http://allowed.test",
	LOG_LEVEL: "error",
});

const prismaCli = path.join(
	process.cwd(),
	"node_modules",
	"prisma",
	"build",
	"index.js",
);
execFileSync(process.execPath, [prismaCli, "db", "push"], {
	cwd: process.cwd(),
	env: process.env,
	stdio: "ignore",
});

const express = (await import("express")).default;
const cookieParser = (await import("cookie-parser")).default;
const cors = (await import("cors")).default;
const authRouteModule = await import("../dist/auth/auth.route.js");
const authRouter = authRouteModule.default.default ?? authRouteModule.default;
const { corsOptions } = await import("../dist/config/cors.js");
const {
	globalErrorHandler,
	notFoundHandler,
} = await import("../dist/utils/middleware/errorHandler.js");
const { prisma } = await import("../dist/lib/prisma.js");
const { BcryptService } = await import(
	"../dist/utils/bcrypt/bcrypt.service.js"
);

const app = express();
app.use(cors(corsOptions));
app.use(cookieParser());
app.use(express.json());
app.use("/api/auth", authRouter);
app.use(notFoundHandler);
app.use(globalErrorHandler);

after(async () => {
	await prisma.$disconnect();
	fs.rmSync(tempDir, { recursive: true, force: true });
});

export { prisma, BcryptService };

export async function startServer() {
	const server = app.listen(0);
	await new Promise((resolve) => server.once("listening", resolve));
	return {
		base: `http://127.0.0.1:${server.address().port}`,
		close: () =>
			new Promise((resolve) => {
				server.close(() => resolve());
				// fetch keeps connections alive; force them closed so the runner exits.
				server.closeAllConnections?.();
			}),
	};
}

export function parseCookies(res) {
	const out = {};
	const values =
		typeof res.headers.getSetCookie === "function"
			? res.headers.getSetCookie()
			: [];
	for (const raw of values) {
		const pair = raw.split(";")[0];
		const index = pair.indexOf("=");
		if (index > 0) out[pair.slice(0, index).trim()] = pair.slice(index + 1).trim();
	}
	return out;
}

function cookieHeader(cookies) {
	return Object.entries(cookies)
		.map(([key, value]) => `${key}=${value}`)
		.join("; ");
}

export async function request(base, endpoint, options = {}) {
	const {
		method = "GET",
		body,
		cookies = {},
		headers = {},
		origin,
	} = options;
	const resolvedHeaders = { ...headers };
	if (body !== undefined) resolvedHeaders["Content-Type"] = "application/json";
	if (Object.keys(cookies).length) resolvedHeaders.Cookie = cookieHeader(cookies);
	if (origin) resolvedHeaders.Origin = origin;

	const response = await fetch(base + endpoint, {
		method,
		headers: resolvedHeaders,
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	let json = null;
	try {
		json = await response.json();
	} catch {
		// Empty response body.
	}
	return {
		status: response.status,
		json,
		headers: response.headers,
		cookies: parseCookies(response),
	};
}

export async function issueCsrf(base, cookies = {}) {
	const res = await request(base, "/api/auth/csrf");
	return {
		token: res.json?.data?.token,
		cookie: res.cookies.csrf_token,
	};
}

export async function createUser(overrides = {}) {
	const bcrypt = new BcryptService();
	return prisma.user.create({
		data: {
			email: overrides.email ?? `user-${Date.now()}-${Math.random()}@example.com`,
			firstName: overrides.firstName ?? "Test",
			password: overrides.password
				? await bcrypt.hashPassword(overrides.password)
				: null,
			emailVerifiedAt:
				overrides.emailVerifiedAt === undefined
					? new Date()
					: overrides.emailVerifiedAt,
			deletedAt: overrides.deletedAt ?? null,
		},
	});
}

export function envelopeAssertions(t, res) {
	assert.ok(res.json, "response has a JSON body");
	assert.equal(res.json.success, res.status < 400, "success flag matches status");
	assert.equal(res.json.statusCode, res.status, "envelope status matches HTTP status");
	assert.equal(typeof res.json.message, "string", "envelope has a message");
}
