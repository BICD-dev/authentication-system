/** Security-relevant actions written to the AuditLog table. */
export const AuditAction = {
    USER_REGISTERED: "USER_REGISTERED",
    USER_LOGGED_IN: "USER_LOGGED_IN",
    USER_LOGIN_FAILED: "USER_LOGIN_FAILED",
    USER_LOGGED_OUT: "USER_LOGGED_OUT",
    PASSWORD_RESET_REQUESTED: "PASSWORD_RESET_REQUESTED",
    PASSWORD_RESET_COMPLETED: "PASSWORD_RESET_COMPLETED",
    EMAIL_VERIFIED: "EMAIL_VERIFIED",
    REFRESH_TOKEN_REUSE_DETECTED: "REFRESH_TOKEN_REUSE_DETECTED",
} as const;

export type AuditActionName =
    (typeof AuditAction)[keyof typeof AuditAction];
