import { randomBytes } from "crypto";
import { Response , Request, NextFunction, RequestHandler } from "express";
import { AuthenticationService } from "./auth.service";
import { ResponseDto } from "../dtos/response.dto";
import { HttpStatus } from "../constant/http-status.enum";
import { SuccessMessages } from "../constant/success-messages.enum";
import { AppError } from "../utils/middleware/errorHandler";
import { Env } from "../config/env";
import { clearAuthCookies, getCookie, setAuthCookies, setCsrfCookie } from "../utils/cookies";
import { SessionMetadata } from "../session/session.service";
import { AuditAction, AuditService } from "../audit/audit.service";

function getSessionMetadata(req: Request): SessionMetadata {
    return {
        ip: req.ip,
        userAgent: req.headers["user-agent"],
    };
}

export class AuthController {
    private readonly authService: AuthenticationService;
    private readonly auditService = new AuditService();

    constructor(){
        this.authService = new AuthenticationService()
    }

    issueCsrfToken:RequestHandler = (_req:Request, res:Response, next:NextFunction)=>{
        try {
            const token = randomBytes(32).toString("base64url");
            setCsrfCookie(res, token);
            const resObj = ResponseDto.success(
                HttpStatus.OK,
                SuccessMessages.CSRF_TOKEN_ISSUED,
                { token }
            );
            return res.status(HttpStatus.OK).json(resObj);
        } catch (error) {
            next(error)
        }
    }

    createAccountWithEmailPassword:RequestHandler =  async (req:Request,res:Response, next:NextFunction)=>{
        try {
            const data = req.body;
            const result = await this.authService.createAccountWithEmailPassword(data);
            await this.auditService.record({
                action: AuditAction.USER_REGISTERED,
                actorUserId: result.id,
                targetUserId: result.id,
                req,
            });
            const resObj = ResponseDto.success(
                HttpStatus.CREATED,
                SuccessMessages.REGISTRATION_SUCCESSFUL,
                result
            );
            return res.status(HttpStatus.CREATED).json(resObj);
        } catch (error) {
            next(error)
        }
    }

    loginWithPassword:RequestHandler = async  (req:Request, res:Response,  next:NextFunction)=> {
        try {
            const data = req.body;
            const result = await this.authService.loginWithPassword(
                data,
                getSessionMetadata(req)
            );
            await this.auditService.record({
                action: AuditAction.USER_LOGGED_IN,
                actorUserId: result.user.id,
                req,
            });
            setAuthCookies(res, {
                accessToken: result.accessToken,
                refreshToken: result.refreshToken,
            });
            const resObj = ResponseDto.success(
                HttpStatus.OK,
                SuccessMessages.LOGIN_SUCCESSFUL,
                {
                    user: result.user,
                    accessToken: result.accessToken,
                    tokenType: "Bearer",
                    expiresIn: Env.JWT_EXPIRES_IN,
                }
            );
            return res.status(HttpStatus.OK).json(resObj);
        } catch (error) {
            const email = typeof req.body?.email === "string"
                ? req.body.email.trim().toLowerCase()
                : null;
            await this.auditService.record({
                action: AuditAction.USER_LOGIN_FAILED,
                metadata: email ? { email } : undefined,
                req,
            });
            next(error)
        }
    }

    refreshSession:RequestHandler = async (req:Request, res:Response, next:NextFunction)=>{
        try {
            const refreshToken = getCookie(req, Env.REFRESH_TOKEN_COOKIE_NAME);
            if (!refreshToken) {
                throw new AppError(
                    HttpStatus.UNAUTHORIZED,
                    "Missing refresh token"
                );
            }

            const result = await this.authService.refreshSession(
                refreshToken,
                getSessionMetadata(req)
            );
            setAuthCookies(res, {
                accessToken: result.accessToken,
                refreshToken: result.refreshToken,
            });
            const resObj = ResponseDto.success(
                HttpStatus.OK,
                SuccessMessages.TOKEN_REFRESHED,
                {
                    user: result.user,
                    accessToken: result.accessToken,
                    tokenType: "Bearer",
                    expiresIn: Env.JWT_EXPIRES_IN,
                }
            );
            return res.status(HttpStatus.OK).json(resObj);
        } catch (error) {
            next(error)
        }
    }

    getProfile:RequestHandler = async (req:Request, res:Response, next:NextFunction)=>{
        try {
            const authenticatedUser = req.user;
            if (!authenticatedUser) {
                throw new AppError(HttpStatus.UNAUTHORIZED, "Unauthorized");
            }

            const result = await this.authService.getProfile(authenticatedUser.id);
            const resObj = ResponseDto.success(
                HttpStatus.OK,
                SuccessMessages.PROFILE_FETCHED,
                result
            );
            return res.status(HttpStatus.OK).json(resObj);
        } catch (error) {
            next(error)
        }
    }

    logout:RequestHandler = async (req:Request, res:Response, next:NextFunction)=>{
        try {
            const refreshToken = getCookie(req, Env.REFRESH_TOKEN_COOKIE_NAME);
            const userId = refreshToken
                ? await this.authService.logout(refreshToken)
                : null;
            await this.auditService.record({
                action: AuditAction.USER_LOGGED_OUT,
                actorUserId: userId,
                metadata: { viaRefreshCookie: Boolean(refreshToken) },
                req,
            });

            clearAuthCookies(res);
            const resObj = ResponseDto.success(
                HttpStatus.OK,
                SuccessMessages.LOGOUT_SUCCESSFUL
            );
            return res.status(HttpStatus.OK).json(resObj);
        } catch (error) {
            next(error)
        }
    }

    forgotPassword:RequestHandler = async (req:Request, res:Response, next:NextFunction)=>{
        try {
            await this.authService.requestPasswordReset(req.body);
            await this.auditService.record({
                action: AuditAction.PASSWORD_RESET_REQUESTED,
                metadata: typeof req.body?.email === "string"
                    ? { email: req.body.email.trim().toLowerCase() }
                    : undefined,
                req,
            });
            const resObj = ResponseDto.success(
                HttpStatus.OK,
                SuccessMessages.PASSWORD_RESET_REQUESTED
            );
            return res.status(HttpStatus.OK).json(resObj);
        } catch (error) {
            next(error)
        }
    }

    resetPassword:RequestHandler = async (req:Request, res:Response, next:NextFunction)=>{
        try {
            await this.authService.resetPassword(req.body);
            await this.auditService.record({
                action: AuditAction.PASSWORD_RESET_COMPLETED,
                req,
            });
            const resObj = ResponseDto.success(
                HttpStatus.OK,
                SuccessMessages.PASSWORD_RESET_SUCCESSFUL
            );
            return res.status(HttpStatus.OK).json(resObj);
        } catch (error) {
            next(error)
        }
    }

    verifyEmailOtp:RequestHandler = async (req:Request, res:Response, next:NextFunction)=>{
        try {
            const data = req.body;
            const result = await this.authService.verifyEmailOtp(data);
            await this.auditService.record({
                action: AuditAction.EMAIL_VERIFIED,
                metadata: typeof data?.email === "string"
                    ? { email: data.email.trim().toLowerCase() }
                    : undefined,
                req,
            });
            const resObj = ResponseDto.success(
                HttpStatus.OK,
                SuccessMessages.EMAIL_VERIFICATION_SUCCESSFUL,
                result
            );
            return res.status(HttpStatus.OK).json(resObj);
        } catch (error) {
            next(error)
        }
    }

    resendEmailOtp:RequestHandler = async (req:Request, res:Response, next:NextFunction)=>{
        try {
            await this.authService.resendEmailVerificationOtp(req.body ?? {});
            const resObj = ResponseDto.success(
                HttpStatus.OK,
                SuccessMessages.EMAIL_VERIFICATION_RESENT
            );
            return res.status(HttpStatus.OK).json(resObj);
        } catch (error) {
            next(error)
        }
    }
}