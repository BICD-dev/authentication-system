import { test } from "node:test";
import assert from "node:assert/strict";
import { createUser, prisma } from "../test-support/harness.mjs";
import { CacheFactory } from "../dist/cache/index.js";
import { OTPService } from "../dist/utils/otp.service.js";

const cache = CacheFactory.createCacheStore();
const keyFor = (userId) => `email_verification:${userId}`;

test("OTP codes are six random digits and stored only as HMAC hashes", async () => {
	const user = await createUser();
	const service = new OTPService();
	const code = service.generateVerificationCode();
	assert.match(code, /^\d{6}$/);

	const issued = await service.createOtp(user.id, user.email);
	assert.match(issued, /^\d{6}$/);
	const raw = await cache.get(keyFor(user.id));
	assert.ok(raw, "cache record exists");
	assert.doesNotMatch(raw, new RegExp(issued), "plaintext code is not stored");
	assert.equal(JSON.parse(raw).attempts, 0);
	await service.verifyOtp(user.id, user.email, issued);
});

test("wrong codes increment attempts and the limit is enforced", async () => {
	const user = await createUser();
	const service = new OTPService();
	const code = await service.createOtp(user.id, user.email);

	for (let attempt = 1; attempt <= 5; attempt += 1) {
		await assert.rejects(
			() => service.verifyOtp(user.id, user.email, "000000"),
			(error) => error.statusCode === 400
		);
		assert.equal(JSON.parse(await cache.get(keyFor(user.id))).attempts, attempt);
	}

	await assert.rejects(
		() => service.verifyOtp(user.id, user.email, code),
		(error) => error.statusCode === 429
	);
});

test("a valid code is consumed and cannot be reused", async () => {
	const user = await createUser();
	const service = new OTPService();
	const code = await service.createOtp(user.id, user.email);

	await service.verifyOtp(user.id, user.email, code);
	const record = JSON.parse(await cache.get(keyFor(user.id)));
	assert.ok(record.consumedAt, "record is marked consumed");

	await assert.rejects(
		() => service.verifyOtp(user.id, user.email, code),
		(error) => error.statusCode === 400
	);
});

test("a code cannot be used with a different email", async () => {
	const user = await createUser();
	const service = new OTPService();
	const code = await service.createOtp(user.id, user.email);

	await assert.rejects(
		() => service.verifyOtp(user.id, "attacker@example.com", code),
		(error) => error.statusCode === 400
	);
	assert.equal(JSON.parse(await cache.get(keyFor(user.id))).attempts, 0);
});

test("expired codes are rejected and removed", async () => {
	const user = await createUser({ emailVerifiedAt: null });
	const service = new OTPService();
	const code = await service.createOtp(user.id, user.email);
	const record = JSON.parse(await cache.get(keyFor(user.id)));
	record.expiresAt = new Date(Date.now() - 1000).toISOString();
	await cache.set(keyFor(user.id), JSON.stringify(record), 60);

	await assert.rejects(
		() => service.verifyOtp(user.id, user.email, code),
		(error) => error.statusCode === 400
	);
	assert.equal(await cache.get(keyFor(user.id)), null);
	assert.equal((await prisma.user.findUnique({ where: { id: user.id } })).emailVerifiedAt, null);
});
