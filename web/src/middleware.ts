import { NextRequest, NextResponse } from "next/server";

export function middleware(req: NextRequest) {
  const signedIn = req.cookies.has("vd_token");
  const { pathname } = req.nextUrl;
  if (!signedIn && pathname !== "/login") return NextResponse.redirect(new URL("/login", req.url));
  if (signedIn && pathname === "/login") return NextResponse.redirect(new URL("/voice", req.url));
  return NextResponse.next();
}
export const config = { matcher: ["/((?!api|_next|favicon.ico).*)"] };
