import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createUser, prisma } from "../test-support/harness.mjs";
import jwt from "jsonwebtoken";
import { AuthSessionService } from "../dist/session/auth-session.service.js";
import { SessionService } from "../dist/session/session.service.js";
import { AuditAction } from "../dist/constant/audit-actions.js";

const hash = (token) => createHash("sha256").update(token).digest("hex");

test("createSession persists only a SHA-256 hash and optional metadata", async () => {
	const user = await createUser();
	const service = new SessionService();
	const { refreshToken, session } = await service.createSession(user.id, {
		ip: "127.0.0.1",
		userAgent: "test-agent",
	});

	assert.equal(hash(refreshToken), session.tokenHash);
	assert.equal(session.metadata.ip, "127.0.0.1");
	assert.equal(session.metadata.userAgent, "test-agent");
	const stored = await prisma.session.findUnique({ where: { id: session.id } });
	assert.equal(stored.tokenHash, hash(refreshToken));
	assert.notEqual(stored.tokenHash, refreshToken, "raw token is not stored");
});

test("rotateSession revokes the old session and issues a new one", async () => {
	const user = await createUser();
	const service = new SessionService();
	const { refreshToken, session } = await service.createSession(user.id);
	const rotated = await service.rotateSession(refreshToken);

	assert.notEqual(rotated.refreshToken, refreshToken);
	assert.ok((await prisma.session.findUnique({ where: { id: session.id } })).revokedAt);
	assert.equal((await prisma.session.findUnique({ where: { id: rotated.session.id } })).revokedAt, null);
});

test("reusing a revoked token revokes every session and writes an audit record", async () => {
	const user = await createUser();
	const service = new SessionService();
	const first = await service.createSession(user.id);
	const second = await service.createSession(user.id);
	await service.rotateSession(first.refreshToken);

	await assert.rejects(
		() => service.rotateSession(first.refreshToken),
		(error) => error.statusCode === 401 && error.message.includes("reuse detected")
	);
	assert.ok(second, "a second session existed before reuse detection");

	const sessions = await prisma.session.findMany({ where: { userId: user.id } });
	assert.ok(sessions.every((session) => session.revokedAt), "all sessions revoked");
	const audit = await prisma.auditLog.findFirst({
		where: { action: AuditAction.REFRESH_TOKEN_REUSE_DETECTED, targetUserId: user.id },
	});
	assert.ok(audit, "reuse detection is audited");
});

test("revoking an already revoked token is a no-op", async () => {
	const user = await createUser();
	const service = new SessionService();
	const { refreshToken } = await service.createSession(user.id);
	assert.equal(await service.revokeSession(refreshToken), true);
	assert.equal(await service.revokeSession(refreshToken), false);
});

test("issueSession is the shared path for tokens and safe user data", async () => {
	const user = await createUser();
	const service = new AuthSessionService();
	const result = await service.issueSession(user, { ip: "127.0.0.1" });

	assert.equal(result.user.id, user.id);
	assert.equal(result.user.password, undefined, "password hash is not exposed");
	const payload = jwt.decode(result.accessToken);
	assert.equal(payload.id, user.id);
	assert.equal(payload.email, user.email);
	assert.equal(payload.exp - payload.iat, 7200, "JWT_EXPIRES_IN is honored");

	const session = await prisma.session.findUnique({
		where: { tokenHash: hash(result.refreshToken) },
	});
	assert.ok(session, "a refresh session was created");
	assert.equal(session.userId, user.id);
});
