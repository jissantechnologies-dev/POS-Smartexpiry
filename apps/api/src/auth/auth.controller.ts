import { Body, Controller, Get, Headers, HttpCode, Inject, Post, Req, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { CONFIG, type AppConfig } from "../config.js";
import { requestContext, type Principal, type StaffPrincipal } from "../common/context.js";
import { Problems } from "../common/problem.js";
import { AllowInactiveTenant, Audience, CurrentPrincipal, Public } from "./decorators.js";
import { LoginDto, PinLoginDto, OtpRequestDto, OtpVerifyDto, PasswordResetDto, SwitchTenantDto } from "./auth.dto.js";
import { AuthService } from "./auth.service.js";
import { PrincipalService } from "./principal.service.js";
import { TokensService, type IssuedSession } from "./tokens.service.js";

export const REFRESH_COOKIE = "se_rt";
/** The customer app keeps its refresh token in the device's secure store instead of a cookie. */
const isApp = (req: Request) => req.headers["x-client"] === "app";
const bodyToken = (req: Request) => {
  const t = (req.body as { refreshToken?: unknown } | undefined)?.refreshToken;
  return isApp(req) && typeof t === "string" && t.length < 200 ? t : undefined;
};
const COOKIE_PATH = "/api/v1/auth";

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokensService,
    private readonly principals: PrincipalService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Sets the refresh cookie and returns the access token with the caller's profile. A customer
   * signed in from the app (X-Client: app) gets the refresh token in the body instead.
   */
  private async respond(res: Response, s: IssuedSession, req?: Request) {
    const inBody = !!req && isApp(req) && s.subjectType === "CUSTOMER";
    if (!inBody) res.cookie(REFRESH_COOKIE, s.refreshToken, {
      httpOnly: true, secure: this.config.cookieSecure, sameSite: "strict", path: COOKIE_PATH, expires: s.refreshExpires,
    });
    let principal: Principal | null;
    if (s.subjectType === "CUSTOMER") principal = { kind: "customer", customerId: s.subjectId, sessionFamily: s.familyId };
    else principal = await this.principals.loadStaff(s.subjectId, s.tenantId, s.familyId);
    if (!principal) throw Problems.unauthenticated();
    const state = requestContext.getStore();
    if (state) state.principal = principal;
    return { accessToken: s.accessToken, expiresIn: s.expiresIn, ...(inBody ? { refreshToken: s.refreshToken } : {}), me: await this.auth.me(principal) };
  }

  private clear(res: Response) {
    res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH, httpOnly: true, secure: this.config.cookieSecure, sameSite: "strict" });
  }

  @Public() @Post("login") @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: "Staff sign-in with email or mobile and password" })
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.login(dto.login, dto.password));
  }

  @Public() @Post("pin") @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: "Cashier sign-in with a PIN on a paired till (x-terminal-token header)" })
  async pin(@Body() dto: PinLoginDto, @Headers("x-terminal-token") token: string | undefined, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.pinLogin(token, dto.userId, dto.pin));
  }

  @Public() @Post("refresh") @HttpCode(200)
  @ApiCookieAuth(REFRESH_COOKIE)
  @ApiOperation({ summary: "Rotate the refresh cookie and get a new access token" })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = bodyToken(req) ?? (req.cookies?.[REFRESH_COOKIE] as string | undefined);
    if (!token) throw Problems.unauthenticated();
    try {
      const { session } = await this.tokens.rotate(token);
      return await this.respond(res, session, req);
    } catch (e) {
      if ((e as { code?: string }).code !== "REFRESH_RACE") this.clear(res);
      throw e;
    }
  }

  @Public() @Post("logout") @HttpCode(204)
  @ApiOperation({ summary: "End this session" })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = bodyToken(req) ?? (req.cookies?.[REFRESH_COOKIE] as string | undefined);
    if (token) await this.tokens.revokeByToken(token);
    this.clear(res);
  }

  @Get("me") @Audience("any") @AllowInactiveTenant() @ApiBearerAuth()
  @ApiOperation({ summary: "Profile, active tenant, roles and permissions of the caller" })
  me(@CurrentPrincipal() p: Principal) {
    return this.auth.me(p);
  }

  @Post("switch-tenant") @HttpCode(200) @AllowInactiveTenant() @ApiBearerAuth()
  @ApiOperation({ summary: "Change the active business for a user who works in several" })
  async switchTenant(@CurrentPrincipal() p: StaffPrincipal, @Body() dto: SwitchTenantDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const s = await this.auth.switchTenant(p, req.cookies?.[REFRESH_COOKIE], dto.tenantId ?? null);
    return this.respond(res, s);
  }

  @Public() @Post("otp") @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: "Send a one-time code by SMS (customer sign-in, registration, password reset)" })
  otp(@Body() dto: OtpRequestDto) {
    return this.auth.requestOtp(dto.mobile, dto.purpose);
  }

  @Public() @Post("password/reset") @HttpCode(204)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: "Reset a staff password with an SMS code; ends all sessions" })
  async resetPassword(@Body() dto: PasswordResetDto) {
    await this.auth.resetPassword(dto.mobile, dto.code, dto.newPassword);
  }

  @Public() @Post("customer/verify") @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: "Customer sign-in or sign-up with the SMS code" })
  async customerVerify(@Body() dto: OtpVerifyDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.respond(res, await this.auth.customerVerify(dto.mobile, dto.code, dto.name), req);
  }
}
