import { Body, Controller, Get, Patch } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, Length } from "class-validator";
import { DbService } from "../db/db.service.js";
import { Audience, CurrentPrincipal } from "../auth/decorators.js";
import type { CustomerPrincipal } from "../common/context.js";

export class CustomerUpdateDto {
  @ApiPropertyOptional({ example: "Priya Menon" }) @IsOptional() @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional({ enum: ["en-IN", "hi-IN", "kn-IN", "ta-IN", "ml-IN", "te-IN"] })
  @IsOptional() @IsIn(["en-IN", "hi-IN", "kn-IN", "ta-IN", "ml-IN", "te-IN"]) locale?: string;
}

/** Customer app profile (/api/v1/me). Household, items and reminders arrive in Phases 8-9. */
@ApiTags("customer")
@ApiBearerAuth()
@Audience("customer")
@Controller("me")
export class CustomerController {
  constructor(private readonly db: DbService) {}

  @Get() @ApiOperation({ summary: "Signed-in customer's profile" })
  get(@CurrentPrincipal() p: CustomerPrincipal) {
    return this.db.global((tx) => tx.customer.findUniqueOrThrow({ where: { id: p.customerId } }));
  }

  @Patch() @ApiOperation({ summary: "Update name or language" })
  update(@CurrentPrincipal() p: CustomerPrincipal, @Body() dto: CustomerUpdateDto) {
    return this.db.global((tx) => tx.customer.update({ where: { id: p.customerId }, data: { name: dto.name?.trim(), locale: dto.locale } }));
  }
}
