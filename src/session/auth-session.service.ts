import type { User } from "../generated/prisma/client";
import { Env } from "../config/env";
import { toUserResponse, type UserResponse } from "../dtos/user-response.dto";
import { JwtService } from "../utils/jwt/jwt.service";
import { SessionService, type SessionMetadata } from "./session.service";

export interface AuthSessionResult {
    user: UserResponse;
    accessToken: string;
    refreshToken: string;
}

/**
 * The single place where an authenticated session is issued. Password login
 * and future OAuth callbacks both call `issueSession`, so token claims,
 * session creation, and the public user shape cannot drift between strategies.
 */
export class AuthSessionService {
    private readonly sessionService = new SessionService();
    private readonly jwtService = new JwtService(
        Env.JWT_SECRET,
        Env.JWT_EXPIRES_IN
    );

    async issueSession(
        user: User,
        metadata?: SessionMetadata
    ): Promise<AuthSessionResult> {
        const { refreshToken } = await this.sessionService.createSession(
            user.id,
            metadata
        );
        return this.buildSessionResult(user, refreshToken);
    }

    /** Builds the response around an already-rotated refresh token. */
    buildSessionResult(user: User, refreshToken: string): AuthSessionResult {
        return {
            user: toUserResponse(user),
            accessToken: this.jwtService.generateToken({
                id: user.id,
                email: user.email,
                // RBAC is intentionally out of scope until the admin section.
                role: "user",
            }),
            refreshToken,
        };
    }
}
