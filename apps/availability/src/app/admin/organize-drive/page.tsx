import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { isAdmin } from "@/lib/roles";
import OrganizeDrive from "@/components/OrganizeDrive";

// ADMIN only. The redirect is a courtesy; the endpoint checks the role again.
export const dynamic = "force-dynamic";

export default async function OrganizeDrivePage() {
  const session = await auth();
  if (!session?.user) redirect("/start");
  if (!isAdmin(session.user.role)) redirect("/");
  return <OrganizeDrive />;
}
