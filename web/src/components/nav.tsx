"use client";
import clsx from "clsx";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { logout } from "@/lib/api";
import { Button } from "./ui";

export const LINKS = [
  ["/voice", "Voice demo"], ["/conversations", "Conversations"], ["/tickets", "Tickets"],
  ["/knowledge", "Knowledge base"], ["/analytics", "Analytics"], ["/telephony", "Phone"],
] as const;

export function Nav() {
  const path = usePathname();
  const router = useRouter();
  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-slate-200 bg-white p-4">
      <div className="mb-6 text-lg font-semibold text-brand-700">VoiceDesk</div>
      <nav className="flex flex-1 flex-col gap-1" aria-label="Main">
        {LINKS.map(([href, label]) => (
          <Link key={href} href={href} aria-current={path.startsWith(href) ? "page" : undefined}
            className={clsx("rounded-md px-3 py-2 text-sm", path.startsWith(href) ? "bg-brand-50 font-medium text-brand-700" : "text-slate-600 hover:bg-slate-100")}>
            {label}
          </Link>
        ))}
      </nav>
      <Button variant="ghost" onClick={async () => { await logout(); router.replace("/login"); router.refresh(); }}>Sign out</Button>
    </aside>
  );
}
