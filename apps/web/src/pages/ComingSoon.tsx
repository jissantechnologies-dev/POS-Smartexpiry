import { useLocation, Link } from "react-router";
import { Construction } from "lucide-react";

/** Which roadmap phase builds each section, from the Phase 1 plan. */
const PHASE_FOR: [RegExp, string, string][] = [
  [/stores|subscription|retailers|settings/, "Phase 3", "Authentication and multi-tenancy"],
  [/products/, "Phase 4", "Product and batch"],
  [/expiry/, "Phase 4", "Product and batch"],
  [/inventory|purchases/, "Phase 5", "Inventory and purchasing"],
  [/invoices|customers/, "Phase 6", "Retail POS"],
  [/integrations/, "Phase 7", "Integration engine"],
  [/templates/, "Phase 9", "Reminder engine and notifications"],
  [/reports|audit/, "Phase 10", "Reports and admin"],
];

export default function ComingSoon() {
  const { pathname } = useLocation();
  const hit = PHASE_FOR.find(([re]) => re.test(pathname));
  const name = pathname.split("/").pop()?.replace(/-/g, " ") ?? "";
  return (
    <div className="card max-w-xl mx-auto mt-10 p-8 text-center">
      <Construction className="mx-auto text-soon" size={36} />
      <h1 className="mt-4 text-2xl font-bold capitalize">{name}</h1>
      <p className="mt-2 text-ink-500">
        This screen is part of {hit ? <><b className="text-ink-900">{hit[1]}</b> · {hit[2]}</> : "a later phase"}. The navigation is in place so the layout can be reviewed now.
      </p>
      <Link to=".." relative="path" className="btn-outline mt-6">Back to dashboard</Link>
    </div>
  );
}
