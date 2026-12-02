import { randomUUID } from "node:crypto";
import { Body, Controller, HttpCode, Injectable, Post } from "@nestjs/common";
import { ApiOperation, ApiProperty, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { Type } from "class-transformer";
import { Equals, IsEmail, IsIn, IsOptional, IsString, Length, Matches, MaxLength, ValidateNested } from "class-validator";
import { Prisma } from "@smartexpiry/db";
import { GST_STATES, isValidGstin, passwordProblem, planFor, type HostingTierCode, type OfferingCode } from "@smartexpiry/shared";
import { DbService } from "../db/db.service.js";
import { AuditService, PasswordService } from "../common/infra.js";
import { AppError } from "../common/problem.js";
import { Public } from "../auth/decorators.js";
import { OtpService } from "../auth/otp.service.js";
import { mobileOrThrow } from "../auth/auth.service.js";

const STATE_CODES = GST_STATES.map(([c]) => c);

export class RegistrationStoreDto {
  @ApiProperty({ example: "Sri Lakshmi – Saraswathipuram" }) @IsString() @Length(2, 80) name: string;
  @ApiProperty({ example: "12, 4th Main Road" }) @IsOptional() @IsString() @MaxLength(200) address?: string;
  @ApiProperty({ example: "Mysuru" }) @IsString() @Length(2, 60) city: string;
  @ApiProperty({ example: "29" }) @IsIn(STATE_CODES) stateCode: string;
  @ApiProperty({ example: "570009" }) @Matches(/^[1-9]\d{5}$/, { message: "Enter a 6-digit PIN code." }) pincode: string;
}

export class RegistrationDto {
  @ApiProperty({ example: "Sri Lakshmi Provision Stores" }) @IsString() @Length(3, 120) legalName: string;
  @ApiProperty({ example: "29AAPFU0939F1ZR" }) @IsString() @Length(15, 15) gstin: string;
  @ApiProperty({ example: "Ramesh Gowda" }) @IsString() @Length(2, 80) contactName: string;
  @ApiProperty({ example: "9845012345" }) @IsString() @Length(10, 16) mobile: string;
  @ApiProperty({ example: "ramesh@srilakshmistores.in" }) @IsEmail({}, { message: "Enter a valid email." }) @MaxLength(254) email: string;
  @ApiProperty({ minLength: 12 }) @IsString() @Length(12, 128, { message: "Use 12 to 128 characters." }) password: string;
  @ApiProperty({ example: "123456", description: "SMS code from POST /auth/otp with purpose REGISTER" })
  @Matches(/^\d{6}$/, { message: "Enter the 6-digit code." }) otpCode: string;
  @ApiProperty({ enum: ["POS", "INTEGRATION", "BOTH"] }) @IsIn(["POS", "INTEGRATION", "BOTH"]) offering: OfferingCode;
  @ApiProperty({ enum: ["PILOT", "SHARED", "ENTERPRISE"] }) @IsIn(["PILOT", "SHARED", "ENTERPRISE"]) hostingTier: HostingTierCode;
  @ApiProperty({ type: RegistrationStoreDto }) @ValidateNested() @Type(() => RegistrationStoreDto) store: RegistrationStoreDto;
  @ApiProperty({ example: true }) @Equals(true, { message: "Accept the terms to continue." }) acceptTerms: boolean;
}

/** Store code from its name: "Sri Lakshmi – Saraswathipuram" -> "SAR". */
function storeCode(name: string): string {
  const words = name.toUpperCase().replace(/[^A-Z ]/g, " ").split(/\s+/).filter(Boolean);
  const last = words[words.length - 1] ?? "STR";
  return (last.length >= 3 ? last.slice(0, 3) : (words.join("") + "XXX").slice(0, 3));
}

@Injectable()
export class RegistrationService {
  constructor(
    private readonly db: DbService,
    private readonly otp: OtpService,
    private readonly passwords: PasswordService,
    private readonly audit: AuditService,
  ) {}

  /** UC-01: retailer self-registration. Creates a PENDING tenant for Super Admin approval. */
  async register(dto: RegistrationDto) {
    const gstin = dto.gstin.trim().toUpperCase();
    const fieldError = (field: string, message: string) =>
      new AppError(400, "VALIDATION_FAILED", message, { errors: [{ field, message }] });
    if (!isValidGstin(gstin)) throw fieldError("gstin", "This GSTIN doesn't pass the checksum. Check for a mistyped character.");
    if (gstin.slice(0, 2) !== dto.store.stateCode) {
      throw fieldError("store.stateCode", "The first store must be in the GSTIN's state. Stores in other states are added later with their own GSTIN.");
    }
    const weak = passwordProblem(dto.password);
    if (weak) throw fieldError("password", weak);
    const mobile = mobileOrThrow(dto.mobile);
    const email = dto.email.trim().toLowerCase();

    if ((await this.db.lookupLogin(email)) || (await this.db.lookupLogin(mobile))) {
      throw new AppError(409, "LOGIN_TAKEN", "This email or mobile already has a SmartExpiry login. Sign in instead, or use different details.");
    }
    await this.otp.verify("REGISTER", mobile, dto.otpCode);

    const plan = planFor(dto.offering, dto.hostingTier);
    const passwordHash = await this.passwords.hash(dto.password);
    const tenantId = randomUUID();
    const userId = randomUUID();
    const now = new Date();

    try {
      await this.db.as({ tenantId, userId }, async (tx) => {
        await tx.tenant.create({
          data: {
            id: tenantId, legalName: dto.legalName.trim(), gstin, pan: gstin.slice(2, 12), offering: dto.offering, hostingTier: dto.hostingTier,
            status: "PENDING", city: dto.store.city.trim(), contactName: dto.contactName.trim(), contactEmail: email, contactPhone: mobile,
            settings: { invoiceFormat: "{STORE}/{FY}/{SEQ:6}", rounding: "NEAREST_RUPEE", fefo: "WARN", offlineHours: 24 },
            subscription: { create: { plan: plan.code, storeLimit: plan.storeLimit, userLimit: plan.userLimit, terminalLimit: plan.terminalLimit, pricePaise: plan.pricePaise } },
          },
        });
        const store = await tx.store.create({
          data: {
            tenantId, code: storeCode(dto.store.name), name: dto.store.name.trim(), address: dto.store.address?.trim() || null,
            city: dto.store.city.trim(), stateCode: dto.store.stateCode, pincode: dto.store.pincode,
            locations: { create: [{ name: "Shop floor" }, { name: "Back store", kind: "BACK_STORE" }] },
          },
        });
        await tx.user.create({
          data: { id: userId, name: dto.contactName.trim(), email, mobile, passwordHash, mobileVerifiedAt: now },
        });
        await tx.userRole.create({ data: { userId, tenantId, role: "RETAILER_ADMIN", createdBy: userId } });
        await this.audit.write(tx, {
          tenantId, actorId: userId, action: "tenant.register", entity: "tenant", entityId: tenantId,
          after: { legalName: dto.legalName, gstin, offering: dto.offering, hostingTier: dto.hostingTier, plan: plan.code, storeId: store.id },
        });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const target = JSON.stringify(e.meta ?? {});
        if (target.includes("gstin")) throw new AppError(409, "GSTIN_TAKEN", "A business with this GSTIN is already registered. Contact SmartExpiry support if this is yours.");
        throw new AppError(409, "LOGIN_TAKEN", "This email or mobile already has a SmartExpiry login.");
      }
      throw e;
    }
    return { tenantId, status: "PENDING", plan: plan.code, login: email };
  }
}

@ApiTags("registration")
@Controller("registrations")
export class RegistrationController {
  constructor(private readonly svc: RegistrationService) {}

  @Public() @Post() @HttpCode(201)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: "Register a retail business (UC-01). Needs an SMS code sent with purpose REGISTER." })
  register(@Body() dto: RegistrationDto) {
    return this.svc.register(dto);
  }
}
