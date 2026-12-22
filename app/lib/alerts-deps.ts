/**
 * Live dependencies for the claim-alert routes: the Site's D1 database
 * (binding `DB`, from "d1": "DB" in .openai/hosting.json). No secrets are needed.
 */
import { getDb } from "../../db";
import type { AlertsDeps } from "./alerts-api";
import { alertsStore } from "./alerts-store";

/** Run a handler, turning a missing database (alerts not set up on this Site yet) into a clear 503. */
export async function withAlerts(run: (deps: AlertsDeps) => Promise<Response>): Promise<Response> {
  let deps: AlertsDeps;
  try {
    deps = { store: alertsStore(getDb()) };
  } catch {
    return Response.json({ error: "Claim alerts aren't set up on this site yet (no database)." }, { status: 503 });
  }
  try {
    return await run(deps);
  } catch (err) {
    const message = err instanceof Error ? `${err.message} ${err.cause instanceof Error ? err.cause.message : ""}` : "";
    if (/no such table/i.test(message)) return Response.json({ error: "Claim alerts aren't set up on this site yet (database tables missing)." }, { status: 503 });
    return Response.json({ error: "Something went wrong with claim alerts. Try again." }, { status: 500 });
  }
}
