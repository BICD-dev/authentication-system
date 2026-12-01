import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	createUser,
	envelopeAssertions,
	issueCsrf,
	prisma,
	request,
	startServer,
} from "../test-support/harness.mjs";
import jwt from "jsonwebtoken";
import { AuditAction } from "../dist/constant/audit-actions.js";
import { OTPService } from "../dist/utils/otp.service.js";
import { BcryptService } from "../dist/utils/bcrypt/bcrypt.service.js";

const hash = (token) => createHash("sha256").update(token).digest("hex");
const PASSWORD = "Password123!";
let base;
let close;

before(async () => {
	({ base, close } = await startServer());
});
after(async () => {
	await close?.();
});

test("signup normalizes the email and writes an audit record", async (t) => {
	const res = await request(base, "/api/auth/signup", {
		method: "POST",
		body: {
			firstName: "Case",
			lastName: "Test",
			email: "Case.Test@Example.com",
			password: PASSWORD,
		},
	});
	assert.equal(res.status, 201);
	envelopeAssertions(t, res);
	assert.doesNotMatch(JSON.stringify(res.json), /password/i, "no password in response");

	const user = await prisma.user.findUnique({
		where: { email: "case.test@example.com" },
	});
	assert.ok(user, "email was normalized");
	assert.match(user.password, /^\$2/, "password was hashed");
	const audit = await prisma.auditLog.findFirst({
		where: {
			action: AuditAction.USER_REGISTERED,
			actorUserId: user.id,
			targetUserId: user.id,
		},
	});
	assert.ok(audit, "signup is audited");
});

test("login issues tokens with the configured lifetime and audits success", async (t) => {
	const user = await createUser({ password: PASSWORD });
	const res = await request(base, "/api/auth/login", {
		method: "POST",
		body: { email: user.email, password: PASSWORD },
	});
	assert.equal(res.status, 200);
	envelopeAssertions(t, res);
	assert.equal(res.json.data.expiresIn, "2h");
	assert.equal(res.json.data.user.id, user.id);
	assert.doesNotMatch(JSON.stringify(res.json), /password/i, "no password in response");

	const payload = jwt.decode(res.json.data.accessToken);
	assert.equal(payload.exp - payload.iat, 7200);
	assert.ok(res.cookies.access_token, "access cookie is set");
	assert.ok(res.cookies.refresh_token, "refresh cookie is set");

	const audit = await prisma.auditLog.findFirst({
		where: { action: AuditAction.USER_LOGGED_IN, actorUserId: user.id },
	});
	assert.ok(audit, "login is audited");
});

test("a soft-deleted user is rejected with the generic credential error", async (t) => {
	const user = await createUser({
		password: PASSWORD,
		deletedAt: new Date(),
	});
	const res = await request(base, "/api/auth/login", {
		method: "POST",
		body: { email: user.email, password: PASSWORD },
	});
	assert.equal(res.status, 401);
	envelopeAssertions(t, res);
	assert.match(res.json.message, /incorrect user credentials/i);
	assert.doesNotMatch(res.json.message.toLowerCase(), /deleted/, "no account-state leak");

	const audit = await prisma.auditLog.findFirst({
		where: { action: AuditAction.USER_LOGIN_FAILED },
	});
	assert.ok(audit, "failed login is audited");
	assert.match(audit.metadata, new RegExp(user.email), "only the email is recorded");
});

test("profile accepts Bearer and cookie auth but not missing tokens", async (t) => {
	const user = await createUser({ password: PASSWORD });
	const login = await request(base, "/api/auth/login", {
		method: "POST",
		body: { email: user.email, password: PASSWORD },
	});
	const token = login.json.data.accessToken;

	const bearer = await request(base, "/api/auth/profile", {
		headers: { Authorization: `Bearer ${token}` },
		origin: "http://allowed.test",
	});
	assert.equal(bearer.status, 200);
	envelopeAssertions(t, bearer);
	assert.equal(bearer.json.data.id, user.id);
	assert.equal(bearer.headers.get("access-control-allow-origin"), "http://allowed.test");

	const cookie = await request(base, "/api/auth/profile", { cookies: login.cookies });
	assert.equal(cookie.status, 200);

	const missing = await request(base, "/api/auth/profile");
	assert.equal(missing.status, 401);
	envelopeAssertions(t, missing);

	const denied = await request(base, "/api/auth/csrf", { origin: "http://evil.test" });
	assert.equal(denied.status, 403);
	envelopeAssertions(t, denied);
});

test("refresh rotates the session and reuse revokes every session", async (t) => {
	const user = await createUser({ password: PASSWORD });
	const login = await request(base, "/api/auth/login", {
		method: "POST",
		body: { email: user.email, password: PASSWORD },
	});
	const csrf = await issueCsrf(base);
	const cookies = { ...login.cookies, csrf_token: csrf.cookie };
	const oldRefresh = cookies.refresh_token;

	const refresh = await request(base, "/api/auth/refresh", {
		method: "POST",
		cookies,
		headers: { "X-CSRF-Token": csrf.token },
	});
	assert.equal(refresh.status, 200);
	envelopeAssertions(t, refresh);
	assert.notEqual(refresh.cookies.refresh_token, oldRefresh);
	assert.ok((await prisma.session.findUnique({ where: { tokenHash: hash(oldRefresh) } })).revokedAt);

	const reuse = await request(base, "/api/auth/refresh", {
		method: "POST",
		cookies: { ...cookies, refresh_token: oldRefresh },
		headers: { "X-CSRF-Token": csrf.token },
	});
	assert.equal(reuse.status, 401);
	envelopeAssertions(t, reuse);
	assert.match(reuse.json.message, /reuse detected/i);
	assert.equal(
		await prisma.session.count({ where: { userId: user.id, revokedAt: null } }),
		0
	);
	const audit = await prisma.auditLog.findFirst({
		where: { action: AuditAction.REFRESH_TOKEN_REUSE_DETECTED, targetUserId: user.id },
	});
	assert.ok(audit, "reuse detection is audited");
});

test("logout revokes the session, clears cookies, and audits the actor", async (t) => {
	const user = await createUser({ password: PASSWORD });
	const login = await request(base, "/api/auth/login", {
		method: "POST",
		body: { email: user.email, password: PASSWORD },
	});
	const csrf = await issueCsrf(base);
	const cookies = { ...login.cookies, csrf_token: csrf.cookie };

	const logout = await request(base, "/api/auth/logout", {
		method: "POST",
		cookies,
		headers: { "X-CSRF-Token": csrf.token },
	});
	assert.equal(logout.status, 200);
	envelopeAssertions(t, logout);
	const setCookies = logout.headers.getSetCookie().join(" ");
	assert.match(setCookies, /access_token=/);
	assert.match(setCookies, /refresh_token=/);
	assert.ok((await prisma.session.findUnique({ where: { tokenHash: hash(cookies.refresh_token) } })).revokedAt);

	const audit = await prisma.auditLog.findFirst({
		where: { action: AuditAction.USER_LOGGED_OUT, actorUserId: user.id },
	});
	assert.ok(audit, "logout is audited with the actor");

	const second = await request(base, "/api/auth/logout", {
		method: "POST",
		cookies,
		headers: { "X-CSRF-Token": csrf.token },
	});
	assert.equal(second.status, 200, "logout is idempotent");
});

test("forgot/reset does not enumerate users and reset is single-use", async (t) => {
	const user = await createUser({ password: PASSWORD });
	const unknown = await request(base, "/api/auth/password/forgot", {
		method: "POST",
		body: { email: "nobody@example.com" },
	});
	const known = await request(base, "/api/auth/password/forgot", {
		method: "POST",
		body: { email: user.email },
	});
	assert.equal(unknown.status, 200);
	assert.equal(known.status, 200);
	assert.deepEqual(unknown.json, known.json, "identical responses");
	envelopeAssertions(t, known);

	const token = "integration-reset-token";
	await prisma.magicLink.create({
		data: {
			userId: user.id,
			email: user.email,
			tokenHash: hash(token),
			type: "PASSWORD_RESET",
			expiresAt: new Date(Date.now() + 600_000),
		},
	});
	const reset = await request(base, "/api/auth/password/reset", {
		method: "POST",
		body: { token, newPassword: "NewPassword123!" },
	});
	assert.equal(reset.status, 200);
	envelopeAssertions(t, reset);

	const updated = await prisma.user.findUnique({ where: { id: user.id } });
	assert.ok(await new BcryptService().compare("NewPassword123!", updated.password));
	assert.ok(updated.passwordChangedAt);
	assert.ok((await prisma.magicLink.findFirst({ where: { tokenHash: hash(token) } })).usedAt);

	const replay = await request(base, "/api/auth/password/reset", {
		method: "POST",
		body: { token, newPassword: "AnotherPassword123!" },
	});
	assert.equal(replay.status, 400);
	for (const action of [AuditAction.PASSWORD_RESET_REQUESTED, AuditAction.PASSWORD_RESET_COMPLETED]) {
		assert.ok(await prisma.auditLog.findFirst({ where: { action } }), `${action} is audited`);
	}
});

test("OTP verification over HTTP sets emailVerifiedAt and writes an audit record", async (t) => {
	const user = await createUser({ emailVerifiedAt: null });
	const code = await new OTPService().createOtp(user.id, user.email);
	const res = await request(base, "/api/auth/otp/verify", {
		method: "POST",
		body: { email: user.email, otp: code },
	});
	assert.equal(res.status, 200);
	envelopeAssertions(t, res);
	assert.ok((await prisma.user.findUnique({ where: { id: user.id } })).emailVerifiedAt);
	assert.ok(
		await prisma.auditLog.findFirst({
			where: { action: AuditAction.EMAIL_VERIFIED },
		})
	);
});

test("rate limiting uses separate budgets per endpoint", async (t) => {
	let limited = null;
	for (let i = 0; i < 8 && !limited; i += 1) {
		const res = await request(base, "/api/auth/otp/verify", {
			method: "POST",
			body: {},
		});
		if (res.status === 429) limited = res;
	}
	assert.ok(limited, "OTP verify is rate limited");
	envelopeAssertions(t, limited);
	assert.ok(limited.headers.get("ratelimit"), "RateLimit header is present");
	assert.ok(limited.headers.get("ratelimit-policy"), "RateLimit-Policy header is present");

	const signup = await request(base, "/api/auth/signup", {
		method: "POST",
		body: {
			firstName: "Still",
			lastName: "Allowed",
			email: "still-allowed@example.com",
			password: PASSWORD,
		},
	});
	assert.equal(signup.status, 201, "signup has its own budget");
});

test("unknown routes return the standard error envelope", async (t) => {
	const res = await request(base, "/api/auth/does-not-exist");
	assert.equal(res.status, 404);
	envelopeAssertions(t, res);
});
