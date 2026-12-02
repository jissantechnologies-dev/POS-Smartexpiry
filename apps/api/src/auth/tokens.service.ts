import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { SignJWT, jwtVerify, errors as joseErrors } from "jose";
import type { SubjectType } from "@smartexpiry/db";
import { CONFIG, type AppConfig } from "../config.js";
import { DbService } from "../db/db.service.js";
import { currentRequest } from "../common/context.js";
import { AppError, Problems } from "../common/problem.js";

export interface AccessClaims {
  sub: string;
  typ: "staff" | "customer";
  /** Active tenant (staff only). */
  tid: string | null;
  /** Session family, so sign-out can end exactly this session. */
  sid: string;
}

export interface IssuedSession {
  subjectType: SubjectType;
  subjectId: string;
  tenantId: string | null;
  familyId: string;
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpires: Date;
}

/** A rotated token presented again this soon is treated as a race between tabs, not theft. */
const REUSE_GRACE_MS = 15_000;
const ISSUER = "smartexpiry-api";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Short-lived JWT access tokens (15 min) plus opaque, rotating refresh tokens stored
 * only as SHA-256 hashes. Presenting a rotated refresh token again revokes the session.
 */
@Injectable()
export class TokensService {
  constructor(private readonly db: DbService, @Inject(CONFIG) private readonly config: AppConfig) {}

  async signAccess(claims: AccessClaims): Promise<string> {
    return new SignJWT({ typ: claims.typ, tid: claims.tid, sid: claims.sid })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(claims.sub)
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(`${this.config.accessTtlSec}s`)
      .sign(this.config.jwtSecret);
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.config.jwtSecret, { issuer: ISSUER, algorithms: ["HS256"] });
      if (typeof payload.sub !== "string" || (payload.typ !== "staff" && payload.typ !== "customer") || typeof payload.sid !== "string") {
        throw Problems.unauthenticated();
      }
      return { sub: payload.sub, typ: payload.typ, tid: typeof payload.tid === "string" ? payload.tid : null, sid: payload.sid };
    } catch (e) {
      if (e instanceof joseErrors.JWTExpired) throw new AppError(401, "TOKEN_EXPIRED", "Your session needs refreshing.");
      if (e instanceof AppError) throw e;
      throw Problems.unauthenticated();
    }
  }

  /** Starts a new session (new family) or continues one after rotation. */
  async issue(subjectType: SubjectType, subjectId: string, tenantId: string | null, familyId: string = randomUUID()): Promise<IssuedSession> {
    const refreshToken = randomBytes(32).toString("base64url");
    const refreshExpires = new Date(Date.now() + this.config.refreshTtlDays * 86_400_000);
    const req = currentRequest();
    await this.db.global((tx) =>
      tx.refreshToken.create({
        data: {
          subjectType, subjectId, familyId, tenantId, tokenHash: sha256(refreshToken), expiresAt: refreshExpires,
          userAgent: req?.userAgent?.slice(0, 255) ?? null, ip: req?.ip ?? null,
        },
      }),
    );
    const accessToken = await this.signAccess({ sub: subjectId, typ: subjectType === "STAFF" ? "staff" : "customer", tid: tenantId, sid: familyId });
    return { subjectType, subjectId, tenantId, familyId, accessToken, expiresIn: this.config.accessTtlSec, refreshToken, refreshExpires };
  }

  /**
   * Swaps a refresh token for a new pair. `tenantId` overrides the active tenant
   * (tenant switching); the caller has already checked the user may use it.
   */
  async rotate(presented: string, tenantOverride?: string | null): Promise<{ session: IssuedSession; subjectType: SubjectType; subjectId: string; tenantId: string | null }> {
    const now = new Date();
    const result = await this.db.global(async (tx) => {
      const row = await tx.refreshToken.findUnique({ where: { tokenHash: sha256(presented) } });
      if (!row || row.revokedAt || row.expiresAt <= now) return { kind: "invalid" as const };
      if (row.rotatedAt) {
        if (now.getTime() - row.rotatedAt.getTime() < REUSE_GRACE_MS) return { kind: "race" as const };
        await tx.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: now } });
        return { kind: "reused" as const };
      }
      // Conditional update: only one concurrent caller wins the rotation.
      const won = await tx.refreshToken.updateMany({ where: { id: row.id, rotatedAt: null }, data: { rotatedAt: now } });
      if (won.count === 0) return { kind: "race" as const };
      return { kind: "ok" as const, row };
    });

    if (result.kind === "invalid") throw new AppError(401, "SESSION_ENDED", "Your session has ended. Sign in again.");
    if (result.kind === "race") throw new AppError(409, "REFRESH_RACE", "Another tab refreshed this session. Retry.");
    if (result.kind === "reused") throw new AppError(401, "SESSION_REVOKED", "This session was used from somewhere else and has been ended for safety. Sign in again.");

    const { row } = result;
    const tenantId = tenantOverride !== undefined ? tenantOverride : row.tenantId;
    const session = await this.issue(row.subjectType, row.subjectId, tenantId, row.familyId);
    return { session, subjectType: row.subjectType, subjectId: row.subjectId, tenantId };
  }

  /** Sign-out from a refresh cookie: ends that session (works even if the access token expired). */
  async revokeByToken(presented: string) {
    await this.db.global(async (tx) => {
      const row = await tx.refreshToken.findUnique({ where: { tokenHash: sha256(presented) }, select: { familyId: true } });
      if (row) await tx.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
    });
  }

  async revokeFamily(familyId: string) {
    await this.db.global((tx) => tx.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } }));
  }

  async revokeAllFor(subjectType: SubjectType, subjectId: string) {
    await this.db.global((tx) => tx.refreshToken.updateMany({ where: { subjectType, subjectId, revokedAt: null }, data: { revokedAt: new Date() } }));
  }

  async familyActive(familyId: string): Promise<boolean> {
    const n = await this.db.global((tx) => tx.refreshToken.count({ where: { familyId, revokedAt: null, expiresAt: { gt: new Date() } } }));
    return n > 0;
  }
}
