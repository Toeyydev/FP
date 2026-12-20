import { Suspense } from "react";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { isOps } from "@/lib/roles";
import JobOrderTool from "@/components/JobOrderTool";

// Operators and admins only. The redirect is a courtesy; the API checks the role again.
export const dynamic = "force-dynamic";

export default async function JobOrderPage() {
  const session = await auth();
  if (!session?.user) redirect("/start");
  if (!isOps(session.user.role)) redirect("/");
  return <Suspense><JobOrderTool /></Suspense>;
}
