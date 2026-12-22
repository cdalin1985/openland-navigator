/** POST { items: [{ id, keys }] }: mark claim changes seen for the signed-in person's areas. See app/lib/alerts-api.ts. */
import { handleMarkSeen } from "../../../lib/alerts-api";
import { withAlerts } from "../../../lib/alerts-deps";

export async function POST(request: Request) {
  return withAlerts(deps => handleMarkSeen(request, deps));
}
