import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseEnumPipe, Put } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from "@nestjs/swagger";
import { IsString, MaxLength } from "class-validator";
import {
  MESSAGE_TEMPLATES, TEMPLATE_KEYS, TEMPLATE_LIMITS, TEMPLATE_LOCALES, builtInTemplate, templateLocale, templateProblems,
  type TemplateKey, type TemplateLocale, type TemplateSource, type TemplateText,
} from "@smartexpiry/shared";
import { RequirePermissions } from "../auth/decorators.js";
import { currentStaff } from "../common/context.js";
import { AuditService } from "../common/infra.js";
import { AppError } from "../common/problem.js";
import { DbService } from "../db/db.service.js";

export class TemplateDto {
  @ApiProperty({ example: "{{item}} expires {{when}}" }) @IsString() @MaxLength(200) title: string;
  @ApiProperty({ example: "Use it soon, or tap to mark it used." }) @IsString() @MaxLength(600) body: string;
}

/**
 * Customer message wording (Phase 10). Super Admin's overrides live in message_templates; anything
 * without one uses the built-in text. The sender asks for a source once per run (cached a minute).
 */
@Injectable()
export class TemplateService {
  private cache: { at: number; rows: Map<string, TemplateText> } | null = null;

  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  private async overrides(): Promise<Map<string, TemplateText>> {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache.rows;
    const rows = await this.db.as({ worker: true }, (tx) => tx.messageTemplate.findMany());
    this.cache = { at: Date.now(), rows: new Map(rows.map((r) => [`${r.key}|${r.locale}`, { title: r.title, body: r.body }])) };
    return this.cache.rows;
  }

  /** What the sender uses: an override for the customer's language if there is one, else built-in. */
  async source(): Promise<TemplateSource> {
    const o = await this.overrides();
    return (key, locale) => o.get(`${key}|${templateLocale(locale)}`) ?? builtInTemplate(key, locale);
  }

  async list() {
    return this.db.tx(async (tx) => {
      const rows = await tx.messageTemplate.findMany();
      const users = new Map((await tx.user.findMany({ where: { id: { in: rows.map((r) => r.updatedBy).filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      return {
        limits: TEMPLATE_LIMITS,
        templates: TEMPLATE_KEYS.map((key) => {
          const def = MESSAGE_TEMPLATES[key];
          return {
            key, label: def.label, when: def.when, vars: def.vars,
            locales: TEMPLATE_LOCALES.map((locale) => {
              const o = rows.find((r) => r.key === key && r.locale === locale);
              return {
                locale, builtIn: def.defaults[locale],
                override: o ? { title: o.title, body: o.body, updatedAt: o.updatedAt, updatedBy: o.updatedBy ? (users.get(o.updatedBy) ?? null) : null } : null,
              };
            }),
          };
        }),
      };
    });
  }

  async save(key: TemplateKey, locale: TemplateLocale, dto: TemplateDto) {
    const t = { title: dto.title.trim(), body: dto.body.trim() };
    const problems = templateProblems(key, t);
    if (problems.length) throw new AppError(400, "VALIDATION_FAILED", problems[0]!, { errors: problems.map((message) => ({ field: /title/i.test(message) ? "title" : "body", message })) });
    await this.db.tx(async (tx) => {
      const before = await tx.messageTemplate.findUnique({ where: { key_locale: { key, locale } } });
      await tx.messageTemplate.upsert({
        where: { key_locale: { key, locale } },
        create: { key, locale, ...t, updatedBy: currentStaff().userId },
        update: { ...t, updatedBy: currentStaff().userId, updatedAt: new Date() },
      });
      await this.audit.write(tx, {
        tenantId: null, action: "message_template.update", entity: "message_template", entityId: `${key}/${locale}`,
        before: before ? { title: before.title, body: before.body } : { builtIn: MESSAGE_TEMPLATES[key].defaults[locale] }, after: t,
      });
    });
    this.cache = null;
    return { key, locale, ...t };
  }

  /** Back to the built-in text. */
  async reset(key: TemplateKey, locale: TemplateLocale) {
    await this.db.tx(async (tx) => {
      const before = await tx.messageTemplate.findUnique({ where: { key_locale: { key, locale } } });
      if (!before) return;
      await tx.messageTemplate.delete({ where: { key_locale: { key, locale } } });
      await this.audit.write(tx, { tenantId: null, action: "message_template.reset", entity: "message_template", entityId: `${key}/${locale}`, before: { title: before.title, body: before.body }, after: { builtIn: MESSAGE_TEMPLATES[key].defaults[locale] } });
    });
    this.cache = null;
  }
}

const keyPipe = new ParseEnumPipe(Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, k])));
const localePipe = new ParseEnumPipe(Object.fromEntries(TEMPLATE_LOCALES.map((k) => [k, k])));

@ApiTags("platform")
@ApiBearerAuth()
@Controller("admin/templates")
export class TemplatesController {
  constructor(private readonly svc: TemplateService) {}

  @Get() @RequirePermissions("platform.notifications.manage") @ApiOperation({ summary: "Customer message templates: built-in text, overrides, variables" })
  list() { return this.svc.list(); }

  @Put(":key/:locale") @RequirePermissions("platform.notifications.manage") @ApiOperation({ summary: "Change a message's wording for one language (checked: variables, length)" })
  save(@Param("key", keyPipe) key: TemplateKey, @Param("locale", localePipe) locale: TemplateLocale, @Body() dto: TemplateDto) { return this.svc.save(key, locale, dto); }

  @Delete(":key/:locale") @HttpCode(204) @RequirePermissions("platform.notifications.manage") @ApiOperation({ summary: "Go back to the built-in wording" })
  async reset(@Param("key", keyPipe) key: TemplateKey, @Param("locale", localePipe) locale: TemplateLocale) { await this.svc.reset(key, locale); }
}
