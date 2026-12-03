import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { CONFIG, type AppConfig } from "../config.js";
import { RedisService } from "../common/infra.js";
import { AppError } from "../common/problem.js";
import { SmsSender } from "../notify/channels.js";

/** Purposes anyone may request at POST /auth/otp. */
export const OTP_PURPOSES = ["CUSTOMER_LOGIN", "REGISTER", "PASSWORD_RESET"] as const;
/** Plus codes sent from inside the product: a till asking for consent, a customer erasing their account. */
export type OtpPurpose = (typeof OTP_PURPOSES)[number] | "CONSENT" | "ACCOUNT_DELETE";

const TTL_SEC = 300;
const MAX_ATTEMPTS = 5;
const SENDS_PER_WINDOW = 3;
const SEND_WINDOW_SEC = 900;
const RESEND_GAP_SEC = 30;

const MESSAGES: Record<OtpPurpose, (code: string) => string> = {
  CUSTOMER_LOGIN: (c) => `${c} is your SmartExpiry sign-in code. Valid for 5 minutes. Do not share it.`,
  REGISTER: (c) => `${c} is your SmartExpiry code to verify your mobile for retailer registration.`,
  PASSWORD_RESET: (c) => `${c} is your SmartExpiry code to reset your password. If you didn't ask for this, ignore it.`,
  CONSENT: (c) => `${c} is your code to link this store's bills to your SmartExpiry household. Share it with the cashier only if you agree.`,
  ACCOUNT_DELETE: (c) => `${c} is your code to permanently delete your SmartExpiry account. If you didn't ask for this, ignore it.`,
};

/**
 * One-time codes in Redis. Only an HMAC of the code is stored; codes expire after 5
 * minutes, allow 5 attempts, and sending is limited per mobile number.
 */
@Injectable()
export class OtpService {
  constructor(
    private readonly redis: RedisService,
    private readonly sms: SmsSender,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private key(purpose: OtpPurpose, mobile: string) {
    return `otp:${purpose}:${mobile}`;
  }
  private digest(purpose: OtpPurpose, mobile: string, code: string) {
    return createHmac("sha256", this.config.jwtSecret).update(`${purpose}|${mobile}|${code}`).digest();
  }

  /**
   * `custom` replaces the standard message (its text contains {code}), e.g. to name the store asking for
   * consent; its key is the DLT template it was registered as.
   */
  async issue(purpose: OtpPurpose, mobile: string, custom?: { key: string; text: string; vars: Record<string, string> }): Promise<{ expiresInSec: number; devCode?: string }> {
    const r = this.redis.client;
    if (await r.exists(`otp:gap:${purpose}:${mobile}`)) {
      throw new AppError(429, "OTP_TOO_SOON", "Wait 30 seconds before asking for another code.", { retryAfterSec: RESEND_GAP_SEC });
    }
    await this.redis.hit(`otp:sends:${mobile}`, SENDS_PER_WINDOW, SEND_WINDOW_SEC, "Too many codes sent to this number. Try again in 15 minutes.");
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await r.multi()
      .set(this.key(purpose, mobile), JSON.stringify({ h: this.digest(purpose, mobile, code).toString("base64"), a: 0 }), "EX", TTL_SEC)
      .set(`otp:gap:${purpose}:${mobile}`, "1", "EX", RESEND_GAP_SEC)
      .exec();
    await this.sms.send(mobile, custom
      ? { key: custom.key, text: custom.text.replace("{code}", code), vars: { ...custom.vars, code } }
      : { key: `otp_${purpose.toLowerCase()}`, text: MESSAGES[purpose](code), vars: { code } });
    return { expiresInSec: TTL_SEC, ...(this.config.otpDevEcho ? { devCode: code } : {}) };
  }

  /** Consumes the code on success. Throws OTP_INVALID / OTP_EXPIRED. */
  async verify(purpose: OtpPurpose, mobile: string, code: string): Promise<void> {
    const r = this.redis.client;
    const key = this.key(purpose, mobile);
    const raw = await r.get(key);
    if (!raw) throw new AppError(400, "OTP_EXPIRED", "This code has expired. Ask for a new one.");
    const state = JSON.parse(raw) as { h: string; a: number };
    const expected = Buffer.from(state.h, "base64");
    const given = this.digest(purpose, mobile, code.trim());
    if (timingSafeEqual(expected, given)) {
      await r.del(key);
      return;
    }
    const attempts = state.a + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await r.del(key);
      throw new AppError(400, "OTP_EXPIRED", "Too many wrong attempts. Ask for a new code.");
    }
    await r.set(key, JSON.stringify({ h: state.h, a: attempts }), "KEEPTTL");
    throw new AppError(400, "OTP_INVALID", `That code isn't right. ${MAX_ATTEMPTS - attempts} attempts left.`);
  }
}
