import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { isOps } from "@/lib/roles";
import TicketScanner from "@/components/TicketScanner";

// Scan a guest's ticket: is this guest mine, and if not, whose? (lib/ticket-scan)
export default async function ScanPage() {
  const session = await auth();
  if (!session?.user) redirect("/start");
  const role = session.user.role;
  if (!isOps(role) && !(role === "GUIDE" && session.user.guideId)) redirect("/");
  return <TicketScanner home={isOps(role) ? "/today" : "/"} />;
}
