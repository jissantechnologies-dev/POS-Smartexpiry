import { createParamDecorator, SetMetadata, type ExecutionContext } from "@nestjs/common";
import type { Permission } from "@smartexpiry/shared";
import { requestContext, type Principal } from "../common/context.js";

export const PUBLIC = "se:public";
export const PERMISSIONS = "se:permissions";
export const AUDIENCE = "se:audience";
export const INACTIVE_TENANT_OK = "se:inactive-ok";

/** No sign-in needed. */
export const Public = () => SetMetadata(PUBLIC, true);

/** Staff route that needs every listed permission in the active tenant (or on the platform). */
export const RequirePermissions = (...p: Permission[]) => SetMetadata(PERMISSIONS, p);

/** Restricts a route to staff or to customers. Staff is the default. */
export const Audience = (a: "staff" | "customer" | "any") => SetMetadata(AUDIENCE, a);

/** Reachable while the tenant is pending approval or suspended (profile, status screens). */
export const AllowInactiveTenant = () => SetMetadata(INACTIVE_TENANT_OK, true);

export const CurrentPrincipal = createParamDecorator((_: unknown, _ctx: ExecutionContext): Principal | undefined => {
  return requestContext.getStore()?.principal;
});
