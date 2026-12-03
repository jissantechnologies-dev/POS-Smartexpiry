import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from "class-validator";
import { OTP_PURPOSES } from "./otp.service.js";

export class LoginDto {
  @ApiProperty({ example: "vikram@freshmartstores.in", description: "Email or 10-digit mobile" })
  @IsString() @Length(3, 254)
  login: string;

  @ApiProperty({ example: "SmartExpiry@2026" })
  @IsString() @Length(1, 128)
  password: string;
}

export class SwitchTenantDto {
  @ApiProperty({ format: "uuid", nullable: true, description: "null returns a Super Admin to the platform view" })
  @IsOptional() @IsUUID()
  tenantId: string | null;
}

export class OtpRequestDto {
  @ApiProperty({ example: "98450 12345" })
  @IsString() @Length(10, 16)
  mobile: string;

  @ApiProperty({ enum: OTP_PURPOSES })
  @IsIn(OTP_PURPOSES as unknown as string[])
  purpose: (typeof OTP_PURPOSES)[number];
}

export class OtpVerifyDto {
  @ApiProperty({ example: "98450 12345" })
  @IsString() @Length(10, 16)
  mobile: string;

  @ApiProperty({ example: "123456" })
  @Matches(/^\d{6}$/, { message: "Enter the 6-digit code." })
  code: string;

  @ApiPropertyOptional({ example: "Priya Menon", description: "Used when creating a new customer" })
  @IsOptional() @IsString() @MaxLength(80)
  name?: string;
}

export class PasswordResetDto {
  @ApiProperty({ example: "98450 00101" })
  @IsString() @Length(10, 16)
  mobile: string;

  @ApiProperty({ example: "123456" })
  @Matches(/^\d{6}$/, { message: "Enter the 6-digit code." })
  code: string;

  @ApiProperty({ minLength: 12 })
  @IsString() @Length(12, 128, { message: "Use 12 to 128 characters." })
  newPassword: string;
}

export class PinLoginDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() userId: string;
  @ApiProperty({ example: "2580" }) @IsString() @Length(4, 6) pin: string;
}
