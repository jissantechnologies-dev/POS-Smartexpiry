import {
  ArgumentsHost, BadRequestException, Catch, HttpException, HttpStatus, Logger, type ExceptionFilter,
} from "@nestjs/common";
import type { ValidationError } from "class-validator";
import type { Response } from "express";
import { Prisma } from "@smartexpiry/db";

/**
 * Errors are RFC 9457 problem details with a stable `code` that clients switch on
 * (Phase 1, section 11 "Conventions").
 */
export class AppError extends HttpException {
  constructor(status: number, readonly code: string, detail: string, readonly extra: Record<string, unknown> = {}) {
    super(detail, status);
  }
}

export const Problems = {
  unauthenticated: (detail = "Sign in to continue.") => new AppError(401, "UNAUTHENTICATED", detail),
  forbidden: (detail = "You don't have permission to do this.") => new AppError(403, "FORBIDDEN", detail),
  notFound: (what: string) => new AppError(404, "NOT_FOUND", `${what} was not found.`),
  conflict: (code: string, detail: string) => new AppError(409, code, detail),
  tooMany: (detail: string, retryAfterSec?: number) => new AppError(429, "RATE_LIMITED", detail, retryAfterSec ? { retryAfterSec } : {}),
};

const TITLES: Record<number, string> = {
  400: "Bad request", 401: "Unauthorized", 403: "Forbidden", 404: "Not found", 409: "Conflict",
  422: "Unprocessable content", 429: "Too many requests", 500: "Internal server error",
};

function flatten(errors: ValidationError[], parent = ""): { field: string; message: string }[] {
  return errors.flatMap((e) => {
    const field = parent ? `${parent}.${e.property}` : e.property;
    const own = Object.values(e.constraints ?? {}).map((message) => ({ field, message }));
    return [...own, ...flatten(e.children ?? [], field)];
  });
}

/** Thrown by the validation pipe; rendered as VALIDATION_FAILED with per-field errors. */
export function validationException(errors: ValidationError[]) {
  return new AppError(400, "VALIDATION_FAILED", "Some fields need attention.", { errors: flatten(errors) });
}

@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly log = new Logger("Problem");

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    let status = 500;
    let code = "INTERNAL";
    let detail = "Something went wrong on our side. Please try again.";
    let extra: Record<string, unknown> = {};

    if (exception instanceof AppError) {
      status = exception.getStatus();
      code = exception.code;
      detail = exception.message;
      extra = exception.extra;
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError && exception.code === "P2002") {
      status = 409;
      code = "ALREADY_EXISTS";
      detail = "A record with these details already exists.";
    } else if (exception instanceof BadRequestException) {
      status = 400;
      code = "BAD_REQUEST";
      detail = exception.message;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      code = status === 429 ? "RATE_LIMITED" : status === 404 ? "NOT_FOUND" : HttpStatus[status] ?? "ERROR";
      detail = status === 429 ? "Too many requests. Wait a minute and try again." : exception.message;
    } else {
      this.log.error(exception instanceof Error ? exception.stack : String(exception));
    }

    if (typeof extra.retryAfterSec === "number") res.setHeader("Retry-After", String(extra.retryAfterSec));
    res.status(status).type("application/problem+json").json({
      type: `https://smartexpiry.in/problems/${code.toLowerCase().replace(/_/g, "-")}`,
      title: TITLES[status] ?? "Error",
      status,
      code,
      detail,
      ...extra,
    });
  }
}
