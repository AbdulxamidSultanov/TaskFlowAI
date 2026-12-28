import { handleRoute, ok } from "@/lib/api/http";
import { requireUser } from "@/lib/auth/session";
import { bootstrap } from "@/lib/services/bootstrap";

export async function GET() {
    return handleRoute(async () => ok(await bootstrap(await requireUser())));
}
